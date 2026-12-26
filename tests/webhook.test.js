import test from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { handle as checkout } from '../api/checkout.js'
import { handle as webhook, classify } from '../api/webhook/usdpay.js'
import { _resetRateLimits } from '../api/_lib.js'
import { deps, seed, mkReq, mkRes, webhookReq, ORIGIN, PRODUCT_IDS, SECRET } from './fake.js'

async function buy(d, slug = 'foundations', email = 'buyer@example.com') {
  _resetRateLimits(); const res = mkRes()
  await checkout(mkReq({ method: 'POST', headers: { origin: ORIGIN }, body: { items: [slug], email, consent: true } }), res, d.deps)
  assert.equal(res.statusCode, 200)
  return d.t.orders.at(-1)
}
const paidPayload = (o, shape = 1) => shape === 1
  ? { event: 'invoice.paid', data: { invoice: { id: o.provider_invoice_id, orderId: o.id, status: 'paid' } } }
  : { type: 'invoice.paid', invoice_id: o.provider_invoice_id, meta: { anything: [1, 2, { nested: 'x' }] } }
async function hook(d, req) { const res = mkRes(); await webhook(req, res, d.deps); return res }

test('подписанное invoice.paid выдаёт доступ ровно один раз и отправляет письмо со ссылкой входа', async () => {
  const d = deps(); const o = await buy(d)
  const res = await hook(d, webhookReq(paidPayload(o), { key: 'evt-1' }))
  assert.equal(res.statusCode, 200)
  assert.equal(d.t.orders[0].status, 'paid')
  assert.deepEqual(d.t.entitlements.map((e) => [e.email, e.product_id]), [['buyer@example.com', PRODUCT_IDS.foundations]])
  assert.equal(d.calls.otp.length, 1); assert.equal(d.calls.otp[0].email, 'buyer@example.com')
  assert.equal(d.calls.otp[0].options.emailRedirectTo, `${ORIGIN}/account.html`)
  assert.ok(d.t.payment_events[0].processed_at && !d.t.payment_events[0].process_error)
  assert.equal(d.t.payment_events[0].order_id, o.id)
})

test('форма тела не важна: событие и номер счёта находятся по значениям, а не по именам полей', async () => {
  const d = deps(); const o = await buy(d)
  assert.equal((await hook(d, webhookReq(paidPayload(o, 2), { key: 'evt-2' }))).statusCode, 200)
  assert.equal(d.t.orders[0].status, 'paid')
})

test('БЕЗ ПОДПИСИ или с неверной подписью доступ не выдаётся и ничего не записывается', async () => {
  const d = deps(); const o = await buy(d)
  for (const req of [webhookReq(paidPayload(o), { signature: false }), webhookReq(paidPayload(o), { secret: 'другой-секрет' }), webhookReq(paidPayload(o), { headers: { 'x-usdpay-signature': 'sha256=' + 'a'.repeat(64) } }), webhookReq(paidPayload(o), { headers: { 'x-usdpay-signature': 'мусор' } })]) {
    assert.equal((await hook(d, req)).statusCode, 401)
  }
  assert.equal(d.t.entitlements.length, 0); assert.equal(d.t.orders[0].status, 'pending'); assert.equal(d.t.payment_events.length, 0); assert.equal(d.calls.otp.length, 0)
})

test('секрет вебхука не задан: уведомления НЕ принимаются «на веру»', async () => {
  const d = deps({ env: { USDPAY_WEBHOOK_SECRET: '' } }); const o = await buy(d)
  await assert.rejects(() => hook(d, webhookReq(paidPayload(o), { signature: false })), /USDPAY_WEBHOOK_SECRET/)
  assert.equal(d.t.entitlements.length, 0)
})

test('подпись привязана к СЫРОМУ телу: переупакованный JSON с той же подписью отвергается', async () => {
  const d = deps(); const o = await buy(d)
  const compact = Buffer.from(JSON.stringify(paidPayload(o)))
  const sig = crypto.createHmac('sha256', SECRET).update(compact).digest('hex')
  const spaced = Buffer.from(JSON.stringify(paidPayload(o), null, 2))
  const req = webhookReq(spaced, { signature: false, headers: { 'x-usdpay-signature': 'sha256=' + sig } })
  assert.equal((await hook(d, req)).statusCode, 401)
  assert.equal(d.t.entitlements.length, 0)
})

test('подпись принимается и с префиксом sha256=, и без него', async () => {
  for (const prefix of ['sha256=', '']) {
    const d = deps(); const o = await buy(d)
    assert.equal((await hook(d, webhookReq(paidPayload(o), { prefix, key: 'k' }))).statusCode, 200); assert.equal(d.t.entitlements.length, 1)
  }
})

test('повторная доставка того же события: подтверждается, но ничего не выдаётся и письмо не уходит второй раз', async () => {
  const d = deps(); const o = await buy(d)
  await hook(d, webhookReq(paidPayload(o), { key: 'same' }))
  const again = await hook(d, webhookReq(paidPayload(o), { key: 'same' }))
  assert.equal(again.statusCode, 200); assert.equal(again.body.duplicate, true)
  assert.equal(d.t.entitlements.length, 1); assert.equal(d.calls.otp.length, 1); assert.equal(d.t.payment_events.length, 1)
})

