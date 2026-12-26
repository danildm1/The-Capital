// POST /api/webhook/usdpay: уведомления USDPAY об оплате.
//
// Что проверено по официальной документации SDK USDPAY: подпись в заголовке X-USDPAY-Signature
// (HMAC-SHA256 от СЫРОГО тела запроса с секретом вебхука), заголовок X-USDPAY-Idempotency-Key,
// события invoice.paid и invoice.expired, идентификаторы счетов вида inv_….
// Что документацией не подтверждено: точные имена полей JSON внутри тела. Поэтому событие и номер счёта
// ищутся по значениям (строки «invoice.paid» и «inv_…»), а не по именам полей. Всё, что распознать не удалось,
// записывается в payment_events с ошибкой и доступа не выдаёт.

import { route, send, hmacHex, ConfigError, siteOrigin } from '../_lib.js'
import crypto from 'node:crypto'

export const config = { api: { bodyParser: false } }

const MAX_BODY = 256 * 1024
const INVOICE_ID_RE = /^inv_[A-Za-z0-9_-]{4,100}$/
const PERMANENT = /order_not_found|order_not_payable|underpaid/

async function readRaw(req) {
  const chunks = []
  let n = 0
  for await (const c of req) {
    n += c.length
    if (n > MAX_BODY) throw Object.assign(new Error('too large'), { status: 413 })
    chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c))
  }
  return Buffer.concat(chunks)
}

function validSignature(secret, raw, header) {
  if (typeof header !== 'string') return false
  const given = header.trim().replace(/^sha256=/i, '').toLowerCase()
  if (!/^[0-9a-f]{64}$/.test(given)) return false
  return crypto.timingSafeEqual(Buffer.from(given, 'hex'), Buffer.from(hmacHex(secret, raw), 'hex'))
}

function* allStrings(v, depth = 0) {
  if (depth > 6) return
  if (typeof v === 'string') yield v
  else if (Array.isArray(v)) for (const x of v) yield* allStrings(x, depth + 1)
  else if (v && typeof v === 'object') for (const x of Object.values(v)) yield* allStrings(x, depth + 1)
}

export function classify(payload) {
  const strings = [...allStrings(payload)]
  const hasPaid = strings.includes('invoice.paid')
  const hasExpired = strings.includes('invoice.expired')
  const event = hasPaid && !hasExpired ? 'paid' : hasExpired && !hasPaid ? 'expired' : 'unknown'
  const invoiceIds = [...new Set(strings.filter((s) => INVOICE_ID_RE.test(s)))]
  return { event, invoiceIds }
}

async function sendAccessEmail(deps, email) {
  try {
    if (!deps.authClient) { console.error('[webhook] нет SUPABASE_PUBLISHABLE_KEY: письмо со ссылкой входа не отправлено'); return false }
    const { error } = await deps.authClient.auth.signInWithOtp({
      email,
      options: { emailRedirectTo: `${siteOrigin(deps.env)}/account.html`, shouldCreateUser: true },
    })
    if (error) { console.error('[webhook] письмо входа не отправлено:', error.status || error.code); return false }
    return true
  } catch (e) {
    console.error('[webhook] письмо входа не отправлено:', e?.name)
    return false
  }
}

export async function handle(req, res, deps) {
  const { db, env } = deps
  if (req.method !== 'POST') return send(res, 405, { error: 'METHOD_NOT_ALLOWED' })
  // Без секрета подписи подлинность не проверить, поэтому НИКОГДА не принимаем уведомления «на веру».
  if (!env.USDPAY_WEBHOOK_SECRET) throw new ConfigError('USDPAY_WEBHOOK_SECRET')

  const raw = await readRaw(req)
  if (!validSignature(env.USDPAY_WEBHOOK_SECRET, raw, req.headers['x-usdpay-signature'])) {
    return send(res, 401, { error: 'BAD_SIGNATURE' })
  }

  let payload
  try { payload = JSON.parse(raw.toString('utf8')) } catch { return send(res, 400, { error: 'BAD_REQUEST' }) }

  const headerKey = req.headers['x-usdpay-idempotency-key']
  const eventId = typeof headerKey === 'string' && headerKey.trim() ? headerKey.trim().slice(0, 200) : 'sha256:' + crypto.createHash('sha256').update(raw).digest('hex')

  // Журнал: одно событие записывается один раз. Если запись уже есть и была обработана, просто подтверждаем получение.
  let rec = await db.from('payment_events').insert({ provider: 'usdpay', event_id: eventId, signature_valid: true, payload }).select('id,processed_at').single()
  if (rec.error) {
    if (rec.error.code !== '23505') throw rec.error
    const prev = await db.from('payment_events').select('id,processed_at').eq('provider', 'usdpay').eq('event_id', eventId).single()
    if (prev.error) throw prev.error
    if (prev.data.processed_at) return send(res, 200, { ok: true, duplicate: true })
    rec = prev // прошлая попытка не дошла до конца: обрабатываем заново (выдача доступа идемпотентна)
  }
  const eventRowId = rec.data.id
  const finish = async (fields) => {
    const { error } = await db.from('payment_events').update({ processed_at: new Date(deps.now()).toISOString(), ...fields }).eq('id', eventRowId)
    if (error) throw error
  }

  const { event, invoiceIds } = classify(payload)
  if (event === 'unknown' || !invoiceIds.length) {
    await finish({ process_error: event === 'unknown' ? 'unrecognized_event' : 'no_invoice_id' })
    return send(res, 200, { ok: true, ignored: true })
  }

  const { data: orders, error: oe } = await db.from('orders').select('id,email,status,total_cents').eq('provider', 'usdpay').in('provider_invoice_id', invoiceIds)
  if (oe) throw oe
  if (!orders || orders.length !== 1) {
    await finish({ process_error: orders?.length ? 'ambiguous_invoice' : 'order_not_found' })
    return send(res, 200, { ok: true, ignored: true })
  }
  const order = orders[0]
  await db.from('payment_events').update({ order_id: order.id }).eq('id', eventRowId)

  if (event === 'expired') {
    const { error } = await db.from('orders').update({ status: 'expired' }).eq('id', order.id).eq('status', 'pending')
    if (error) throw error
    await finish({})
    return send(res, 200, { ok: true })
  }

  // paid: выдача доступа в одной транзакции базы; повторный вызов ничего не выдаёт повторно
  const { data: result, error: re } = await db.rpc('mark_order_paid', { p_order_id: order.id, p_paid_cents: order.total_cents })
  if (re) {
    if (PERMANENT.test(re.message || '')) {
      await finish({ process_error: String(re.message).slice(0, 200) })
      return send(res, 200, { ok: true, ignored: true })
    }
    throw re // временный сбой базы: провайдер повторит доставку
  }
  const row = Array.isArray(result) ? result[0] : result
  if (row && !row.already_paid && row.granted > 0) await sendAccessEmail(deps, order.email)
  await finish({})
  return send(res, 200, { ok: true })
}

export default route(handle)
