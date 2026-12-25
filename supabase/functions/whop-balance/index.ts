import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

// Saldo de Whop en euros (disponible + pendiente). Solo admin.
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
    const key = Deno.env.get('WHOP_API_KEY');
    if (!key) return json({ ok: false, sinClave: true });
    const r = await fetch('https://api.whop.com/api/v1/accounts/me', { headers: { Authorization: 'Bearer ' + key, 'Api-Version-Date': '2026-12-23' } });
    if (!r.ok) throw new Error('Whop respondió ' + r.status);
    const cuenta = await r.json();
    if (cuenta.total_usd == null) throw new Error('La clave de Whop no tiene permiso para ver el saldo');
    const saldos = (cuenta.balances ?? []).filter((b: any) => Number(b.balance));
    const e = saldos.find((b: any) => String(b.symbol).toUpperCase() === 'EUR');
    const otros = saldos.filter((b: any) => b !== e).map((b: any) => b.balance + ' ' + b.symbol);
    return json({ ok: true, total: Number(e?.balance ?? 0), pending: Number(e?.breakdown?.pending ?? 0), otros });
  } catch (e) {
    console.error('whop-balance', e);
    return json({ ok: false, error: String((e as Error).message ?? e) }, 500);
  }
});
