import { route, send, rateLimit, clientIp } from './_lib.js'

async function handle(req, res, deps) {
  const { db } = deps
  if (req.method !== 'GET') return send(res, 405, { error: 'METHOD_NOT_ALLOWED' })
  if (!rateLimit(deps, `status:${clientIp(req)}`, 40, 60_000)) return send(res, 429, { error: 'TOO_MANY_REQUESTS' })

  const orderId = String(req.query?.orderId || req.query?.order || '').trim()
  if (!orderId) return send(res, 400, { error: 'MISSING_ORDER_ID' })

  const { data: order, error } = await db
    .from('orders')
    .select('id, status, amount_cents, currency, checkout_url, created_at, paid_at')
    .eq('id', orderId)
    .maybeSingle()

  if (error) throw error
  if (!order) return send(res, 404, { error: 'ORDER_NOT_FOUND' })

  return send(res, 200, {
    ok: true,
    orderId: order.id,
    status: order.status,
    checkoutUrl: order.checkout_url || null,
    paidAt: order.paid_at || null,
  })
}

export default route(handle)