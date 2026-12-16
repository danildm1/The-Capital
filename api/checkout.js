import { route, send, normalizeEmail, SLUG_RE, sameOrigin, rateLimit, clientIp, siteOrigin } from './_lib.js'

async function handle(req, res, deps) {
  const { db, env } = deps
  if (req.method !== 'POST') return send(res, 405, { error: 'METHOD_NOT_ALLOWED' })
  if (!sameOrigin(req, env)) return send(res, 403, { error: 'BAD_ORIGIN' })
  if (!rateLimit(deps, `checkout:${clientIp(req)}`, 15, 60_000)) return send(res, 429, { error: 'TOO_MANY_REQUESTS' })

  const body = req.body && typeof req.body === 'object' ? req.body : {}
  const email = normalizeEmail(body.email)
  if (!email) return send(res, 400, { error: 'INVALID_EMAIL' })

  const items = Array.isArray(body.items) ? body.items : []
  const slug = items[0]
  if (typeof slug !== 'string' || !SLUG_RE.test(slug)) return send(res, 400, { error: 'BAD_REQUEST' })
  if (body.consent !== true) return send(res, 400, { error: 'CONSENT_REQUIRED' })

  const origin = siteOrigin(env, req)

  const { data: product, error: pe } = await db
    .from('products')
    .select('id,slug,price_cents,currency,active')
    .eq('slug', slug)
    .maybeSingle()

  if (pe) throw pe
  if (!product || product.active === false) return send(res, 404, { error: 'PRODUCT_NOT_FOUND' })

  const { data: order, error: oe } = await db
    .from('orders')
    .insert({
      email,
      product_id: product.id,
      amount_cents: product.price_cents ?? 0,
      currency: product.currency || 'USD',
      status: 'pending',
    })
    .select('id')
    .single()

  if (oe) throw oe

  if (!env.USDPAY_SECRET_KEY) {
    return send(res, 200, {
      orderId: order.id,
      url: `${origin}/account.html?order=${order.id}`,
      pendingGateway: true,
    })
  }

  const resp = await deps.fetch(`${env.USDPAY_API_URL || 'https://usdpay.me'}/api/invoices`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${env.USDPAY_SECRET_KEY}`,
      'Idempotency-Key': String(order.id),
    },
    body: JSON.stringify({
      amount: ((product.price_cents ?? 0) / 100).toFixed(2),
      currency: product.currency || 'USD',
      orderId: String(order.id),
      callbackUrl: env.USDPAY_WEBHOOK_URL || `${origin}/api/webhook-usdpay`,
      returnUrl: `${origin}/account.html?order=${order.id}`,
    }),
  })

  const data = await resp.json().catch(() => null)
  const checkoutUrl = data?.invoice?.checkoutUrl || data?.checkoutUrl || data?.url
  if (!resp.ok || !checkoutUrl) {
    return send(res, 502, { error: 'PROVIDER_ERROR' })
  }

  await db
    .from('orders')
    .update({
      provider_invoice_id: data?.invoice?.id || data?.id || null,
      checkout_url: checkoutUrl,
    })
    .eq('id', order.id)

  return send(res, 200, { url: checkoutUrl, orderId: order.id })
}

export default route(handle)