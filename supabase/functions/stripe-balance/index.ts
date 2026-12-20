import Stripe from 'https://esm.sh/stripe@14?target=deno';
const stripe = new Stripe(Deno.env.get('STRIPE_SECRET_KEY') ?? '', { apiVersion: '2024-06-20' });

const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type', 'Content-Type': 'application/json' };

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  try {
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
