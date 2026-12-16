import crypto from 'node:crypto'
import { route, send, normalizeEmail, rateLimit, clientIp, hmacHex } from './_lib.js'

function timingSafeEqualHex(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false
  return crypto.timingSafeEqual(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'))
}

function extractSignature(req) {
  const h = req.headers || {}
  const rawSig =
    h['x-usdpay-signature'] ||
    h['x-signature'] ||
    h['x-webhook-signature'] ||
    h['signature'] ||
    ''
  return String(rawSig).replace(/^sha256=/i, '').trim().toLowerCase()
}

async function readRawBody(req) {
  if (typeof req.rawBody === 'string' || Buffer.isBuffer(req.rawBody)) {
    return Buffer.from(req.rawBody)
  }
  const chunks = []
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
  }
  return Buffer.concat(chunks)
}

async function grantEntitlement(db, order) {
  const email = normalizeEmail(order.email)
  if (!email || !order.product_id) return

  const { data: existing, error: ee } = await db
    .from('entitlements')
    .select('id')
    .eq('email', email)
    .eq('product_id', order.product_id)
    .is('revoked_at', null)
    .maybeSingle()

  if (ee) throw ee
  if (existing) return

  const { error: ie } = await db.from('entitlements').insert({
    email,
    product_id: order.product_id,
    order_id: order.id,
  })
  if (ie) throw ie
}

async function handle(req, res, deps) {
  const { db, env } = deps
  if (req.method !== 'POST') return send(res, 405, { error: 'METHOD_NOT_ALLOWED' })
  if (!rateLimit(deps, `wh:${clientIp(req)}`, 60, 60_000)) return send(res, 429, { error: 'TOO_MANY_REQUESTS' })

  const rawBuf = await readRawBody(req)
  const rawStr = rawBuf.toString('utf8')

  const secret = env.USDPAY_WEBHOOK_SECRET || env.USDPAY_SECRET_KEY
  if (secret) {
    const sig = extractSignature(req)
    const expected = hmacHex(secret, rawStr).toLowerCase()
    if (!sig || !timingSafeEqualHex(sig, expected)) {
      return send(res, 401, { error: 'INVALID_SIGNATURE' })
    }
  }

  let payload
  try {
    payload = JSON.parse(rawStr || '{}')
  } catch {
    return send(res, 400, { error: 'INVALID_JSON' })
  }

  const event = String(payload.event || payload.type || payload.status || '').toLowerCase()
  const invoiceId = payload.invoice?.id || payload.invoiceId || payload.invoice_id || null
  const orderId = payload.orderId || payload.order_id || payload.invoice?.orderId || payload.invoice?.order_id || null

  const isPaid =
    event === 'invoice.paid' ||
    event === 'payment.paid' ||
    event === 'paid' ||
    event === 'completed' ||
    String(payload.invoice?.status || '').toLowerCase() === 'paid'

  if (!isPaid) {
    return send(res, 200, { ok: true, ignored: true })
  }

  let query = db.from('orders').select('*')
  if (orderId) query = query.eq('id', orderId)
  else if (invoiceId) query = query.eq('provider_invoice_id', invoiceId)
  else return send(res, 400, { error: 'MISSING_ORDER_REF' })

  const { data: order, error: oe } = await query.maybeSingle()
  if (oe) throw oe
  if (!order) return send(res, 404, { error: 'ORDER_NOT_FOUND' })

  if (order.status !== 'paid') {
    const { error: ue } = await db
      .from('orders')
      .update({
        status: 'paid',
        paid_at: new Date().toISOString(),
        provider_invoice_id: invoiceId || order.provider_invoice_id || null,
      })
      .eq('id', order.id)
    if (ue) throw ue
  }

  await grantEntitlement(db, order)
  return send(res, 200, { ok: true, orderId: order.id, status: 'paid' })
}

export default route(handle)