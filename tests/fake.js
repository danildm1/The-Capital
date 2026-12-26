// Поддельные Supabase, USDPAY, запросы и ответы для проверки серверного кода без сети.
// ВАЖНО: это не настоящая база. Функции create_order и mark_order_paid повторяют логику из schema.sql на JavaScript;
// сам SQL проверяется отдельно, на тестовом проекте Supabase (см. LAUNCH.md).
import crypto from 'node:crypto'
import { Readable } from 'node:stream'

export const SECRET = 'whsec_test_secret'
export const ENV = {
  SITE_URL: 'https://thecapital.example',
  SUPABASE_URL: 'https://x.supabase.co',
  SUPABASE_SECRET_KEY: 'sb_secret_test',
  USDPAY_SECRET_KEY: 'sk_live_test',
  USDPAY_WEBHOOK_SECRET: SECRET,
}
export const ORIGIN = 'https://thecapital.example'

const U = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
export const PRODUCT_IDS = { foundations: U(1), business: U(2), capital: U(3), casefiles: U(4), playbook: U(5), all: U(10) }

export function seed({ published = ['foundations'], active = true } = {}) {
  const names = { foundations: 'THE FOUNDATIONS', business: 'THE BUSINESS', capital: 'THE CAPITAL', casefiles: 'THE CASE FILES', playbook: 'THE PLAYBOOK' }
  const products = Object.keys(names).map((slug, i) => ({ id: PRODUCT_IDS[slug], slug, kind: 'single', title: names[slug], direction_no: i + 1, price_cents: 200, currency: 'USD', active, sort_order: i + 1 }))
  products.push({ id: PRODUCT_IDS.all, slug: 'all', kind: 'bundle', title: 'Все пять направлений', direction_no: null, price_cents: 800, currency: 'USD', active, sort_order: 10 })
  return {
    products,
    bundle_items: Object.keys(names).map((s) => ({ bundle_id: PRODUCT_IDS.all, product_id: PRODUCT_IDS[s] })),
    materials: published.map((s, i) => ({ id: U(100 + i), product_id: PRODUCT_IDS[s], title: names[s], version: 1, published: true, content_html: `<h2>Тайный текст ${s}</h2><p>Платный контент.</p>` })),
    orders: [], order_items: [], entitlements: [], payment_events: [],
  }
}

export function makeDb(initial = seed()) {
  const t = structuredClone(initial)
  const sessions = new Map()
  const calls = { otp: [], rpc: [] }
  const faults = { rpc: null, otp: null }

  class Q {
    constructor(table) { this.table = table; this.f = []; this.op = 'select'; this.returning = false; this.ord = null; this.lim = null; this.mode = 'many' }
    select() { if (this.op !== 'select') this.returning = true; return this }
    insert(p) { this.op = 'insert'; this.payload = p; return this }
    update(p) { this.op = 'update'; this.payload = p; return this }
    eq(c, v) { this.f.push((r) => r[c] === v); return this }
    is(c, v) { this.f.push((r) => (v === null ? r[c] == null : r[c] === v)); return this }
    in(c, vs) { this.f.push((r) => vs.includes(r[c])); return this }
    order(c, o = {}) { this.ord = [c, o.ascending === false ? -1 : 1]; return this }
    limit(n) { this.lim = n; return this }
    single() { this.mode = 'single'; return this }
    maybeSingle() { this.mode = 'maybe'; return this }
    then(res, rej) { return Promise.resolve(this.run()).then(res, rej) }
    run() {
      const rows = t[this.table]
      const match = () => rows.filter((r) => this.f.every((fn) => fn(r)))
      let out
      if (this.op === 'insert') {
        const row = { id: crypto.randomUUID(), created_at: new Date().toISOString(), processed_at: null, process_error: null, ...this.payload }
        if (this.table === 'payment_events' && rows.some((r) => r.provider === row.provider && r.event_id === row.event_id)) {
          return { data: null, error: { code: '23505', message: 'duplicate key value violates unique constraint' } }
        }
        rows.push(row); out = [row]
      } else if (this.op === 'update') {
        const hit = match()
        if (this.payload.provider_invoice_id && rows.some((r) => r !== hit[0] && r.provider === 'usdpay' && r.provider_invoice_id === this.payload.provider_invoice_id)) {
          return { data: null, error: { code: '23505', message: 'duplicate' } }
        }
        hit.forEach((r) => Object.assign(r, this.payload)); out = hit
      } else {
        out = match()
        if (this.ord) out = [...out].sort((a, b) => (a[this.ord[0]] > b[this.ord[0]] ? 1 : -1) * this.ord[1])
        if (this.lim != null) out = out.slice(0, this.lim)
      }
      out = out.map((r) => ({ ...r }))
      if ((this.op === 'insert' || this.op === 'update') && !this.returning) return { data: null, error: null }
      if (this.mode === 'single') return out.length === 1 ? { data: out[0], error: null } : { data: null, error: { code: 'PGRST116', message: 'expected one row' } }
      if (this.mode === 'maybe') return out.length > 1 ? { data: null, error: { code: 'PGRST116', message: 'many' } } : { data: out[0] ?? null, error: null }
      return { data: out, error: null }
    }
  }

  const rpc = {
    create_order({ p_email, p_slugs, p_idem }) {
      if (!p_slugs?.length) return { error: { message: 'empty_order' } }
      if (p_idem) { const ex = t.orders.find((o) => o.idempotency_key === p_idem); if (ex) return { data: ex.id } }
      const slugs = [...new Set(p_slugs)]
      const prods = t.products.filter((p) => slugs.includes(p.slug) && p.active)
      if (prods.length !== slugs.length) return { error: { message: 'unknown_or_inactive_product' } }
      if (prods.some((p) => p.kind === 'bundle') && prods.length > 1) return { error: { message: 'bundle_with_singles' } }
      const order = { id: crypto.randomUUID(), email: p_email.toLowerCase(), status: 'pending', total_cents: prods.reduce((s, p) => s + p.price_cents, 0), currency: 'USD', provider: 'usdpay', provider_invoice_id: null, checkout_url: null, idempotency_key: p_idem, created_at: new Date().toISOString(), expires_at: new Date(Date.now() + 7200_000).toISOString(), paid_at: null }
      t.orders.push(order)
      prods.forEach((p) => t.order_items.push({ order_id: order.id, product_id: p.id, unit_price_cents: p.price_cents }))
      return { data: order.id }
    },
    mark_order_paid({ p_order_id, p_paid_cents }) {
      const o = t.orders.find((x) => x.id === p_order_id)
      if (!o) return { error: { message: 'order_not_found' } }
      if (o.status === 'paid') return { data: [{ granted: 0, already_paid: true }] }
      if (!['pending', 'expired'].includes(o.status)) return { error: { message: `order_not_payable: ${o.status}` } }
      if (p_paid_cents < o.total_cents) return { error: { message: 'underpaid' } }
      o.status = 'paid'; o.paid_at = new Date().toISOString()
      const ids = new Set()
      for (const it of t.order_items.filter((i) => i.order_id === o.id)) {
        const p = t.products.find((x) => x.id === it.product_id)
        if (p.kind === 'single') ids.add(p.id)
        else t.bundle_items.filter((b) => b.bundle_id === p.id).forEach((b) => ids.add(b.product_id))
      }
      let granted = 0
      for (const pid of ids) if (!t.entitlements.some((e) => e.email === o.email && e.product_id === pid)) { t.entitlements.push({ id: crypto.randomUUID(), email: o.email, product_id: pid, order_id: o.id, revoked_at: null }); granted++ }
      return { data: [{ granted, already_paid: false }] }
    },
  }

  const db = {
    from: (table) => new Q(table),
    async rpc(name, args) {
      calls.rpc.push(name)
      if (faults.rpc) { const e = faults.rpc; faults.rpc = null; return { error: e } }
      const r = rpc[name](args)
      return { data: r.data ?? null, error: r.error ?? null }
    },
    auth: { async getUser(token) { const u = sessions.get(token); return u ? { data: { user: u }, error: null } : { data: { user: null }, error: { message: 'invalid' } } } },
  }
  const authClient = {
    auth: {
      async signInWithOtp(args) { if (faults.otp) return { error: faults.otp }; calls.otp.push(args); return { data: {}, error: null } },
      async refreshSession({ refresh_token }) { return refresh_token === 'good-refresh-token' ? { data: { session: { access_token: 'new-access-token-xxxxxxxx', refresh_token: 'new-refresh-token', expires_at: 1 } }, error: null } : { data: { session: null }, error: { message: 'bad' } } },
    },
  }
  const login = (email, { confirmed = true } = {}) => { const token = 'tok_' + crypto.randomBytes(16).toString('hex'); sessions.set(token, { email, email_confirmed_at: confirmed ? '2026-01-01' : null }); return token }
  return { db, authClient, t, calls, faults, login }
}

