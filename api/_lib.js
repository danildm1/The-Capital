import crypto from 'node:crypto'

export const SLUG_RE = /^[a-z0-9-]{2,40}$/
const EMAIL_RE = /^[^\s@<>"']+@[^\s@<>"']+\.[^\s@<>"']{2,}$/

export class ConfigError extends Error {}

export function normalizeEmail(value) {
  if (typeof value !== 'string') return null
  const e = value.trim().toLowerCase()
  return e.length <= 254 && EMAIL_RE.test(e) ? e : null
}

export function send(res, status, body) {
  res.setHeader('Cache-Control', 'no-store')
  res.status(status).json(body)
}

export function clientIp(req) {
  const xf = req.headers?.['x-forwarded-for']
  if (typeof xf === 'string' && xf) return xf.split(',')[0].trim()
  return req.socket?.remoteAddress || 'unknown'
}

export function siteOrigin(env, req) {
  if (env.SITE_URL) {
    const u = new URL(env.SITE_URL)
    const local = u.hostname === 'localhost' || u.hostname === '127.0.0.1'
    if (u.protocol !== 'https:' && !local) throw new ConfigError('SITE_URL must be https')
    return u.origin
  }
  const host = req?.headers?.['x-forwarded-host'] || req?.headers?.host
  if (host && typeof host === 'string') {
    const proto = req?.headers?.['x-forwarded-proto'] === 'http' && (host.startsWith('localhost') || host.startsWith('127.0.0.1'))
      ? 'http'
      : 'https'
    return `${proto}://${host.split(',')[0].trim()}`
  }
  return 'http://localhost:3000'
}

export function sameOrigin(req, env) {
  const origin = req.headers?.origin
  if (!origin) return true
  const allowed = new Set([
    siteOrigin(env, req),
    ...String(env.ALLOWED_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean),
  ])
  return allowed.has(origin)
}

const buckets = new Map()
export function rateLimit(deps, key, max, windowMs) {
  const now = deps.now()
  const arr = (buckets.get(key) || []).filter((t) => now - t < windowMs)
  if (arr.length >= max) { buckets.set(key, arr); return false }
  arr.push(now)
  buckets.set(key, arr)
  return true
}

let cachedDeps = null
export async function getDeps() {
  if (cachedDeps) return cachedDeps
  const env = process.env
  const url = env.SUPABASE_URL
  const key = env.SUPABASE_SECRET_KEY || env.SUPABASE_SERVICE_ROLE_KEY
  if (!url || !key) throw new ConfigError('SUPABASE_URL or SUPABASE_SECRET_KEY')
  const { createClient } = await import('@supabase/supabase-js')
  const db = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } })
  cachedDeps = { env, db, fetch: globalThis.fetch, now: () => Date.now() }
  return cachedDeps
}

export function route(handle) {
  return async (req, res) => {
    try {
      await handle(req, res, await getDeps())
    } catch (e) {
      if (e instanceof ConfigError) {
        return send(res, 503, { error: 'NOT_CONFIGURED', detail: e.message })
      }
      console.error('[api]', e?.message || e)
      return send(res, 500, { error: 'SERVER_ERROR' })
    }
  }
}

export function hmacHex(secret, raw) {
  return crypto.createHmac('sha256', secret).update(raw).digest('hex')
}