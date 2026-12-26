// POST /api/auth/refresh { refresh_token } → новая сессия (чтобы не просить ссылку каждый час).

import { route, send, sameOrigin, rateLimit, clientIp } from '../_lib.js'

export async function handle(req, res, deps) {
  if (req.method !== 'POST') return send(res, 405, { error: 'METHOD_NOT_ALLOWED' })
  if (!sameOrigin(req, deps.env)) return send(res, 403, { error: 'BAD_ORIGIN' })
  if (!rateLimit(deps, `refresh:${clientIp(req)}`, 30, 600_000)) return send(res, 429, { error: 'TOO_MANY_REQUESTS' })
  const token = req.body?.refresh_token
  if (typeof token !== 'string' || token.length < 10 || token.length > 4096) return send(res, 400, { error: 'BAD_REQUEST' })
  if (!deps.authClient) return send(res, 503, { error: 'NOT_CONFIGURED' })
  const { data, error } = await deps.authClient.auth.refreshSession({ refresh_token: token })
  const s = data?.session
  if (error || !s) return send(res, 401, { error: 'UNAUTHENTICATED' })
  return send(res, 200, { access_token: s.access_token, refresh_token: s.refresh_token, expires_at: s.expires_at })
}

export default route(handle)
