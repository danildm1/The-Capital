import test from 'node:test'
import assert from 'node:assert/strict'
import { handle as me } from '../api/me.js'
import { handle as material } from '../api/material.js'
import { handle as authRequest } from '../api/auth/request.js'
import { handle as authRefresh } from '../api/auth/refresh.js'
import { handle as orderStatus } from '../api/order-status.js'
import { handle as catalog } from '../api/catalog.js'
import { _resetRateLimits } from '../api/_lib.js'
import { deps, seed, mkReq, mkRes, ORIGIN, PRODUCT_IDS } from './fake.js'

const bearer = (t) => ({ authorization: `Bearer ${t}` })
const own = (d, email, slug, revoked = null) => d.t.entitlements.push({ id: Math.random().toString(36), email, product_id: PRODUCT_IDS[slug], order_id: 'o', revoked_at: revoked })
async function call(fn, d, req) { _resetRateLimits(); const res = mkRes(); await fn(req, res, d.deps); return res }
const getMaterial = (d, slug, token) => call(material, d, mkReq({ headers: token ? bearer(token) : {}, query: { slug } }))

test('материал: без входа 401, без покупки 403 и в ответе нет текста платного материала', async () => {
  const d = deps(); const tok = d.login('stranger@example.com')
  const a = await getMaterial(d, 'foundations'); assert.equal(a.statusCode, 401)
  const b = await getMaterial(d, 'foundations', tok); assert.equal(b.statusCode, 403)
  for (const r of [a, b]) assert.ok(!JSON.stringify(r.body).includes('Платный контент') && !JSON.stringify(r.body).includes('html'))
  assert.equal((await getMaterial(d, 'foundations', 'tok_подделка_подделка_подделка')).statusCode, 401)
})

test('материал: покупатель получает текст; регистр email не важен', async () => {
  const d = deps(); own(d, 'buyer@example.com', 'foundations'); const tok = d.login('Buyer@Example.com')
  const r = await getMaterial(d, 'foundations', tok)
  assert.equal(r.statusCode, 200); assert.match(r.body.html, /Платный контент/); assert.equal(r.headers['cache-control'], 'no-store')
})

test('материал: чужая покупка не открывает другое направление; отозванный доступ закрывает', async () => {
  const d = deps({ initial: seed({ published: ['foundations', 'business'] }) }); own(d, 'buyer@example.com', 'foundations'); const tok = d.login('buyer@example.com')
  assert.equal((await getMaterial(d, 'business', tok)).statusCode, 403)
  d.t.entitlements[0].revoked_at = '2026-02-01'; assert.equal((await getMaterial(d, 'foundations', tok)).statusCode, 403)
})

test('материал: email без подтверждения не даёт доступа; опубликовано/не опубликовано', async () => {
  const d = deps(); own(d, 'buyer@example.com', 'foundations')
  assert.equal((await getMaterial(d, 'foundations', d.login('buyer@example.com', { confirmed: false }))).statusCode, 401)
  d.t.materials[0].published = false; const tok = d.login('buyer@example.com')
  const r = await getMaterial(d, 'foundations', tok); assert.equal(r.statusCode, 404); assert.equal(r.body.error, 'NOT_AVAILABLE_YET')
})

test('материал: плохой slug, комплект как материал, неверный метод', async () => {
  const d = deps(); const tok = d.login('a@b.co')
  assert.equal((await getMaterial(d, '../x', tok)).statusCode, 400); assert.equal((await getMaterial(d, 'all', tok)).statusCode, 404)
  assert.equal((await call(material, d, mkReq({ method: 'POST', headers: bearer(tok), query: { slug: 'foundations' } }))).statusCode, 405)
})

test('материал: выдаётся последняя опубликованная версия', async () => {
  const d = deps(); own(d, 'buyer@example.com', 'foundations')
  d.t.materials.push({ id: 'm2', product_id: PRODUCT_IDS.foundations, title: 'v2', version: 2, published: true, content_html: '<p>версия 2</p>' }, { id: 'm3', product_id: PRODUCT_IDS.foundations, title: 'v3', version: 3, published: false, content_html: '<p>черновик</p>' })
  const r = await getMaterial(d, 'foundations', d.login('buyer@example.com')); assert.equal(r.body.version, 2); assert.match(r.body.html, /версия 2/)
})

test('/api/me: нужен вход; видны пять направлений с признаками; никаких файлов, путей и текстов', async () => {
  const d = deps(); own(d, 'buyer@example.com', 'foundations')
  assert.equal((await call(me, d, mkReq({}))).statusCode, 401)
  const r = await call(me, d, mkReq({ headers: bearer(d.login('buyer@example.com')) }))
  assert.equal(r.statusCode, 200); assert.equal(r.body.email, 'buyer@example.com'); assert.equal(r.body.materials.length, 5)
  const f = r.body.materials.find((m) => m.slug === 'foundations'), b = r.body.materials.find((m) => m.slug === 'business')
  assert.deepEqual([f.owned, f.available, f.onSale, b.owned, b.available, b.onSale], [true, true, true, false, false, false])
  const text = JSON.stringify(r.body); assert.ok(!/storage|path|html|Платный контент|content/.test(text))
})