test('то же «оплачено» под новым ключом идемпотентности: доступ и письмо не дублируются', async () => {
  const d = deps(); const o = await buy(d)
  await hook(d, webhookReq(paidPayload(o), { key: 'a' })); await hook(d, webhookReq(paidPayload(o), { key: 'b' }))
  assert.equal(d.t.entitlements.length, 1); assert.equal(d.calls.otp.length, 1); assert.equal(d.t.payment_events.length, 2)
})

test('одновременные доставки одного платежа: один доступ, одно письмо', async () => {
  const d = deps(); const o = await buy(d)
  const rs = await Promise.all([hook(d, webhookReq(paidPayload(o), { key: 'p1' })), hook(d, webhookReq(paidPayload(o), { key: 'p2' })), hook(d, webhookReq(paidPayload(o), { key: 'p1' }))])
  assert.ok(rs.every((r) => r.statusCode === 200)); assert.equal(d.t.entitlements.length, 1); assert.equal(d.calls.otp.length, 1)
})

test('незнакомое событие или чужой счёт: подтверждается, записывается с причиной, доступа нет', async () => {
  const d = deps(); const o = await buy(d)
  await hook(d, webhookReq({ event: 'invoice.created', invoice: { id: o.provider_invoice_id } }, { key: 'u1' }))
  await hook(d, webhookReq({ event: 'invoice.paid', invoice: { id: 'inv_someoneelse99' } }, { key: 'u2' }))
  await hook(d, webhookReq({ event: 'invoice.paid' }, { key: 'u3' }))
  assert.equal(d.t.entitlements.length, 0); assert.equal(d.t.orders[0].status, 'pending')
  assert.deepEqual(d.t.payment_events.map((e) => e.process_error), ['unrecognized_event', 'order_not_found', 'no_invoice_id'])
  assert.ok(d.t.payment_events.every((e) => e.processed_at))
})

test('противоречивое событие (и paid, и expired) не считается оплатой', () => {
  assert.equal(classify({ a: 'invoice.paid', b: 'invoice.expired', c: 'inv_abcd1234' }).event, 'unknown')
  assert.equal(classify({ a: 'invoice.paid', c: ['inv_abcd1234'] }).event, 'paid')
})

test('просрочка и поздняя оплата: заказ помечается просроченным, но поздняя оплата всё равно выдаёт доступ', async () => {
  const d = deps(); const o = await buy(d)
  await hook(d, webhookReq({ event: 'invoice.expired', invoice: { id: o.provider_invoice_id } }, { key: 'x1' }))
  assert.equal(d.t.orders[0].status, 'expired'); assert.equal(d.t.entitlements.length, 0)
  await hook(d, webhookReq(paidPayload(o), { key: 'x2' }))
  assert.equal(d.t.orders[0].status, 'paid'); assert.equal(d.t.entitlements.length, 1)
})

test('«просрочено» не отменяет уже оплаченный заказ', async () => {
  const d = deps(); const o = await buy(d)
  await hook(d, webhookReq(paidPayload(o), { key: 'y1' })); await hook(d, webhookReq({ event: 'invoice.expired', invoice: { id: o.provider_invoice_id } }, { key: 'y2' }))
  assert.equal(d.t.orders[0].status, 'paid'); assert.equal(d.t.entitlements.length, 1)
})

test('комплект: оплаченный заказ раскрывается в пять прав доступа', async () => {
  const d = deps({ initial: seed({ published: ['foundations', 'business', 'capital', 'casefiles', 'playbook'] }) }); const o = await buy(d, 'all')
  await hook(d, webhookReq(paidPayload(o), { key: 'b1' }))
  assert.equal(d.t.entitlements.length, 5); assert.equal(new Set(d.t.entitlements.map((e) => e.product_id)).size, 5)
})

test('временный сбой базы: 500 (провайдер повторит), событие остаётся необработанным, повтор успешен', async () => {
  const d = deps(); const o = await buy(d)
  d.faults.rpc = { message: 'connection reset' }
  const first = await mkRes(); await assert.rejects(() => webhook(webhookReq(paidPayload(o), { key: 'r1' }), first, d.deps), (e) => e.message === 'connection reset')
  assert.equal(d.t.entitlements.length, 0); assert.equal(d.t.payment_events[0].processed_at, null)
  const retry = await hook(d, webhookReq(paidPayload(o), { key: 'r1' }))
  assert.equal(retry.statusCode, 200); assert.equal(d.t.entitlements.length, 1); assert.ok(d.t.payment_events[0].processed_at)
})

test('сбой отправки письма не ломает выдачу доступа', async () => {
  const d = deps(); const o = await buy(d); d.faults.otp = { status: 500 }
  assert.equal((await hook(d, webhookReq(paidPayload(o), { key: 'm1' }))).statusCode, 200); assert.equal(d.t.entitlements.length, 1)
})

test('заказ уже отменён/отклонён: оплата не выдаёт доступ, ошибка записана', async () => {
  const d = deps(); const o = await buy(d); d.t.orders[0].status = 'refunded'
  const res = await hook(d, webhookReq(paidPayload(o), { key: 'f1' }))
  assert.equal(res.statusCode, 200); assert.equal(d.t.entitlements.length, 0); assert.match(d.t.payment_events[0].process_error, /order_not_payable/)
})

test('слишком большое и некорректное тело', async () => {
  const d = deps()
  await assert.rejects(() => hook(d, webhookReq(Buffer.alloc(300 * 1024, 97))), (e) => e.status === 413)
  assert.equal((await hook(d, webhookReq('не json', { key: 'j' }))).statusCode, 400)
  assert.equal((await hook(d, Object.assign(webhookReq({}), { method: 'GET' }))).statusCode, 405)
})
