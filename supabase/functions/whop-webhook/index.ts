import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

// Aviso de pago de Whop (payment.succeeded): ingreso en Finanzas, enlace al cliente, contrato cobrado y factura.
// La referencia del pago (pay_…) va en finanzas.stripe_invoice, que tiene índice único: el mismo pago nunca entra dos veces.
const WHSEC = Deno.env.get('WHOP_WEBHOOK_SECRET') ?? '';
const supabase = createClient(Deno.env.get('SUPABASE_URL') ?? '', Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '');

async function firmaOk(req: Request, body: string) {
  const id = req.headers.get('webhook-id') ?? '', ts = req.headers.get('webhook-timestamp') ?? '', firmas = req.headers.get('webhook-signature') ?? '';
  if (!WHSEC || !id || !firmas || !(Math.abs(Date.now() / 1000 - Number(ts)) <= 300)) return false;
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', enc.encode(WHSEC), { name: 'HMAC', hash: 'SHA-256' }, false, ['verify']);
  for (const f of firmas.split(' ')) {
    if (!f.startsWith('v1,')) continue;
    try {
      const sig = Uint8Array.from(atob(f.slice(3)), (c) => c.charCodeAt(0));
      if (await crypto.subtle.verify('HMAC', key, sig, enc.encode(`${id}.${ts}.${body}`))) return true;
    } catch (_) { /* firma mal formada */ }
  }
  return false;
}
// deno-lint-ignore no-explicit-any
async function ok(q: any) { const { data, error } = await q; if (error) throw error; return data; }
const unico = (l: any[]) => (l && l.length === 1 ? l[0] : null);
const masDias = (f: string, n: number) => new Date(Date.parse(f) + n * 86400000).toISOString().slice(0, 10);