test('вход по ссылке: письмо уходит ТОЛЬКО тем, у кого есть покупки, а ответ одинаков (нельзя узнать, чей email в базе)', async () => {
  const d = deps(); own(d, 'buyer@example.com', 'foundations')
  const req = (email) => mkReq({ method: 'POST', headers: { origin: ORIGIN }, body: { email } })
  const a = await call(authRequest, d, req('Buyer@example.com')); const b = await call(authRequest, d, req('nobody@example.com'))
  assert.deepEqual([a.statusCode, a.body], [b.statusCode, b.body]); assert.equal(d.calls.otp.length, 1); assert.equal(d.calls.otp[0].email, 'buyer@example.com')
  assert.equal(d.calls.otp[0].options.emailRedirectTo, `${ORIGIN}/account.html`)
  assert.equal((await call(authRequest, d, mkReq({ method: 'POST', headers: { origin: 'https://evil.example' }, body: { email: 'buyer@example.com' } }))).statusCode, 403)
  assert.equal((await call(authRequest, d, req('плохой'))).statusCode, 400)
})

test('вход по ссылке: ограничение частоты (4-й запрос на один адрес за 10 минут)', async () => {
  const d = deps(); own(d, 'buyer@example.com', 'foundations'); _resetRateLimits(); let last
  for (let i = 0; i < 4; i++) { last = mkRes(); await authRequest(mkReq({ method: 'POST', headers: { origin: ORIGIN }, body: { email: 'buyer@example.com' } }), last, d.deps) }
  assert.equal(last.statusCode, 429); assert.equal(d.calls.otp.length, 3)
})

test('вход по ссылке: ошибка почтового сервиса не раскрывает деталей', async () => {
  const d = deps(); own(d, 'buyer@example.com', 'foundations'); d.faults.otp = { status: 500, message: 'smtp creds leaked' }
  const r = await call(authRequest, d, mkReq({ method: 'POST', headers: { origin: ORIGIN }, body: { email: 'buyer@example.com' } }))
  assert.equal(r.statusCode, 502); assert.deepEqual(r.body, { error: 'PROVIDER_ERROR' })
})

test('обновление сессии: рабочий токен даёт новую пару, чужой — 401', async () => {
  const d = deps(); const mk = (t) => mkReq({ method: 'POST', headers: { origin: ORIGIN }, body: { refresh_token: t } })
  assert.equal((await call(authRefresh, d, mk('good-refresh-token'))).statusCode, 200)
  assert.equal((await call(authRefresh, d, mk('bad-refresh-token-xxxx'))).statusCode, 401)
  assert.equal((await call(authRefresh, d, mk(123))).statusCode, 400)
  assert.equal((await call(authRefresh, d, mkReq({ method: 'POST', headers: {}, body: { refresh_token: 'good-refresh-token' } }))).statusCode, 403)
})

test('статус заказа: только статус; плохой id → 400; неизвестный → 404', async () => {
  const d = deps(); d.t.orders.push({ id: '11111111-1111-4111-8111-111111111111', status: 'pending', email: 'secret@example.com', total_cents: 200 })
  const ok = await call(orderStatus, d, mkReq({ query: { id: '11111111-1111-4111-8111-111111111111' } }))
  assert.deepEqual(ok.body, { status: 'pending' })
  assert.equal((await call(orderStatus, d, mkReq({ query: { id: 'not-a-uuid' } }))).statusCode, 400)
  assert.equal((await call(orderStatus, d, mkReq({ query: { id: '22222222-2222-4222-8222-222222222222' } }))).statusCode, 404)
})

test('каталог: продаётся только то, что опубликовано; комплект — когда готовы все пять', async () => {
  let d = deps(); let r = await call(catalog, d, mkReq({}))
  assert.deepEqual(r.body.items.filter((i) => i.available).map((i) => i.slug), ['foundations'])
  assert.ok(!JSON.stringify(r.body).includes('Платный контент'))
  d = deps({ initial: seed({ published: ['foundations', 'business', 'capital', 'casefiles', 'playbook'] }) }); r = await call(catalog, d, mkReq({}))
  assert.equal(r.body.items.filter((i) => i.available).length, 6); assert.equal(r.body.items.find((i) => i.slug === 'all').priceCents, 800)
})

test('сквозной сценарий: покупка → оплата → вход → чтение', async () => {
  const { handle: checkout } = await import('../api/checkout.js'); const { handle: webhook } = await import('../api/webhook/usdpay.js'); const { webhookReq } = await import('./fake.js')
  const d = deps(); _resetRateLimits()
  let res = mkRes(); await checkout(mkReq({ method: 'POST', headers: { origin: ORIGIN }, body: { items: ['foundations'], email: 'Reader@Example.com', consent: true } }), res, d.deps); assert.equal(res.statusCode, 200)
  const o = d.t.orders[0]; const tok = d.login('reader@example.com')
  assert.equal((await getMaterial(d, 'foundations', tok)).statusCode, 403, 'до оплаты доступа нет')
  res = mkRes(); await webhook(webhookReq({ event: 'invoice.paid', invoice: { id: o.provider_invoice_id } }, { key: 'e2e' }), res, d.deps); assert.equal(res.statusCode, 200)
  const r = await getMaterial(d, 'foundations', tok); assert.equal(r.statusCode, 200); assert.match(r.body.html, /Платный контент/)
})
