import Stripe from 'https://esm.sh/stripe@14?target=deno';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const stripe = new Stripe(Deno.env.get('STRIPE_SECRET_KEY') ?? '', { apiVersion: '2024-06-20' });
const supabase = createClient(Deno.env.get('SUPABASE_URL') ?? '', Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '');
const TOKEN = Deno.env.get("STRIPE_MIGRATE_TOKEN") || crypto.randomUUID(); // secret en Supabase; sin él, falla cerrado

Deno.serve(async (req) => {
  const url = new URL(req.url);
  if (url.searchParams.get('key') !== TOKEN) return new Response('Forbidden', { status: 403 });

  // Rango: por defecto el mes actual. Se puede pasar ?month=YYYY-MM
  const monthParam = url.searchParams.get('month');
  const now = new Date();
  let y = now.getUTCFullYear(), m = now.getUTCMonth();
  if (monthParam && /^\d{4}-\d{2}$/.test(monthParam)) { y = parseInt(monthParam.slice(0,4)); m = parseInt(monthParam.slice(5,7)) - 1; }
  const gte = Math.floor(Date.UTC(y, m, 1, 0, 0, 0) / 1000);
  const lte = Math.floor(Date.UTC(y, m + 1, 1, 0, 0, 0) / 1000) - 1;

  const resumen = { periodo: y + '-' + String(m+1).padStart(2,'0'), encontrados: 0, insertados: 0, duplicados: 0, errores: 0, detalle: [] as string[] };

  try {
    let starting_after: string | undefined = undefined;
    let hasMore = true;
    const { data: cfg } = await supabase.from('config').select('*').eq('id', 1).single();
    const ivaPct = Number(cfg?.iva_default ?? 0);
    const tipoDefault = cfg?.tipo_default || 'auto';

    while (hasMore) {
      const page = await stripe.invoices.list({ status: 'paid', created: { gte, lte }, limit: 100, ...(starting_after ? { starting_after } : {}) });
      for (const inv of page.data) {
        resumen.encontrados++;
        const total = (inv.amount_paid ?? 0) / 100;
        if (total <= 0) { continue; }
        const paidAt = inv.status_transitions?.paid_at ?? inv.created;
        const fecha = new Date(paidAt * 1000).toISOString().slice(0,10);
        const periodo = fecha.slice(0,7);
        const customerId = inv.customer as string;

        const { data: dup } = await supabase.from('finanzas').select('id').eq('stripe_invoice', inv.id).maybeSingle();
        if (dup) { resumen.duplicados++; continue; }

        let custEmail = inv.customer_email ?? null;
        let custName: string | null = null;
        if (customerId) {
          try { const c: any = await stripe.customers.retrieve(customerId); if (!c.deleted) { custEmail = c.email ?? custEmail; custName = c.name ?? null; } } catch (_) {}
        }
        let cliente: any = null;
        if (customerId) { const { data } = await supabase.from('clientes').select('*').eq('stripe_customer_id', customerId).maybeSingle(); cliente = data; }
        if (!cliente && custEmail) { const { data } = await supabase.from('clientes').select('*').eq('email', custEmail).maybeSingle(); cliente = data; }
        const nombreMostrar = cliente?.nombre ?? custName ?? custEmail ?? 'Cliente Stripe';

        const { data: mov, error: movErr } = await supabase.from('finanzas').insert({
          fecha, tipo: 'ingreso', concepto: 'Cuota mensual - ' + nombreMostrar,
          categoria: 'Suscripcion', fuente_pago: 'Stripe', importe: total, cliente_id: cliente?.id ?? null, stripe_invoice: inv.id
        }).select().single();
        if (movErr) { resumen.errores++; resumen.detalle.push('Error ingreso ' + inv.id); continue; }

        let tipo = tipoDefault; if (tipo === 'auto') tipo = cliente?.nif ? 'nominativa' : 'simplificada';
        const base = ivaPct > 0 ? total / (1 + ivaPct/100) : total;
        const ivaCuota = total - base;
        await supabase.from('facturas').insert({
          numero: null, estado: 'borrador', fecha, tipo, periodo, concepto: 'Servicio de readaptacion',
          cliente_nombre: nombreMostrar, cliente_nif: cliente?.nif ?? null, cliente_dir: cliente?.direccion ?? null,
          base: Number(base.toFixed(2)), iva_pct: ivaPct, iva_cuota: Number(ivaCuota.toFixed(2)),
          irpf_pct: 0, irpf_cuota: 0, total: Number(total.toFixed(2)), origen_id: mov?.id ?? null
        });
        resumen.insertados++;
      }
      hasMore = page.has_more;
      if (hasMore) starting_after = page.data[page.data.length - 1].id;
    }
  } catch (e) {
    return new Response(JSON.stringify({ ok: false, error: String(e), resumen }, null, 2), { status: 500, headers: { 'Content-Type': 'application/json' } });
  }

  return new Response(JSON.stringify({ ok: true, resumen }, null, 2), { status: 200, headers: { 'Content-Type': 'application/json' } });
});
