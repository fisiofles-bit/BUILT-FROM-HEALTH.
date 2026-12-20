import Stripe from 'https://esm.sh/stripe@14?target=deno';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const stripe = new Stripe(Deno.env.get('STRIPE_SECRET_KEY') ?? '', { apiVersion: '2024-06-20' });
const supabase = createClient(Deno.env.get('SUPABASE_URL') ?? '', Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '');
const TOKEN = Deno.env.get("STRIPE_SYNC_TOKEN") || crypto.randomUUID(); // secret en Supabase; sin él, falla cerrado

function hoy(){ return new Date().toISOString().slice(0,10); }

Deno.serve(async (req) => {
  const url = new URL(req.url);
  if (url.searchParams.get('key') !== TOKEN) return new Response('Forbidden', { status: 403 });

  const resumen = { suscripciones: 0, clientesEncontrados: 0, altasCreadas: 0, yaExistian: 0, enlazados: 0, errores: 0, detalle: [] as string[] };

  // 1) Recolectar customers desde suscripciones (activas, en prueba, impago) + cobros de este mes
  const custMap = new Map<string, { tarifa: number, dia: number|null, subId: string|null }>();
  try {
    let starting_after: string | undefined = undefined; let hasMore = true;
    while (hasMore) {
      const page = await stripe.subscriptions.list({ status: 'all', limit: 100, ...(starting_after ? { starting_after } : {}) });
      for (const s of page.data) {
        if (['canceled','incomplete_expired'].includes(s.status)) continue;
        resumen.suscripciones++;
        const cid = s.customer as string;
        let tarifa = 0;
        try { const it:any = s.items?.data?.[0]; tarifa = (it?.price?.unit_amount ?? 0)/100; } catch(_) {}
        let dia: number|null = null;
        try { dia = new Date((s.current_period_end ?? 0)*1000).getUTCDate() || null; } catch(_) {}
        custMap.set(cid, { tarifa, dia, subId: s.id });
      }
      hasMore = page.has_more; if (hasMore) starting_after = page.data[page.data.length-1].id;
    }
  } catch(e) { resumen.detalle.push('Error listando suscripciones: '+String(e)); }

  // Añadir customers de cobros pagados de este mes (por si alguno no es suscripción)
  try {
    const now = new Date(); const gte = Math.floor(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)/1000);
    let starting_after: string | undefined = undefined; let hasMore = true;
    while (hasMore) {
      const page = await stripe.invoices.list({ status: 'paid', created: { gte }, limit: 100, ...(starting_after ? { starting_after } : {}) });
      for (const inv of page.data) { const cid = inv.customer as string; if (cid && !custMap.has(cid)) custMap.set(cid, { tarifa: (inv.amount_paid ?? 0)/100, dia: new Date((inv.created)*1000).getUTCDate(), subId: null }); }
      hasMore = page.has_more; if (hasMore) starting_after = page.data[page.data.length-1].id;
    }
  } catch(e) { resumen.detalle.push('Error listando facturas: '+String(e)); }

  // 2) Para cada customer, crear alta si no existe
  for (const [cid, info] of custMap) {
    resumen.clientesEncontrados++;
    try {
      let email: string|null = null, nombre: string|null = null;
      try { const c:any = await stripe.customers.retrieve(cid); if(!c.deleted){ email = c.email ?? null; nombre = c.name ?? null; } } catch(_) {}

      // ¿ya existe por stripe_customer_id?
      let { data: existe } = await supabase.from('clientes').select('id,stripe_customer_id,email').eq('stripe_customer_id', cid).maybeSingle();
      if (existe) { resumen.yaExistian++; continue; }
      // ¿existe por email? -> enlazar
      if (email) {
        const { data: porEmail } = await supabase.from('clientes').select('id').eq('email', email).maybeSingle();
        if (porEmail) { await supabase.from('clientes').update({ stripe_customer_id: cid, stripe_subscription_id: info.subId }).eq('id', porEmail.id); resumen.enlazados++; continue; }
      }
      // crear alta
      const { error } = await supabase.from('clientes').insert({
        nombre: nombre || email || 'Cliente Stripe', email, estado: 'activo', tarifa: info.tarifa || 0,
        dia_cobro: info.dia, fecha_alta: hoy(), stripe_customer_id: cid, stripe_subscription_id: info.subId, ultimo_contacto: hoy()
      });
      if (error) { resumen.errores++; resumen.detalle.push('Error alta '+cid+': '+error.message); }
      else resumen.altasCreadas++;
    } catch(e) { resumen.errores++; resumen.detalle.push('Error '+cid+': '+String(e)); }
  }

  return new Response(JSON.stringify({ ok: true, resumen }, null, 2), { status: 200, headers: { 'Content-Type': 'application/json' } });
});