export function makeFetch(handler) {
  const log = []
  const fn = async (url, init) => { log.push({ url, init, body: init?.body ? JSON.parse(init.body) : null }); return handler(url, init, log.length) }
  fn.log = log
  return fn
}
export const jsonResponse = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body })
// Каждый заказ получает свой счёт (как у настоящего провайдера); id можно задать явно.
export const invoiceIdFor = (orderId) => 'inv_' + orderId.replace(/-/g, '').slice(0, 12)
export const okInvoice = (fixedId, host = 'pay.usdpay.me') => async (url, init) => {
  const id = fixedId || invoiceIdFor(JSON.parse(init.body).orderId)
  return jsonResponse(200, { invoice: { id, checkoutUrl: `https://${host}/c/${id}`, status: 'pending' } })
}

export function deps(over = {}) {
  const d = makeDb(over.initial)
  let now = over.now ?? Date.parse('2026-12-01T12:00:00Z')
  return { ...d, deps: { env: { ...ENV, ...(over.env || {}) }, db: d.db, authClient: over.noAuthClient ? null : d.authClient, fetch: over.fetch || makeFetch(okInvoice()), now: () => now }, advance: (ms) => { now += ms } }
}

export function mkRes() {
  return { statusCode: 0, headers: {}, body: null, setHeader(k, v) { this.headers[k.toLowerCase()] = v }, status(c) { this.statusCode = c; return this }, json(b) { this.body = b; return this } }
}
export function mkReq({ method = 'GET', headers = {}, body, query } = {}) {
  return { method, headers, body, query, socket: { remoteAddress: '203.0.113.9' } }
}
export function webhookReq(raw, { headers = {}, signature = true, secret = SECRET, prefix = 'sha256=', key } = {}) {
  const buf = Buffer.isBuffer(raw) ? raw : Buffer.from(typeof raw === 'string' ? raw : JSON.stringify(raw))
  const h = { 'content-type': 'application/json', ...headers }
  if (signature && !h['x-usdpay-signature']) h['x-usdpay-signature'] = prefix + crypto.createHmac('sha256', secret).update(buf).digest('hex')
  if (key) h['x-usdpay-idempotency-key'] = key
  const req = Readable.from([buf])
  req.method = 'POST'; req.headers = h; req.socket = { remoteAddress: '198.51.100.7' }
  return req
}