Deno.serve(async (req) => {
  const body = await req.text();
  if (!(await firmaOk(req, body))) return new Response('Bad signature', { status: 400 });
  try {
    const ev = JSON.parse(body);
    if (ev.type !== 'payment.succeeded') return new Response('ignored', { status: 200 });
    const p = ev.data ?? {};
    const total = Number(p.total?.amount ?? p.total ?? 0);
    const moneda = String(p.total?.currency ?? p.currency ?? '').toLowerCase();
    if (!p.id || !(total > 0)) return new Response('ok (sin importe)', { status: 200 });
    if (moneda !== 'eur') { console.error('Pago Whop en otra moneda, apuntar a mano:', p.id, moneda); return new Response('ok (moneda)', { status: 200 }); }
    const fecha = new Date(p.paid_at ?? p.created_at ?? Date.now()).toLocaleDateString('sv-SE', { timeZone: 'Europe/Madrid' });
    const email = String(p.customer_email ?? p.user?.email ?? '').trim();
    const nombre = String(p.user?.name ?? '').trim();
    const emails = [...new Set([email, email.toLowerCase()])].filter(Boolean);

    let mov = await ok(supabase.from('finanzas').select('*').eq('stripe_invoice', p.id).maybeSingle());

    // Contrato de Whop firmado y sin cobrar con ese correo e importe; si no, cliente por correo y luego por nombre. Ante la duda, sin asignar.
    let contrato: any = null, cliente: any = null;
    if (emails.length) {
      contrato = unico(await ok(supabase.from('contratos').select('*').eq('metodo', 'whop').eq('estado', 'aceptado').eq('importe', total).in('email', emails)));
      if (contrato?.cliente_id) cliente = await ok(supabase.from('clientes').select('*').eq('id', contrato.cliente_id).maybeSingle());
      if (!cliente) cliente = unico(await ok(supabase.from('clientes').select('*').in('email', emails)));
    }
    if (!cliente && nombre) {
      const nm = nombre.replace(/[\\%_]/g, '\\$&');
      cliente = unico(await ok(supabase.from('clientes').select('*').ilike('nombre', nm))) ?? unico(await ok(supabase.from('clientes').select('*').ilike('pagador', nm)));
    }
    if (mov?.cliente_id && mov.cliente_id !== cliente?.id) cliente = await ok(supabase.from('clientes').select('*').eq('id', mov.cliente_id).maybeSingle());
    if (cliente && !contrato) contrato = unico(await ok(supabase.from('contratos').select('*').eq('metodo', 'whop').eq('estado', 'aceptado').eq('importe', total).eq('cliente_id', cliente.id)));

    // Si ya se marcó como cobrado a mano, ese apunte se queda con la referencia en vez de duplicarse
    if (!mov && cliente) {
      const manual = unico(await ok(supabase.from('finanzas').select('*').eq('tipo', 'ingreso').eq('fuente_pago', 'Whop').is('stripe_invoice', null)
        .eq('cliente_id', cliente.id).eq('importe', total).gte('fecha', masDias(fecha, -7)).lte('fecha', masDias(fecha, 7))));
      if (manual) mov = await ok(supabase.from('finanzas').update({ stripe_invoice: p.id }).eq('id', manual.id).select().single());
    }
    if (!mov) {
      const quien = cliente?.nombre || nombre || email || 'Pago Whop';
      const que = contrato?.duracion_meses ? 'Pago ' + contrato.duracion_meses + ' meses' : (p.line_items?.[0]?.product_title || 'Pago Whop').replace(/ - /g, ' · ');
      const { data, error } = await supabase.from('finanzas').insert({
        fecha, tipo: 'ingreso', concepto: que + ' - ' + quien, categoria: 'Contrato', fuente_pago: 'Whop',
        importe: total, cliente_id: cliente?.id ?? null, stripe_invoice: p.id,
      }).select().single();
      if (error?.code === '23505') return new Response('ok (dup)', { status: 200 });
      if (error) throw error;
      mov = data;
    }

    if (contrato) await ok(supabase.from('contratos').update({ estado: 'pagado', pagado_fecha: new Date().toISOString() }).eq('id', contrato.id).eq('estado', 'aceptado'));

    if (cliente && !(await ok(supabase.from('facturas').select('id').eq('origen_id', mov.id).limit(1))).length) {
      const cfg = await ok(supabase.from('config').select('iva_default').eq('id', 1).maybeSingle());
      const ivaPct = Number(cfg?.iva_default ?? 0), base = total / (1 + ivaPct / 100);
      const tipo = total > 400 ? 'nominativa' : 'simplificada';
      const fac = await ok(supabase.from('facturas').insert({
        numero: null, estado: 'borrador', fecha: mov.fecha, tipo, periodo: String(mov.fecha).slice(0, 7), concepto: 'Servicio de readaptacion',
        cliente_nombre: String(cliente.nombre_facturacion ?? '').trim() || cliente.nombre, cliente_nif: cliente.nif ?? null, cliente_dir: cliente.direccion ?? null,
        base: Number(base.toFixed(2)), iva_pct: ivaPct, iva_cuota: Number((total - base).toFixed(2)),
        irpf_pct: 0, irpf_cuota: 0, total: Number(total.toFixed(2)), origen_id: mov.id,
      }).select().single());
      // Con los datos completos se numera sola, igual que con Stripe; si faltan, queda en borrador
      if (tipo === 'simplificada' || (cliente.nif && cliente.direccion)) {
        try {
          const anio = Number(String(mov.fecha).slice(0, 4));
          const num = await ok(supabase.rpc('next_factura_numero', { p_serie: tipo, p_anio: anio }));
          if (num) await ok(supabase.from('facturas').update({ numero: (anio >= 2027 ? (tipo === 'nominativa' ? 'N-' : 'S-') : '') + num, estado: 'emitida' }).eq('id', fac.id));
        } catch (e) { console.error('numerar', e); }
      }
    }
    return new Response('ok', { status: 200 });
  } catch (e) {
    console.error('Error pago Whop', e);
    return new Response('error', { status: 500 }); // Whop lo reintenta
  }
});
