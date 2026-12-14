import crypto from 'crypto';
import { supabase } from './_supabase.js';

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  try {
    const { email, product_code, slug, network } = req.body || {};
    const cleanEmail = String(email || '').trim().toLowerCase();
    const targetSlug = String(product_code || slug || '').trim().toLowerCase();
    const targetNetwork = String(network || process.env.USDPAY_DEFAULT_NETWORK || 'TRC20').trim().toUpperCase();

    if (!cleanEmail || !cleanEmail.includes('@')) {
      return res.status(400).json({ error: 'Valid email is required' });
    }
    if (!targetSlug) {
      return res.status(400).json({ error: 'product_code (slug) is required' });
    }

    const secretKey = process.env.USDPAY_SECRET_KEY;
    if (!secretKey) {
      return res.status(500).json({ error: 'Missing USDPAY_SECRET_KEY' });
    }

    const { data: product, error: prodErr } = await supabase
      .from('products')
      .select('id, slug, kind, title, price_cents, currency, active')
      .eq('slug', targetSlug)
      .eq('active', true)
      .single();

    if (prodErr || !product) {
      return res.status(404).json({ error: 'Product not found or inactive' });
    }

    const idempotencyKey = crypto.randomUUID();

    const { data: order, error: orderErr } = await supabase
      .from('orders')
      .insert({
        email: cleanEmail,
        status: 'pending',
        total_cents: product.price_cents,
        currency: product.currency || 'USD',
        provider: 'usdpay',
        idempotency_key: idempotencyKey
      })
      .select()
      .single();

    if (orderErr) {
      return res.status(500).json({ error: orderErr.message });
    }

    const { error: itemErr } = await supabase
      .from('order_items')
      .insert({
        order_id: order.id,
        product_id: product.id,
        unit_price_cents: product.price_cents
      });

    if (itemErr) {
      return res.status(500).json({ error: itemErr.message });
    }

    const origin =
      process.env.SITE_URL ||
      (req.headers.origin ? String(req.headers.origin) : 'https://the-capital-zeta.vercel.app');
    const cleanOrigin = origin.replace(/\/+$/, '');

    const invoicePayload = {
      amount: (product.price_cents / 100).toFixed(2),
      currency: product.currency || 'USD',
      network: targetNetwork,
      orderId: order.id,
      callbackUrl: process.env.USDPAY_WEBHOOK_URL || `${cleanOrigin}/api/webhook/usdpay`,
      returnUrl: `${cleanOrigin}/?order_id=${order.id}&email=${encodeURIComponent(cleanEmail)}`
    };

    const usdpayRes = await fetch('https://usdpay.me/api/invoices', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${secretKey}`,
        'Content-Type': 'application/json',
        'Idempotency-Key': `${order.id}-create`
      },
      body: JSON.stringify(invoicePayload)
    });

    const usdpayData = await usdpayRes.json().catch(() => ({}));
    if (!usdpayRes.ok) {
      return res.status(502).json({
        error: 'Failed to create usdpay invoice',
        details: usdpayData
      });
    }

    const invoice = usdpayData.invoice || usdpayData;

    await supabase
      .from('orders')
      .update({
        provider_invoice_id: invoice.id || null,
        expires_at: invoice.expiresAt || null
      })
      .eq('id', order.id);

    return res.status(200).json({
      order_id: order.id,
      invoice_id: invoice.id || null,
      product: product.slug,
      amount_usd: (product.price_cents / 100).toFixed(2),
      quoted_amount: invoice.quotedPaymentAmount || invoice.exactAmount || null,
      payment_address: invoice.paymentAddress || null,
      network: invoice.network || targetNetwork,
      payment_url: invoice.checkoutUrl || null,
      expires_at: invoice.expiresAt || null
    });
  } catch (err) {
    return res.status(500).json({ error: err.message || 'Internal error' });
  }
}
