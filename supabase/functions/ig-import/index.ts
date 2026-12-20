import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

// Importa la bandeja de Instagram al CRM (ig_leads).
const TOKEN = Deno.env.get("CRM_IMPORT_TOKEN") || crypto.randomUUID(); // secret en Supabase; sin él, falla cerrado
const sb = createClient(Deno.env.get("SUPABASE_URL") ?? "", Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "");
const DAY = 86400000;

const PROMPT = `Analiza esta conversación de Instagram entre Fabián (fisioterapeuta, cuenta fles.sportsrehab) y un posible cliente (futbolista lesionado). Cada línea indica fecha y quién escribe (FABIÁN o LEAD); si no lo indica, dedúcelo por el contenido.
Responde SOLO con JSON válido:
{"propuesta": bool,          // Fabián le propuso una videollamada / llamada de valoración
 "agendado": bool,           // se fijó día/hora, se envió enlace, o se le pidió / dio su teléfono para la llamada (pedir o dar el teléfono = agendado)
 "videollamada_hecha": bool, // hay indicios de que la llamada se llegó a hacer (p. ej. "gracias por la llamada", seguimiento posterior a la llamada)
 "telefono": "",             // número de teléfono del lead si aparece, tal cual
 "descartado": bool,         // SOLO si no es una conversación de venta (otro profesional, colaboración, spam, amigo) O si el jugador ya está recuperado / no tiene ninguna lesión
 "dijo_no": bool,            // lead real lesionado que rechazó o aplazó empezar con Fabián (precio, otro fisio, presencial...)
 "objecion": "",             // si dijo_no: la objeción con sus palabras (frase literal corta si existe)
 "objecion_tipo": "precio|otro_profesional|club_mutua|presencial|tiempo_aplaza|no_ve_necesidad|sin_motivo|otro",
 "puerta_abierta": "",       // si dijo_no: qué dejó abierto para retomarlo o ""
 "menor": bool,              // el jugador es menor de 18 o escribe un padre/madre por su hijo menor
 "nombre": "",               // nombre de pila del lead si aparece
 "tipo_lesion": "LCA|Pubalgia|Menisco|Isquios|Rendimiento|Otra",
 "lesion": "",               // lesión/problema con sus palabras, corto
 "resumen": "",              // 1 frase: situación y en qué quedó la conversación
 "fecha_propuesta": ""       // YYYY-MM-DD aproximada de la propuesta si se deduce de los separadores de fecha, si no ""
}`;

async function clasificar(texto: string, hoy: string): Promise<any> {
  const key = Deno.env.get("ANTHROPIC_API_KEY") || "";
  for (const model of ["claude-haiku-5-5", "claude-sonnet-5-5"]) {
    const r = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: { "content-type": "application/json", "x-api-key": key, "anthropic-version": "2023-06-01" },
      body: JSON.stringify({ model, max_tokens: 4000, system: PROMPT + "\nHoy es " + hoy + ".", messages: [{ role: "user", content: texto.slice(-7000) }] }),
    });
    const j = await r.json().catch(() => ({}));
    const t = (j?.content || []).find((b: any) => b?.type === "text")?.text;
    if (t) { try { return JSON.parse(t.slice(t.indexOf("{"), t.lastIndexOf("}") + 1)); } catch (_) { return { error: "json", raw: t.slice(0, 200) }; } }
    if (!(j?.error?.type === "not_found_error" || String(j?.error?.message || "").includes("model"))) return { error: JSON.stringify(j?.error || j).slice(0, 200) };
  }
  return { error: "sin modelo" };
}

