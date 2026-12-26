// POST /api/auth/request { email }: отправляет ссылку для входа тем, у кого есть купленные материалы.
// Ответ всегда одинаковый, чтобы нельзя было выяснить, чей email есть в базе.

import { route, send, normalizeEmail, sameOrigin, rateLimit, clientIp, siteOrigin } from '../_lib.js'

export async function handle(req, res, deps) {
  const { db, env } = deps
  if (req.method !== 'POST') return send(res, 405, { error: 'METHOD_NOT_ALLOWED' })
  if (!sameOrigin(req, env)) return send(res, 403, { error: 'BAD_ORIGIN' })
  const email = normalizeEmail(req.body?.email)
  if (!email) return send(res, 400, { error: 'INVALID_EMAIL' })
  if (!rateLimit(deps, `auth:ip:${clientIp(req)}`, 10, 600_000) || !rateLimit(deps, `auth:mail:${email}`, 3, 600_000)) {
    return send(res, 429, { error: 'TOO_MANY_REQUESTS' })
  }
  if (!deps.authClient) return send(res, 503, { error: 'NOT_CONFIGURED' })

  const { data, error } = await db.from('entitlements').select('id').eq('email', email).is('revoked_at', null).limit(1)
  if (error) throw error
  if (data && data.length) {
    const { error: se } = await deps.authClient.auth.signInWithOtp({
      email,
      options: { emailRedirectTo: `${siteOrigin(env)}/account.html`, shouldCreateUser: true },
    })
    if (se) {
      console.error('[auth] письмо не отправлено:', se.status || se.code)
      if (se.status === 429) return send(res, 429, { error: 'TOO_MANY_REQUESTS' })
      return send(res, 502, { error: 'PROVIDER_ERROR' })
    }
  }
  return send(res, 200, { ok: true })
}

export default route(handle)
