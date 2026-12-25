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
    if (u?.rol !== 'admin') return json({ ok: false, error: 'Solo admin' }, 403);
    const bal: any = await stripe.balance.retrieve();
    const sum = (arr:any[]) => (arr||[]).reduce((a:number,x:any)=>a + (x.amount||0), 0) / 100;
    const available = sum(bal.available);
    const pending = sum(bal.pending);
    const currency = (bal.available?.[0]?.currency || 'eur').toUpperCase();
    return new Response(JSON.stringify({ ok: true, available, pending, total: available + pending, currency }), { headers: cors });
  } catch (e) {
    return new Response(JSON.stringify({ ok: false, error: String(e) }), { status: 500, headers: cors });
  }
});
