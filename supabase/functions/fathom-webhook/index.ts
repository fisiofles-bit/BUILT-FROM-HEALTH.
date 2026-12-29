import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

// Aviso de Fathom («New meeting content ready»): deja la transcripción en su llamada de venta del panel.
// Cada persona conecta su Fathom con su propio secreto: la firma dice de quién es la grabación.
// Si no hay una llamada de venta de esa persona a esa hora, no se guarda nada (puede ser una reunión privada).
const CUENTAS: [string, string][] = [['FATHOM_WEBHOOK_SECRET', 'Admin'], ['FATHOM_WEBHOOK_SECRET_CLOSER', 'Closer']];
const MARGEN = 20; // minutos entre la hora de la cita y la de la grabación

export async function firmaOk(secreto: string, h: Headers, body: string) {
  const id = h.get('webhook-id') ?? '', ts = h.get('webhook-timestamp') ?? '', firmas = h.get('webhook-signature') ?? '';
  if (!secreto.startsWith('whsec_') || !id || !firmas || !(Math.abs(Date.now() / 1000 - Number(ts)) <= 300)) return false;
  const bytes = (b: string) => Uint8Array.from(atob(b), (c) => c.charCodeAt(0)), enc = new TextEncoder();
  try {
    const key = await crypto.subtle.importKey('raw', bytes(secreto.slice(6).trim()), { name: 'HMAC', hash: 'SHA-256' }, false, ['verify']);
    for (const f of firmas.split(' ')) {
      if (!f.startsWith('v1,')) continue;
      try { if (await crypto.subtle.verify('HMAC', key, bytes(f.slice(3)), enc.encode(`${id}.${ts}.${body}`))) return true; } catch (_) { /* firma mal formada */ }
    }
  } catch (_) { /* secreto mal copiado */ }
  return false;
}

export function enMadrid(iso: string) {
  const [fecha, hora] = new Date(iso).toLocaleString('sv-SE', { timeZone: 'Europe/Madrid' }).split(' ');
  return { fecha, min: Number(hora.slice(0, 2)) * 60 + Number(hora.slice(3, 5)) };
}

// La cita más cercana a la hora (prevista o real). Se mira entre todas y solo vale si es de venta:
// así una reunión de equipo no acaba en la llamada de al lado. Si dos empatan, ninguna.
// deno-lint-ignore no-explicit-any
export function elegir(citas: any[], horas: number[]) {
  const l = citas.filter((c) => c.estado !== 'cancelada' && /^\d\d:\d\d/.test(c.hora ?? '')).map((c) => {
    const m = Number(c.hora.slice(0, 2)) * 60 + Number(c.hora.slice(3, 5));
    return { c, d: Math.min(...horas.map((h) => Math.abs(h - m))) };
  }).filter((x) => x.d <= MARGEN).sort((a, b) => a.d - b.d);
  if (!l.length || (l[1] && l[1].d === l[0].d)) return null;
  return ['equipo', 'control'].includes(l[0].c.tipo_llamada) ? null : l[0].c;
}

// deno-lint-ignore no-explicit-any
export function texto(items: any[]) {
  const out: string[] = []; let antes = '';
  for (const t of items ?? []) {
    const quien = String(t?.speaker?.display_name ?? '').trim() || 'Sin nombre', dice = String(t?.text ?? '').trim();
    if (!dice) continue;
    if (quien === antes) out[out.length - 1] += ' ' + dice;
    else out.push(`[${String(t.timestamp ?? '').replace(/^00:/, '')}] ${quien}: ${dice}`);
    antes = quien;
  }
  return out.join('\n');
}

// deno-lint-ignore no-explicit-any
export async function procesar(supabase: any, rol: string, m: any) {
  // deno-lint-ignore no-explicit-any
  const ok = async (q: any) => { const { data, error } = await q; if (error) throw error; return data; };
  const tx = texto(m.transcript), inicio = m.recording_start_time ?? m.scheduled_start_time;
  if (!Number.isInteger(m.recording_id) || !inicio || tx.length < 40) return 'sin transcripción';
  const real = enMadrid(inicio), horas = [real.min];
  if (m.scheduled_start_time) { const p = enMadrid(m.scheduled_start_time); if (p.fecha === real.fecha) horas.push(p.min); }
  const gente = (await ok(supabase.from('equipo').select('id').eq('rol', rol))).map((e: { id: string }) => e.id);
  if (!gente.length) return 'sin persona';
  const cita = elegir(await ok(supabase.from('videollamadas').select('id,hora,estado,tipo_llamada').eq('fecha', real.fecha).in('realizada_por', gente)), horas);
  if (!cita) return 'sin llamada a esa hora';
  await ok(supabase.from('grabaciones').upsert({ recording_id: m.recording_id, videollamada_id: cita.id, url: m.url ?? null, inicio, transcript: tx }));
  // Si han hablado dos, la llamada se hizo. Los «No show» puestos a mano no se tocan.
  // deno-lint-ignore no-explicit-any
  if (cita.estado === 'pendiente' && new Set((m.transcript ?? []).map((t: any) => t?.speaker?.display_name)).size > 1) {
    await ok(supabase.from('videollamadas').update({ estado: 'realizada', resultado: 'pendiente' }).eq('id', cita.id).eq('estado', 'pendiente'));
  }
  return 'guardada';
}

if (import.meta.main) {
  const supabase = createClient(Deno.env.get('SUPABASE_URL') ?? '', Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '');
  Deno.serve(async (req) => {
    if (req.method !== 'POST') return new Response('Use POST', { status: 405 });
    const body = await req.text();
    let rol = '';
    for (const [env, r] of CUENTAS) if (await firmaOk(Deno.env.get(env) ?? '', req.headers, body)) { rol = r; break; }
    if (!rol) return new Response('Bad signature', { status: 401 });
    try {
      const r = await procesar(supabase, rol, JSON.parse(body));
      console.log('fathom', rol, r); // sin nombres ni contenido
      return new Response('ok', { status: 200 });
    } catch (e) { console.error('fathom', (e as Error)?.message ?? e); return new Response('error', { status: 500 }); }
  });
}
