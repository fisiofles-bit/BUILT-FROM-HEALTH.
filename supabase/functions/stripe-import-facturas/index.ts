import { createClient } from 'jsr:@supabase/supabase-js@2';

const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': '*' };

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  try {
    const STRIPE = Deno.env.get('STRIPE_SECRET_KEY');
    const SB_URL = Deno.env.get('SUPABASE_URL');
    const SB_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
    if (!STRIPE) return new Response(JSON.stringify({ error: 'no stripe key' }), { status: 400, headers: { ...cors, 'Content-Type': 'application/json' } });
    const sb = createClient(SB_URL!, SB_KEY!);

    const { data: clientes } = await sb.from('clientes').select('id,nombre,stripe_customer_id').not('stripe_customer_id', 'is', null);
    let inserted = 0, skipped = 0, clients = 0;

    for (const c of (clientes || [])) {
      if (!c.stripe_customer_id) continue;
      clients++;
      let url = 'https://api.stripe.com/v1/invoices?limit=100&customer=' + encodeURIComponent(c.stripe_customer_id);
      let guard = 0;
      while (guard < 20) {
        guard++;
        const r = await fetch(url, { headers: { Authorization: 'Bearer ' + STRIPE } });
        const j = await r.json();
        if (j.error) break;
        for (const inv of (j.data || [])) {
          const fecha = new Date((inv.created || 0) * 1000).toISOString().slice(0, 10);
          const row = {
            stripe_invoice_id: inv.id,
            numero: inv.number || null,
            fecha,
            tipo: 'nominativa',
            concepto: 'Factura Stripe',
            cliente_nombre: c.nombre,
            base: (inv.subtotal ?? inv.total ?? 0) / 100,
            iva_pct: 0,
            iva_cuota: (inv.tax ?? 0) / 100,
            irpf_pct: 0,
            irpf_cuota: 0,
            total: (inv.total ?? 0) / 100,
            estado: 'emitida',
            pdf_url: inv.invoice_pdf || inv.hosted_invoice_url || null,
            origen_tipo: 'stripe',
          };
          const { error } = await sb.from('facturas').upsert(row, { onConflict: 'stripe_invoice_id', ignoreDuplicates: true });
          if (error) skipped++; else inserted++;
        }
        if (j.has_more && j.data && j.data.length) {
          url = 'https://api.stripe.com/v1/invoices?limit=100&customer=' + encodeURIComponent(c.stripe_customer_id) + '&starting_after=' + j.data[j.data.length - 1].id;
        } else break;
      }
    }
    return new Response(JSON.stringify({ ok: true, clients, inserted, skipped }), { headers: { ...cors, 'Content-Type': 'application/json' } });
  } catch (e) {
    return new Response(JSON.stringify({ error: String(e) }), { status: 500, headers: { ...cors, 'Content-Type': 'application/json' } });
  }
});
