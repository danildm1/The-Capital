// GET /api/order-status?id=<uuid>: только статус заказа (для страницы после оплаты). Ни email, ни состава.

import { route, send, UUID_RE, rateLimit, clientIp } from './_lib.js'

export async function handle(req, res, deps) {
  if (req.method !== 'GET') return send(res, 405, { error: 'METHOD_NOT_ALLOWED' })
  const id = req.query?.id
  if (typeof id !== 'string' || !UUID_RE.test(id)) return send(res, 400, { error: 'BAD_REQUEST' })
  if (!rateLimit(deps, `status:${clientIp(req)}`, 60, 60_000)) return send(res, 429, { error: 'TOO_MANY_REQUESTS' })
  const { data, error } = await deps.db.from('orders').select('status').eq('id', id).maybeSingle()
  if (error) throw error
  if (!data) return send(res, 404, { error: 'NOT_FOUND' })
  return send(res, 200, { status: data.status })
}

export default route(handle)
