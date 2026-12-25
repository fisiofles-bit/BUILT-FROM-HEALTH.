import Stripe from 'https://esm.sh/stripe@14?target=deno';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
const stripe = new Stripe(Deno.env.get('STRIPE_SECRET_KEY') ?? '', { apiVersion: '2024-06-20' });

const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type', 'Content-Type': 'application/json' };

// Normaliza cualquier intervalo de cobro a importe mensual
function aMensual(amount: number, interval: string, intervalCount: number): number {
  const c = intervalCount || 1;
  switch (interval) {
    case 'month': return amount / c;
    case 'year':  return amount / (12 * c);
    case 'week':  return (amount * 52) / 12 / c;
    case 'day':   return (amount * 365) / 12 / c;
    default:      return 0;
  }
}
const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: cors });

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  try {
    const sb = createClient(Deno.env.get('SUPABASE_URL') ?? '', Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '');
    const { data } = await sb.auth.getUser((req.headers.get('authorization') ?? '').replace(/^Bearer /i, ''));
    if (!data?.user?.email) return json({ ok: false, error: 'Sin sesión' }, 401);
    const { data: u } = await sb.from('app_usuarios').select('rol').ilike('email', data.user.email.replace(/[\\%_]/g, '\\$&')).maybeSingle();
    if (u?.rol !== 'admin') return json({ ok: false, error: 'Solo admin' }, 403);
    let mrr = 0;
    let subs = 0;
    let currency = 'EUR';
    let starting_after: string | undefined = undefined;

    // Solo suscripciones ACTIVAS (cobrándose correctamente). No cuenta trialing/past_due/canceladas.
    while (true) {
      const page: any = await stripe.subscriptions.list({
        status: 'active',
        limit: 100,
        starting_after,
        expand: ['data.items.data.price'],
      });
      for (const sub of (page.data || [])) {
        subs++;
        for (const it of (sub.items?.data || [])) {
          const price: any = it.price;
          if (!price || !price.recurring || price.unit_amount == null) continue;
          const bruto = (price.unit_amount * (it.quantity || 1)) / 100;
          mrr += aMensual(bruto, price.recurring.interval, price.recurring.interval_count);
          currency = (price.currency || 'eur').toUpperCase();
        }
      }
      if (!page.has_more || !page.data?.length) break;
      starting_after = page.data[page.data.length - 1].id;
    }

    mrr = Math.round(mrr * 100) / 100;
    return new Response(JSON.stringify({ ok: true, mrr, subscripciones: subs, currency }), { headers: cors });
  } catch (e) {
    return new Response(JSON.stringify({ ok: false, error: String(e) }), { status: 500, headers: cors });
  }
});
