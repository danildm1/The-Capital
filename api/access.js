import { supabase } from './_supabase.js';

export default async function handler(req, res) {
  if (req.method !== 'GET' && req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  try {
    const source = req.method === 'GET' ? req.query : (req.body || {});
    const email = String(source.email || '').trim().toLowerCase();

    if (!email || !email.includes('@')) {
      return res.status(400).json({ error: 'Valid email is required' });
    }

    const { data: entitlements, error: entErr } = await supabase
      .from('entitlements')
      .select('product_id, granted_at, revoked_at')
      .eq('email', email)
      .is('revoked_at', null);

    if (entErr) {
      return res.status(500).json({ error: entErr.message });
    }

    const activeProductIds = [...new Set((entitlements || []).map((e) => e.product_id))];
    if (activeProductIds.length === 0) {
      return res.status(200).json({ has_access: false, products: [], materials: [] });
    }

    const { data: products } = await supabase
      .from('products')
      .select('id, slug, title, kind')
      .in('id', activeProductIds);

    const { data: materials } = await supabase
      .from('materials')
      .select('id, product_id, title, storage_path, version')
      .in('product_id', activeProductIds);

    return res.status(200).json({
      has_access: true,
      products: products || [],
      materials: materials || []
    });
  } catch (err) {
    return res.status(500).json({ error: err.message || 'Access check error' });
  }
}
