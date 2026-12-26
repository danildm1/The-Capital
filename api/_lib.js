// Общие функции серверной части THE CAPITAL.
// Файлы, имя которых начинается с «_», Vercel не публикует как отдельные адреса.

import crypto from 'node:crypto'

export const SLUG_RE = /^[a-z0-9-]{2,40}$/
export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const EMAIL_RE = /^[^\s@<>"']+@[^\s@<>"']+\.[^\s@<>"']{2,}$/

export class ConfigError extends Error {}

/** Нормализованный email или null. Права доступа привязаны к email, поэтому он всегда в нижнем регистре. */
export function normalizeEmail(value) {
  if (typeof value !== 'string') return null
  const e = value.trim().toLowerCase()
  return e.length <= 254 && EMAIL_RE.test(e) ? e : null
}

/** Ответ без кэширования. Подробности ошибок наружу не отдаём: только стабильный код. */
export function send(res, status, body) {
  res.setHeader('Cache-Control', 'no-store')
  res.status(status).json(body)
}

export function clientIp(req) {
  const xf = req.headers?.['x-forwarded-for']
  if (typeof xf === 'string' && xf) return xf.split(',')[0].trim()
  return req.socket?.remoteAddress || 'unknown'
}

export function bearerToken(req) {
  const h = req.headers?.authorization
  if (typeof h !== 'string') return null
  const m = h.match(/^Bearer\s+([A-Za-z0-9._~+/=-]{20,4096})$/)
  return m ? m[1] : null
}

/** Адрес сайта из SITE_URL (только origin). */
export function siteOrigin(env) {
  if (!env.SITE_URL) throw new ConfigError('SITE_URL')
  const u = new URL(env.SITE_URL)
  const local = u.hostname === 'localhost' || u.hostname === '127.0.0.1'
  if (u.protocol !== 'https:' && !local) throw new ConfigError('SITE_URL must be https')
  return u.origin
}

/** Запросы, меняющие состояние, принимаем только со страниц нашего сайта (защита от чужих форм и скриптов). */
export function sameOrigin(req, env) {
  const origin = req.headers?.origin
  if (typeof origin !== 'string') return false
  const allowed = new Set([siteOrigin(env), ...String(env.ALLOWED_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean)])
  return allowed.has(origin)
}

// Ограничение частоты запросов в памяти экземпляра функции. Это защита «по возможности»:
// экземпляры Vercel недолговечны, поэтому для настоящей защиты используйте также лимиты Vercel Firewall.
const buckets = new Map()
export function rateLimit(deps, key, max, windowMs) {
  const now = deps.now()
  const arr = (buckets.get(key) || []).filter((t) => now - t < windowMs)
  if (arr.length >= max) { buckets.set(key, arr); return false }
  arr.push(now)
  buckets.set(key, arr)
  if (buckets.size > 5000) for (const [k, v] of buckets) if (!v.length || now - v[v.length - 1] > windowMs) buckets.delete(k)
  return true
}
export const _resetRateLimits = () => buckets.clear()

/** Email пользователя по токену входа (проверяется самим Supabase). Возвращает null, если токен недействителен. */
export async function authedEmail(deps, req) {
  const token = bearerToken(req)
  if (!token) return null
  const { data, error } = await deps.db.auth.getUser(token)
  const user = data?.user
  if (error || !user?.email || !(user.email_confirmed_at || user.confirmed_at)) return null
  return String(user.email).toLowerCase()
}

let cachedDeps = null
/** Рабочие зависимости. В тестах вместо них передаются поддельные. */
export async function getDeps() {
  if (cachedDeps) return cachedDeps
  const env = process.env
  for (const k of ['SUPABASE_URL', 'SUPABASE_SECRET_KEY', 'SITE_URL']) if (!env[k]) throw new ConfigError(k)
  const { createClient } = await import('@supabase/supabase-js')
  const opts = { auth: { persistSession: false, autoRefreshToken: false } }
  const db = createClient(env.SUPABASE_URL, env.SUPABASE_SECRET_KEY, opts)
  const pub = env.SUPABASE_PUBLISHABLE_KEY || env.SUPABASE_ANON_KEY
  const authClient = pub ? createClient(env.SUPABASE_URL, pub, opts) : null
  cachedDeps = { env, db, authClient, fetch: globalThis.fetch, now: () => Date.now() }
  return cachedDeps
}

/** Обёртка: ошибки конфигурации и непредвиденные сбои превращаются в безопасные ответы без утечки деталей. */
export function route(handle) {
  return async (req, res) => {
    try {
      await handle(req, res, await getDeps())
    } catch (e) {
      if (e instanceof ConfigError) {
        console.error('[config] не задана переменная окружения:', e.message)
        return send(res, 503, { error: 'NOT_CONFIGURED' })
      }
      if (e?.status === 413) return send(res, 413, { error: 'BAD_REQUEST' })
      console.error('[api]', e?.code || e?.name || 'error', String(e?.message || '').slice(0, 300))
      return send(res, 500, { error: 'SERVER_ERROR' })
    }
  }
}

export function hmacHex(secret, raw) {
  return crypto.createHmac('sha256', secret).update(raw).digest('hex')
}
