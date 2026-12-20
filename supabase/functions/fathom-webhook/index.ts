import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
const supabase = createClient(Deno.env.get('SUPABASE_URL') ?? '', Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '');
const TOKEN = Deno.env.get("FATHOM_WEBHOOK_TOKEN") || crypto.randomUUID(); // secret en Supabase; sin él, falla cerrado

// Recibe un webhook de Fathom (directo o via Zapier/Make) y crea una videollamada.
Deno.serve(async (req) => {
  const url = new URL(req.url);
  if (url.searchParams.get('key') !== TOKEN) return new Response('Forbidden', { status: 403 });
  if (req.method !== 'POST') return new Response('Use POST', { status: 405 });

  let body:any = {};
  try { body = await req.json(); } catch(_) { return new Response('Bad JSON', { status: 400 }); }

  // Campos flexibles: acepta varios nombres habituales de Fathom/Zapier
  const nombre = body.atleta || body.title || body.meeting_title || body.name || body.invitee || body.invitee_name || 'Videollamada Fathom';
  const fechaRaw = body.fecha || body.date || body.started_at || body.start_time || body.created_at || new Date().toISOString();
  const fecha = String(fechaRaw).slice(0,10);
  let hora = body.hora || '';
  const t = String(fechaRaw);
  if(!hora && t.length>=16 && t.indexOf('T')>0){ hora = t.slice(11,16); }
  const plataforma = body.plataforma || body.platform || 'Fathom';
  const notas = body.notas || body.summary || body.share_url || body.recording_url || body.url || '';

  // Evitar duplicados por URL/resumen si viene id
  const extId = body.id || body.recording_id || body.share_url || null;
  if (extId) {
    const { data: dup } = await supabase.from('videollamadas').select('id').eq('notas', notas).limit(1);
    if (dup && dup.length) return new Response('ok (dup)', { status: 200 });
  }

  const { error } = await supabase.from('videollamadas').insert({
    atleta: nombre,
    fecha,
    hora,
    plataforma,
    estado: 'realizada',
    resultado: 'pendiente',
    tipo_lead: body.tipo_lead || null,
    importe: 0,
    notas
  });
  if (error) { console.error(error); return new Response('error', { status: 500 }); }
  return new Response('ok', { status: 200 });
});
