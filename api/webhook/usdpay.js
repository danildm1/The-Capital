import crypto from 'crypto';
import { supabase } from '../_supabase.js';

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const secret = process.env.USDPAY_WEBHOOK_SECRET;
  const rawBody = typeof req.body === 'string' ? req.body : JSON.stringify(req.body || {});
  const signature = req.headers['x-usdpay-signature'] || req.headers['x-signature'] || '';

  let signatureValid = true;
  if (secret) {
    const expected = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
    const sigBuf = Buffer.from(String(signature));
    const expBuf = Buffer.from(expected);
    signatureValid = sigBuf.length === expBuf.length && crypto.timingSafeEqual(sigBuf, expBuf);
  }

  let payload = {};
  try {
    payload = typeof req.body === 'string' ? JSON.parse(req.body) : (req.body || {});
  } catch {
    return res.status(400).json({ error: 'Invalid JSON body' });
  }

  const orderId = payload.order_id || payload.external_id || payload.metadata?.order_id || null;
  const eventId = String(payload.event_id || payload.id || crypto.randomUUID());
  const status = String(payload.status || '').toLowerCase();

  await supabase.from('payment_events').insert({
    provider: 'usdpay',
    event_id: eventId,
    order_id: orderId,
    signature_valid: signatureValid,
    payload,
    received_at: new Date().toISOString()
  });

  if (!signatureValid) {
    return res.status(401).json({ error: 'Invalid signature' });
  }

  if (!orderId) {
    return res.status(400).json({ error: 'Missing order_id' });
  }

  if (!['paid', 'completed', 'success', 'confirmed'].includes(status)) {
    return res.status(200).json({ ok: true, ignored_status: status });
  }

  const { data: order, error: orderErr } = await supabase
    .from('orders')
    .select('*')
    .eq('id', orderId)
    .single();

  if (orderErr || !order) {
    return res.status(404).json({ error: 'Order not found' });
  }

  if (order.status !== 'paid') {
    await supabase
      .from('orders')
      .update({
        status: 'paid',
        paid_at: new Date().toISOString(),
        provider_invoice_id: payload.invoice_id || payload.payment_id || order.provider_invoice_id
      })
      .eq('id', order.id);

    const { data: items } = await supabase
      .from('order_items')
      .select('product_id')
      .eq('order_id', order.id);

    const productIdsToGrant = new Set();

    for (const item of items || []) {
      const { data: prod } = await supabase
        .from('products')
        .select('id, kind')
        .eq('id', item.product_id)
        .single();

      if (!prod) continue;

      if (prod.kind === 'bundle') {
        const { data: bundleRows } = await supabase
          .from('bundle_items')
          .select('product_id')
          .eq('bundle_id', prod.id);
        for (const b of bundleRows || []) {
          productIdsToGrant.add(b.product_id);
        }
      } else {
        productIdsToGrant.add(prod.id);
      }
    }

    const nowIso = new Date().toISOString();
    const entitlementRows = [...productIdsToGrant].map((productId) => ({
      email: order.email,
      product_id: productId,
      order_id: order.id,
      granted_at: nowIso
    }));

    if (entitlementRows.length > 0) {
      await supabase.from('entitlements').insert(entitlementRows);
    }
  }

  await supabase
    .from('payment_events')
    .update({ processed_at: new Date().toISOString() })
    .eq('provider', 'usdpay')
    .eq('event_id', eventId);

  return res.status(200).json({ ok: true });
}