async function aplicar(row: any, c: any) {
  const etapa = (c.agendado || c.videollamada_hecha) ? "videollamada" : c.propuesta ? "propuesta" : "respondio";
  const estado = c.descartado ? "descartado" : c.dijo_no ? "no_cerrado" : etapa === "videollamada" ? "agendado" : etapa === "propuesta" ? "propuesta" : "templado";
  const ultimo = new Date(Date.now() - (row.semanas || 0) * 7 * DAY).toISOString();
  const propuesta_en = c.fecha_propuesta && /^\d{4}-\d{2}-\d{2}$/.test(c.fecha_propuesta) ? new Date(c.fecha_propuesta + "T12:00:00Z").toISOString() : (etapa === "propuesta" ? ultimo : null);
  const reg: any = {
    ig_thread_key: row.thread_key, bandeja: row.bandeja, nombre: c.nombre || row.nombre, etapa, estado,
    respondio_bienvenida: true, videollamada_hecha: !!c.videollamada_hecha,
    telefono: c.telefono || null, tipo_lesion: c.tipo_lesion || null, lesion: c.lesion || null, resumen: c.resumen || null,
    conversacion_txt: (row.texto || "").slice(-4000), propuesta_en, ultimo_mensaje: ultimo, origen: "scan_ig_" + row.bandeja,
    seq_activa: false, seq_motivo_fin: c.menor ? "menor_revisar" : c.dijo_no ? "no_cerrado" : etapa === "propuesta" && !c.descartado ? "pendiente_revision" : null,
    ...(c.dijo_no && !c.descartado ? { objecion: c.objecion || null, objecion_tipo: c.objecion_tipo || null, objecion_puerta: c.puerta_abierta || null } : {}),
    ...(c.telefono ? { canal_seguimiento: "whatsapp" } : {}),
  };
  let id: string | null = null;
  if (row.username) {
    const { data: u } = await sb.from("ig_leads").select("id,ig_thread_key,estado").eq("username", row.username).maybeSingle();
    if (u) { id = u.id; if (["cliente", "descartado", "duplicado", "no_cerrado"].includes(u.estado)) { delete reg.estado; delete reg.etapa; delete reg.seq_motivo_fin; } }
  }
  if (!id) {
    const { data: t } = await sb.from("ig_leads").select("id,estado").eq("ig_thread_key", row.thread_key).maybeSingle();
    if (t) { id = t.id; if (["cliente", "descartado", "duplicado", "no_cerrado"].includes(t.estado)) { delete reg.estado; delete reg.etapa; delete reg.seq_motivo_fin; } }
  }
  if (id) {
    await sb.from("ig_leads").delete().eq("ig_thread_key", row.thread_key).neq("id", id);
    await sb.from("ig_leads").update({ ...reg, username: row.username || undefined }).eq("id", id);
  } else {
    await sb.from("ig_leads").insert({ ...reg, username: row.username || null, mensajes_count: 0 });
  }
}

async function procesar(n: number) {
  const { data: rows } = await sb.from("ig_import_raw").select("*").eq("procesado", false).limit(n);
  const hoy = new Date().toISOString().slice(0, 10);
  let ok = 0;
  await Promise.all((rows || []).map(async (row: any) => {
    const c = await clasificar(row.texto || "", hoy);
    await sb.from("ig_import_raw").update({ procesado: !c.error, resultado: c }).eq("id", row.id);
    if (c.error) return;
    try { await aplicar(row, c); ok++; } catch (e) { await sb.from("ig_import_raw").update({ resultado: { ...c, error_aplicar: String(e) } }).eq("id", row.id); }
  }));
  const { data: m } = await sb.rpc("ig_match_clientes");
  const { count } = await sb.from("ig_import_raw").select("id", { count: "exact", head: true }).eq("procesado", false);
  return { ok: true, procesados: (rows || []).length, aplicados: ok, clientes_emparejados: m, quedan: count };
}

const html = (t: string) => new Response("<!doctype html><meta charset=utf-8><body style='font-family:sans-serif;background:#0d1119;color:#eef1f5;padding:40px'><h2 style='color:#00b2ff'>Importado ✅</h2><p>" + t + " Puedes cerrar esta pestaña.</p>", { headers: { "Content-Type": "text/html; charset=utf-8" } });

Deno.serve(async (req) => {
  if (req.method !== "POST") return new Response("ok");
  const ct = req.headers.get("content-type") || "";
  if (ct.includes("application/json")) {
    const b = await req.json().catch(() => ({}));
    if (b.token !== TOKEN) return new Response("forbidden", { status: 403 });
    return new Response(JSON.stringify(await procesar(Math.min(+b.procesar || 10, 25))), { headers: { "Content-Type": "application/json" } });
  }
  const f = await req.formData();
  if (f.get("token") !== TOKEN) return new Response("forbidden", { status: 403 });
  let items: any[] = [];
  try { items = JSON.parse(String(f.get("data") || "[]")); } catch (_) { return new Response("json inválido", { status: 400 }); }
  const bandeja = String(f.get("bandeja") || "principal");
  const tipo = String(f.get("tipo") || "chats");
  if (tipo === "lista") {
    let n = 0;
    for (let k = 0; k < items.length; k += 400) {
      const { data, error } = await sb.rpc("ig_merge_lista", { p_bandeja: bandeja, p_items: items.slice(k, k + 400) });
      if (error) return new Response("error: " + error.message, { status: 500 });
      n += data || 0;
    }
    return html(n + " chats de la lista (" + bandeja + ").");
  }
  const filas = items.filter((i) => i.k).map((i) => ({
    bandeja, thread_key: String(i.k), username: i.user && /^[a-z0-9._]+$/i.test(String(i.user)) ? String(i.user).toLowerCase() : null,
    nombre: i.n || null, semanas: i.w || 0, texto: i.text || "", procesado: false, resultado: null,
  }));
  for (let k = 0; k < filas.length; k += 100) {
    const { error } = await sb.from("ig_import_raw").upsert(filas.slice(k, k + 100), { onConflict: "bandeja,thread_key" });
    if (error) return new Response("error: " + error.message, { status: 500 });
  }
  return html(filas.length + " conversaciones (" + bandeja + ").");
});
