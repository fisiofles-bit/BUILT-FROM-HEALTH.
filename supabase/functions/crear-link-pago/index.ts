import Stripe from 'https://esm.sh/stripe@14?target=deno';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
const stripe = new Stripe(Deno.env.get('STRIPE_SECRET_KEY') ?? '', { apiVersion: '2024-06-20' });

const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type', 'Content-Type': 'application/json' };
const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: cors });

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  try {
    const sb = createClient(Deno.env.get('SUPABASE_URL') ?? '', Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '');
    const { data } = await sb.auth.getUser((req.headers.get('authorization') ?? '').replace(/^Bearer /i, ''));
    if (!data?.user?.email) return json({ ok: false, error: 'Sin sesión' }, 401);
    const { data: u } = await sb.from('app_usuarios').select('rol').ilike('email', data.user.email.replace(/[\\%_]/g, '\\$&')).maybeSingle();
    if (u?.rol !== 'admin' && u?.rol !== 'closer') return json({ ok: false, error: 'Sin permiso' }, 403);
    if (req.method !== 'POST') return json({ ok: false, error: 'Método no válido' }, 405);
    const b: any = await req.json().catch(() => ({}));
    const titulo = String(b.titulo ?? '').trim().slice(0, 80);
    const centimos = Math.round(Number(b.importe) * 100);
    const mensual = b.modo === 'mensual';
    if (!titulo) return json({ ok: false, error: 'Falta para quién es' });
    if (!(centimos >= 100 && centimos <= 500000)) return json({ ok: false, error: 'El importe debe estar entre 1 y 5.000 €' });
    const price = await stripe.prices.create({ currency: 'eur', unit_amount: centimos, product_data: { name: 'Built From Health · ' + titulo }, ...(mensual ? { recurring: { interval: 'month' as const } } : {}) });
    // Vale para un solo pago (o una sola suscripción): es de una persona concreta
    const link = await stripe.paymentLinks.create({ line_items: [{ price: price.id, quantity: 1 }], restrictions: { completed_sessions: { limit: 1 } } });
    const nota = (centimos / 100).toLocaleString('es-ES') + ' €' + (mensual ? ' al mes' : ' · una vez');
    const { data: recurso, error } = await sb.from('recursos').insert({ tipo: mensual ? 'pago_recurrente' : 'pago_unico', titulo, url: link.url, nota }).select().single();
    if (error) return json({ ok: true, recurso: { id: crypto.randomUUID(), tipo: mensual ? 'pago_recurrente' : 'pago_unico', titulo, url: link.url, nota } });
    return json({ ok: true, recurso });
  } catch (e) {
    return json({ ok: false, error: String((e as Error)?.message || e) }, 500);
  }
});
