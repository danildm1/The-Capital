// GET /api/material?slug=foundations: текст купленного материала. Выдаётся только владельцу доступа.

import { route, send, authedEmail, SLUG_RE } from './_lib.js'

export async function handle(req, res, deps) {
  const { db } = deps
  if (req.method !== 'GET') return send(res, 405, { error: 'METHOD_NOT_ALLOWED' })
  const slug = req.query?.slug
  if (typeof slug !== 'string' || !SLUG_RE.test(slug)) return send(res, 400, { error: 'BAD_REQUEST' })
  const email = await authedEmail(deps, req)
  if (!email) return send(res, 401, { error: 'UNAUTHENTICATED' })

  const { data: product, error: pe } = await db.from('products').select('id,title,kind').eq('slug', slug).maybeSingle()
  if (pe) throw pe
  if (!product || product.kind !== 'single') return send(res, 404, { error: 'NOT_FOUND' })

  const { data: ent, error: ee } = await db.from('entitlements').select('id').eq('email', email).eq('product_id', product.id).is('revoked_at', null).limit(1)
  if (ee) throw ee
  if (!ent || !ent.length) return send(res, 403, { error: 'NOT_PURCHASED' })

  const { data: mats, error: me } = await db
    .from('materials')
    .select('title,version,content_html')
    .eq('product_id', product.id)
    .eq('published', true)
    .order('version', { ascending: false })
    .limit(1)
  if (me) throw me
  const m = mats && mats[0]
  if (!m || !m.content_html) return send(res, 404, { error: 'NOT_AVAILABLE_YET' })
  return send(res, 200, { slug, title: m.title || product.title, version: m.version, html: m.content_html })
}

export default route(handle)
