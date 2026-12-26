// GET /api/catalog: что реально продаётся сейчас (есть опубликованный материал). Сайт по этому ответу включает кнопки.

import { route, send } from './_lib.js'

export async function handle(req, res, deps) {
  const { db } = deps
  if (req.method !== 'GET') return send(res, 405, { error: 'METHOD_NOT_ALLOWED' })
  const { data: products, error } = await db.from('products').select('id,slug,kind,title,price_cents,currency,active').eq('active', true).order('sort_order')
  if (error) throw error
  const { data: mats, error: me } = await db.from('materials').select('product_id').eq('published', true)
  if (me) throw me
  const ready = new Set((mats || []).map((m) => m.product_id))
  const { data: links, error: le } = await db.from('bundle_items').select('bundle_id,product_id')
  if (le) throw le
  const items = (products || []).map((p) => {
    const parts = p.kind === 'bundle' ? (links || []).filter((l) => l.bundle_id === p.id).map((l) => l.product_id) : [p.id]
    return { slug: p.slug, kind: p.kind, title: p.title, priceCents: p.price_cents, currency: p.currency, available: parts.length > 0 && parts.every((id) => ready.has(id)) }
  })
  res.setHeader('Cache-Control', 'public, max-age=30, s-maxage=30')
  res.status(200).json({ items })
}

export default route(handle)
