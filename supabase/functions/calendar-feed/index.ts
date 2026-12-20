import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
const supabase = createClient(Deno.env.get('SUPABASE_URL') ?? '', Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '');
const TOKEN = Deno.env.get("CALENDAR_FEED_TOKEN") || crypto.randomUUID(); // secret en Supabase; sin él, falla cerrado

function pad(n:number){ return String(n).padStart(2,'0'); }
function dtStamp(){ const d=new Date(); return d.getUTCFullYear()+pad(d.getUTCMonth()+1)+pad(d.getUTCDate())+'T'+pad(d.getUTCHours())+pad(d.getUTCMinutes())+pad(d.getUTCSeconds())+'Z'; }
function dateOnly(s:string){ return (s||'').replaceAll('-',''); }
function esc(s:string){ return String(s||'').replace(/([,;\\])/g,'\\$1').replace(/\n/g,'\\n'); }
function addDays(iso:string, n:number){ const d=new Date(iso+'T00:00:00Z'); d.setUTCDate(d.getUTCDate()+n); return d.toISOString().slice(0,10); }
function addMonths(iso:string, n:number){ const d=new Date(iso+'T00:00:00Z'); d.setUTCMonth(d.getUTCMonth()+n); return d.toISOString().slice(0,10); }

Deno.serve(async (req) => {
  const url = new URL(req.url);
  if (url.searchParams.get('key') !== TOKEN) return new Response('Forbidden', { status: 403 });

  const lines:string[] = ['BEGIN:VCALENDAR','VERSION:2.0','PRODID:-//Built From Health//Panel//ES','CALSCALE:GREGORIAN','METHOD:PUBLISH','X-WR-CALNAME:Built From Health','X-WR-TIMEZONE:Europe/Madrid'];
  const stamp = dtStamp();

  const { data: eventos } = await supabase.from('eventos').select('*');
  (eventos||[]).forEach((e:any) => {
    if(!e.fecha) return;
    lines.push('BEGIN:VEVENT');
    lines.push('UID:ev-'+e.id+'@bfh');
    lines.push('DTSTAMP:'+stamp);
    if(e.hora){
      const hhmm=String(e.hora).replace(':','');
      const dur=e.duracion||60;
      lines.push('DTSTART:'+dateOnly(e.fecha)+'T'+hhmm+'00');
      const start=new Date(e.fecha+'T'+e.hora+':00Z'); start.setUTCMinutes(start.getUTCMinutes()+dur);
      lines.push('DTEND:'+dateOnly(start.toISOString().slice(0,10))+'T'+pad(start.getUTCHours())+pad(start.getUTCMinutes())+'00');
    } else {
      lines.push('DTSTART;VALUE=DATE:'+dateOnly(e.fecha));
      lines.push('DTEND;VALUE=DATE:'+dateOnly(addDays(e.fecha_fin||e.fecha,1)));
    }
    lines.push('SUMMARY:'+esc(e.titulo||'Evento'));
    if(e.notas) lines.push('DESCRIPTION:'+esc(e.notas));
    lines.push('END:VEVENT');
  });

  const { data: clientes } = await supabase.from('clientes').select('id,nombre,fecha_vencimiento,estado');
  (clientes||[]).forEach((c:any) => {
    if(!c.fecha_vencimiento || c.estado!=='activo') return;
    const v=c.fecha_vencimiento;
    const marks:[string,string][] = [[addMonths(v,-1),'Renovación '+c.nombre+' (1 mes)'],[addDays(v,-7),'Renovación '+c.nombre+' (7 días)'],[v,'Vence '+c.nombre]];
    marks.forEach((mk,idx) => {
      lines.push('BEGIN:VEVENT');
      lines.push('UID:venc-'+c.id+'-'+idx+'@bfh');
      lines.push('DTSTAMP:'+stamp);
      lines.push('DTSTART;VALUE=DATE:'+dateOnly(mk[0]));
      lines.push('DTEND;VALUE=DATE:'+dateOnly(addDays(mk[0],1)));
      lines.push('SUMMARY:'+esc(mk[1]));
      lines.push('END:VEVENT');
    });
  });

  lines.push('END:VCALENDAR');
  return new Response(lines.join('\r\n'), { status: 200, headers: { 'Content-Type': 'text/calendar; charset=utf-8' } });
});
