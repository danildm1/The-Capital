import { route, send, normalizeEmail, SLUG_RE, rateLimit, clientIp } from './_lib.js'

async function handle(req, res, deps) {
  const { db } = deps
  if (req.method !== 'GET' && req.method !== 'POST') {
    return send(res, 405, { error: 'METHOD_NOT_ALLOWED' })
  }
  if (!rateLimit(deps, `access:${clientIp(req)}`, 30, 60_000)) {
    return send(res, 429, { error: 'TOO_MANY_REQUESTS' })
  }

  const src = req.method === 'GET' ? req.query || {} : req.body || {}
  const email = normalizeEmail(src.email)
  if (!email) return send(res, 400, { error: 'INVALID_EMAIL' })

  const slug = typeof src.slug === 'string' && src.slug.trim() ? src.slug.trim().toLowerCase() : null
  if (slug && !SLUG_RE.test(slug)) return send(res, 400, { error: 'INVALID_SLUG' })

  const { data: rows, error: ee } = await db
    .from('entitlements')
    .select('product_id, created_at, products(id, slug, title)')
    .eq('email', email)
    .is('revoked_at', null)

  if (ee) throw ee

  const ownedProducts = (rows || [])
    .map((r) => r.products)
    .filter(Boolean)

  if (!slug) {
    return send(res, 200, {
      ok: true,
      email,
      items: ownedProducts.map((p) => ({ slug: p.slug, title: p.title })),
    })
  }

  const targetProduct = ownedProducts.find((p) => p.slug === slug)
  if (!targetProduct) {
    return send(res, 403, { error: 'NO_ACCESS' })
  }

  const { data: material, error: me } = await db
    .from('materials')
    .select('slug, title, content, updated_at')
    .eq('product_id', targetProduct.id)
    .maybeSingle()

  if (me) throw me
  if (!material) {
    return send(res, 200, {
      ok: true,
      access: true,
      slug: targetProduct.slug,
      title: targetProduct.title,
      content: '',
      note: 'MATERIAL_CONTENT_NOT_UPLOADED_YET',
    })
  }

  return send(res, 200, {
    ok: true,
    access: true,
    slug: material.slug || targetProduct.slug,
    title: material.title || targetProduct.title,
    content: material.content,
    updatedAt: material.updated_at,
  })
}

export default route(handle)