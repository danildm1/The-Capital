import test from 'node:test'
import assert from 'node:assert/strict'
import { handle } from '../api/checkout.js'
import { _resetRateLimits } from '../api/_lib.js'
import { deps, seed, mkReq, mkRes, makeFetch, okInvoice, invoiceIdFor, jsonResponse, ORIGIN, PRODUCT_IDS } from './fake.js'

const post = (body, headers = { origin: ORIGIN }) => mkReq({ method: 'POST', headers, body })
const good = { items: ['foundations'], email: 'Buyer@Example.com', consent: true }
async function run(d, req) { _resetRateLimits(); const res = mkRes(); await handle(req, res, d.deps); return res }

test('успешная покупка: заказ из базы, счёт у провайдера, ссылка на оплату', async () => {
  const d = deps(); const res = await run(d, post(good))
  assert.equal(res.statusCode, 200)
  assert.match(res.body.url, /^https:\/\/pay\.usdpay\.me\//)
  const o = d.t.orders[0]
  assert.equal(o.email, 'buyer@example.com', 'email приведён к нижнему регистру')
  assert.equal(o.total_cents, 200); assert.equal(o.provider_invoice_id, invoiceIdFor(o.id)); assert.equal(o.status, 'pending')
  const call = d.deps.fetch.log[0]
  assert.equal(call.url, 'https://usdpay.me/api/invoices')
  assert.equal(call.init.headers.Authorization, 'Bearer sk_live_test')
  assert.equal(call.init.headers['Idempotency-Key'], o.id)
  assert.equal(call.body.amount, '2.00'); assert.equal(call.body.currency, 'USD'); assert.equal(call.body.orderId, o.id)
  assert.equal(call.body.callbackUrl, `${ORIGIN}/api/webhook/usdpay`)
  assert.equal(call.body.returnUrl, `${ORIGIN}/account.html?order=${o.id}`)
  assert.ok(!JSON.stringify(call.body).includes('buyer@example.com'), 'email не попадает в адреса и тело счёта')
  assert.equal(res.headers['cache-control'], 'no-store')
})

test('цену нельзя подменить из браузера: берётся из базы', async () => {
  const d = deps(); await run(d, post({ ...good, price: 1, amount: '0.01', total_cents: 1, price_cents: 1 }))
  assert.equal(d.t.orders[0].total_cents, 200); assert.equal(d.deps.fetch.log[0].body.amount, '2.00')
})

test('повторное нажатие «Купить»: тот же заказ и та же ссылка, второй счёт не создаётся', async () => {
  const d = deps(); const a = await run(d, post(good)); const b = await run(d, post(good))
  assert.equal(a.body.url, b.body.url); assert.equal(d.t.orders.length, 1); assert.equal(d.deps.fetch.log.length, 1)
})

test('просроченный заказ заменяется новым', async () => {
  const d = deps(); await run(d, post(good)); d.t.orders[0].status = 'expired'
  const res = await run(d, post(good)); assert.equal(res.statusCode, 200); assert.equal(d.t.orders.length, 2)
})

test('защита входа: чужой источник, нет согласия, плохой email, плохой товар, не тот метод', async () => {
  const d = deps()
  assert.equal((await run(d, post(good, { origin: 'https://evil.example' }))).statusCode, 403)
  assert.equal((await run(d, mkReq({ method: 'POST', headers: {}, body: good }))).statusCode, 403)
  assert.equal((await run(d, post({ ...good, consent: false }))).body.error, 'CONSENT_REQUIRED')
  assert.equal((await run(d, post({ ...good, consent: 'true' }))).body.error, 'CONSENT_REQUIRED')
  assert.equal((await run(d, post({ ...good, email: 'нет' }))).body.error, 'INVALID_EMAIL')
  assert.equal((await run(d, post({ ...good, items: [] }))).body.error, 'BAD_REQUEST')
  assert.equal((await run(d, post({ ...good, items: ['foundations', 'business'] }))).body.error, 'BAD_REQUEST')
  assert.equal((await run(d, post({ ...good, items: ['../etc/passwd'] }))).body.error, 'BAD_REQUEST')
  assert.equal((await run(d, post({ ...good, items: ['nonexistent'] }))).body.error, 'PRODUCT_NOT_FOUND')
  assert.equal((await run(d, mkReq({ method: 'GET', headers: { origin: ORIGIN } }))).statusCode, 405)
  assert.equal(d.t.orders.length, 0); assert.equal(d.deps.fetch.log.length, 0)
})

test('нельзя продать то, чего ещё нет: направление без опубликованного материала', async () => {
  const d = deps(); const res = await run(d, post({ ...good, items: ['business'] }))
  assert.equal(res.statusCode, 409); assert.equal(res.body.error, 'NOT_AVAILABLE_YET'); assert.equal(d.t.orders.length, 0)
})

test('комплект продаётся только когда опубликованы все пять направлений', async () => {
  let d = deps(); assert.equal((await run(d, post({ ...good, items: ['all'] }))).body.error, 'NOT_AVAILABLE_YET')
  d = deps({ initial: seed({ published: ['foundations', 'business', 'capital', 'casefiles', 'playbook'] }) })
  const res = await run(d, post({ ...good, items: ['all'] })); assert.equal(res.statusCode, 200)
  assert.equal(d.t.orders[0].total_cents, 800); assert.equal(d.deps.fetch.log[0].body.amount, '8.00')
})

test('уже купленное повторно не продаётся', async () => {
  const d = deps(); d.t.entitlements.push({ id: 'e1', email: 'buyer@example.com', product_id: PRODUCT_IDS.foundations, order_id: 'o', revoked_at: null })
  const res = await run(d, post(good)); assert.equal(res.body.error, 'ALREADY_OWNED'); assert.equal(d.deps.fetch.log.length, 0)
  d.t.entitlements[0].revoked_at = '2026-01-01'; assert.equal((await run(d, post(good))).statusCode, 200, 'отозванный доступ можно купить снова')
})

test('сбои провайдера: безопасный ответ без деталей, заказ остаётся неоплаченным', async () => {
  for (const f of [makeFetch(async () => jsonResponse(500, { error: 'secret internals', hint: 'sk_live_test' })), makeFetch(async () => { throw new Error('ECONNRESET sk_live_test') }), makeFetch(async () => jsonResponse(200, { nothing: true }))]) {
    const d = deps({ fetch: f }); const res = await run(d, post(good))
    assert.equal(res.statusCode, 502); assert.deepEqual(res.body, { error: 'PROVIDER_ERROR' })
    assert.ok(!JSON.stringify(res.body).includes('sk_live') && !JSON.stringify(res.body).includes('secret'))
    assert.equal(d.t.orders[0].provider_invoice_id, null)
  }
})

test('ссылка на оплату не с домена USDPAY отвергается (защита от подмены)', async () => {
  for (const host of ['evil.example', 'usdpay.me.evil.example', 'notusdpay.me']) {
    const d = deps({ fetch: makeFetch(okInvoice('inv_x1234', host)) })
    assert.equal((await run(d, post(good))).statusCode, 502, host)
  }
  const d = deps({ fetch: makeFetch(async () => jsonResponse(200, { invoice: { id: 'inv_x1234', checkoutUrl: 'http://usdpay.me/c/1' } })) })
  assert.equal((await run(d, post(good))).statusCode, 502, 'http без шифрования')
})

test('нет ключа USDPAY: честное «не настроено», а не успех', async () => {
  const d = deps({ env: { USDPAY_SECRET_KEY: '' } }); const res = await mkRes()
  await assert.rejects(() => handle(post(good), res, d.deps), /USDPAY_SECRET_KEY/)
})

test('ограничение частоты: 11-й запрос за минуту отклоняется', async () => {
  const d = deps(); _resetRateLimits(); let last
  for (let i = 0; i < 11; i++) { last = mkRes(); await handle(post({ ...good, email: `u${i}@example.com` }), last, d.deps) }
  assert.equal(last.statusCode, 429)
})
