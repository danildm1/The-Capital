// GET /api/me: кто вошёл и какие из пяти направлений куплены. Файлов и путей хранилища здесь нет.

import { route, send, authedEmail } from './_lib.js'

export async function handle(req, res, deps) {
  const { db } = deps
  if (req.method !== 'GET') return send(res, 405, { error: 'METHOD_NOT_ALLOWED' })
  const email = await authedEmail(deps, req)
  if (!email) return send(res, 401, { error: 'UNAUTHENTICATED' })

  const { data: products, error: pe } = await db.from('products').select('id,slug,title,direction_no,active').eq('kind', 'single').order('sort_order')
  if (pe) throw pe
  const { data: owned, error: oe } = await db.from('entitlements').select('product_id').eq('email', email).is('revoked_at', null)
  if (oe) throw oe
  const { data: mats, error: me } = await db.from('materials').select('product_id').eq('published', true)
  if (me) throw me
  const ownedSet = new Set((owned || []).map((r) => r.product_id))
  const readySet = new Set((mats || []).map((r) => r.product_id))

  return send(res, 200, {
    email,
    materials: (products || []).map((p) => ({
      slug: p.slug,
      title: p.title,
      direction: p.direction_no,
      owned: ownedSet.has(p.id),
      available: readySet.has(p.id),
      onSale: !!p.active && readySet.has(p.id),
    })),
  })
}

export default route(handle)
