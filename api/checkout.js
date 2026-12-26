// POST /api/checkout  { items: ["foundations"], email, consent: true }  →  { url, orderId }
// Цену и состав заказа определяет сервер по базе. Браузеру верим только в выборе товара и email.

import { route, send, normalizeEmail, SLUG_RE, sameOrigin, rateLimit, clientIp, siteOrigin, ConfigError } from './_lib.js'

const DEFAULT_CHECKOUT_HOSTS = ['usdpay.me']

function checkoutUrlAllowed(url, env) {
  let u
  try { u = new URL(url) } catch { return false }
  if (u.protocol !== 'https:') return false
  const hosts = String(env.USDPAY_CHECKOUT_HOSTS || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean)
  return (hosts.length ? hosts : DEFAULT_CHECKOUT_HOSTS).some((h) => u.hostname === h || u.hostname.endsWith('.' + h))
}

async function createAndLoadOrder(db, email, slug, idem) {
  const { data: orderId, error } = await db.rpc('create_order', { p_email: email, p_slugs: [slug], p_idem: idem })
  if (error) {
    if (/unknown_or_inactive_product/.test(error.message || '')) return { notFound: true }
    throw error
  }
  const { data: order, error: e2 } = await db
    .from('orders')
    .select('id,email,status,total_cents,currency,provider_invoice_id,checkout_url,expires_at')
    .eq('id', orderId)
    .single()
  if (e2) throw e2
  return { order }
}

export async function handle(req, res, deps) {
  const { db, env } = deps
  if (req.method !== 'POST') return send(res, 405, { error: 'METHOD_NOT_ALLOWED' })
  if (!sameOrigin(req, env)) return send(res, 403, { error: 'BAD_ORIGIN' })
  if (!rateLimit(deps, `checkout:${clientIp(req)}`, 10, 60_000)) return send(res, 429, { error: 'TOO_MANY_REQUESTS' })

  const body = req.body && typeof req.body === 'object' ? req.body : {}
  const email = normalizeEmail(body.email)
  if (!email) return send(res, 400, { error: 'INVALID_EMAIL' })
  const items = Array.isArray(body.items) ? body.items : []
  if (items.length !== 1 || typeof items[0] !== 'string' || !SLUG_RE.test(items[0])) return send(res, 400, { error: 'BAD_REQUEST' })
  if (body.consent !== true) return send(res, 400, { error: 'CONSENT_REQUIRED' })
  const slug = items[0]

  if (!env.USDPAY_SECRET_KEY) throw new ConfigError('USDPAY_SECRET_KEY')
  const origin = siteOrigin(env)

  // 1. Товар существует, продаётся и действительно содержит опубликованный материал (пустое не продаём).
  const { data: product, error: pe } = await db.from('products').select('id,slug,kind,active').eq('slug', slug).maybeSingle()
  if (pe) throw pe
  if (!product || !product.active) return send(res, 404, { error: 'PRODUCT_NOT_FOUND' })

  let componentIds = [product.id]
  if (product.kind === 'bundle') {
    const { data: items2, error } = await db.from('bundle_items').select('product_id').eq('bundle_id', product.id)
    if (error) throw error
    componentIds = (items2 || []).map((r) => r.product_id)
  }
  const { data: mats, error: me } = await db.from('materials').select('product_id').eq('published', true).in('product_id', componentIds)
  if (me) throw me
  if (!componentIds.length || new Set((mats || []).map((m) => m.product_id)).size !== componentIds.length) {
    return send(res, 409, { error: 'NOT_AVAILABLE_YET' })
  }

  // 2. Уже куплено: повторно не продаём.
  const { data: owned, error: oe } = await db.from('entitlements').select('product_id').eq('email', email).is('revoked_at', null).in('product_id', componentIds)
  if (oe) throw oe
  if (new Set((owned || []).map((r) => r.product_id)).size === componentIds.length) return send(res, 409, { error: 'ALREADY_OWNED' })

  // 3. Заказ (идемпотентно в пределах часа: повторное нажатие «Купить» не создаёт новых заказов).
  const now = deps.now()
  const base = `${slug}:${email}:${Math.floor(now / 3_600_000)}`
  let r = await createAndLoadOrder(db, email, slug, base)
  if (r.notFound) return send(res, 404, { error: 'PRODUCT_NOT_FOUND' })
  let order = r.order
  const stale = order.status === 'expired' || order.status === 'failed' || (order.status === 'pending' && order.expires_at && Date.parse(order.expires_at) <= now)
  if (stale) {
    r = await createAndLoadOrder(db, email, slug, `${base}:${order.id}`)
    if (r.notFound) return send(res, 404, { error: 'PRODUCT_NOT_FOUND' })
    order = r.order
  }
  if (order.status === 'paid') return send(res, 409, { error: 'ALREADY_PAID' })
  if (order.status !== 'pending') return send(res, 409, { error: 'BAD_REQUEST' })
  if (order.checkout_url && checkoutUrlAllowed(order.checkout_url, env)) return send(res, 200, { url: order.checkout_url, orderId: order.id })

  // 4. Счёт у провайдера. Ключ идемпотентности = id заказа: повтор вернёт тот же счёт, а не создаст второй.
  const payload = {
    amount: (order.total_cents / 100).toFixed(2),
    currency: order.currency,
    orderId: order.id,
    expiresInMinutes: 120,
    callbackUrl: env.USDPAY_WEBHOOK_URL || `${origin}/api/webhook/usdpay`,
    returnUrl: `${origin}/account.html?order=${order.id}`,
  }
  if (env.USDPAY_DEFAULT_NETWORK) payload.network = env.USDPAY_DEFAULT_NETWORK

  let resp, data
  try {
    resp = await deps.fetch(`${env.USDPAY_API_URL || 'https://usdpay.me'}/api/invoices`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${env.USDPAY_SECRET_KEY}`, 'Idempotency-Key': order.id },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(15_000),
    })
    data = await resp.json().catch(() => null)
  } catch (e) {
    console.error('[checkout] провайдер недоступен:', e?.name)
    return send(res, 502, { error: 'PROVIDER_ERROR' })
  }
  const invoice = data?.invoice
  if (!resp.ok || typeof invoice?.id !== 'string' || typeof invoice?.checkoutUrl !== 'string') {
    console.error('[checkout] неожиданный ответ провайдера: HTTP', resp.status, 'поля:', data ? Object.keys(data).join(',') : 'нет')
    return send(res, 502, { error: 'PROVIDER_ERROR' })
  }
  if (!checkoutUrlAllowed(invoice.checkoutUrl, env)) {
    console.error('[checkout] адрес оплаты не из разрешённого списка')
    return send(res, 502, { error: 'PROVIDER_ERROR' })
  }

  // 5. Без сохранённого id счёта вебхук не найдёт заказ, поэтому при сбое записи оплату не предлагаем.
  const { error: ue } = await db.from('orders').update({ provider_invoice_id: invoice.id, checkout_url: invoice.checkoutUrl }).eq('id', order.id).eq('status', 'pending')
  if (ue) throw ue
  return send(res, 200, { url: invoice.checkoutUrl, orderId: order.id })
}

export default route(handle)
