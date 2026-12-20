import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

// Secuencia de follow-up para leads de Instagram a los que se les propuso videollamada y no agendaron.
// Paso 1: preguntar cómo va (personalizado con su problema)      -> 24 h después de la propuesta
// Paso 2: caso de éxito adaptado a su lesión                      -> 48 h después de enviar el paso 1
// Paso 3: vídeo de YouTube / lead magnet adaptado a su lesión     -> 48 h después de enviar el paso 2
// Paso 4: invitación a la comunidad gratuita                      -> 48 h después de enviar el paso 3
// Si el lead responde, agenda o se descarta, la secuencia se corta (triggers en la BD).

const sb = createClient(Deno.env.get("SUPABASE_URL") ?? "", Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "");
const IGID = "17841404916626170";
const GRAPH = "https://graph.facebook.com/v21.0";
const H = 3600 * 1000;
const RETRASO: Record<number, number> = { 1: 24 * H, 2: 48 * H, 3: 48 * H, 4: 48 * H };
const TIPO_RECURSO: Record<number, string> = { 2: "caso_exito", 3: "contenido", 4: "comunidad" };
const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "*", "Access-Control-Allow-Methods": "POST, OPTIONS" };
const json = (o: unknown, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { ...CORS, "Content-Type": "application/json" } });

const INSTR_PASO: Record<number, string> = {
  1: "PASO 1 — Reenganche. FORMATO OBLIGATORIO: empieza exactamente con \"Buenas {nombre de pila},\" y termina exactamente con \"¿en qué punto estás?\". En medio, UNA sola frase corta que nombre su problema concreto tal como lo contó (lesión o molestia). Máximo ~160 caracteres en total. Sin emojis, sin mencionar la llamada, sin vender. Ejemplo: \"Buenas Fabián, me acordé de lo del pubis que no te dejaba jugar, ¿en qué punto estás?\"",
  2: "PASO 2 — Caso de éxito. MENSAJE CORTO, formato EXACTO: \"Buenas de nuevo {nombre de pila}, ¿qué tal? Pensando en tu caso me acordé de {cliente del caso}, que también {lesión en pocas palabras} y {resultado en pocas palabras}. Te dejo aquí su caso por si quieres echarle un vistazo:\" + salto de línea + enlace. La frase del caso, máximo ~15 palabras. Nada más: sin frases extra, sin emojis, nunca \"¿te ves reflejado?\". Ejemplo: \"Buenas de nuevo Diego, ¿qué tal? Pensando en tu caso me acordé de Javi, que llevaba más de un año con pubalgia y volvió a competir en 3 meses. Te dejo aquí su caso por si quieres echarle un vistazo:\\nhttps://...\"",
  3: "PASO 3 — Contenido de valor. Pásale el vídeo / recurso indicado diciendo en una frase por qué le va a servir en SU caso. Incluye el enlace. Sin vender.",
  4: "PASO 4 — Comunidad gratuita. Invítale a la comunidad gratuita donde compartimos contenido y resolvemos dudas para que pueda seguir aprendiendo sobre su lesión. Incluye el enlace. Cero presión, puerta abierta.",
};

const SISTEMA = `Eres Fabián, fisioterapeuta y readaptador de futbolistas lesionados (Built From Health, @fles.sportsrehab). Escribes mensajes de seguimiento (Instagram o WhatsApp) a jugadores con los que ya hablaste y a los que propusiste una videollamada de valoración gratuita. Algunos no llegaron a agendarla; otros la agendaron (y quizá no se presentaron, la pospusieron o la hicieron pero no empezaron contigo). Lee bien la conversación para saber en qué punto quedó cada uno y no des por hecho nada que no aparezca. Nunca reproches que no se presentara.
Reglas de estilo:
- Español natural de chat, cercano y directo, como en la conversación previa (tutea; puedes usar "crack" si encaja). Mensajes cortos: 1-3 frases, máximo ~280 caracteres sin contar enlaces.
- Personaliza con datos reales de la conversación (nombre de pila, lesión, qué le preocupaba). Nunca inventes datos del lead ni del caso de éxito: usa solo lo que aparece en la conversación y en el recurso.
- Como mucho 1 emoji. Nada de "Espero que estés bien" ni frases de plantilla. Sin firmas.
- Si un dato no está claro, sé genérico en lugar de inventar.
Devuelve SOLO el texto del mensaje, sin comillas ni explicaciones.`;

async function pensar(user: string): Promise<string> {
  const { data: cfg } = await sb.from("ia_config").select("proveedor,modelo").eq("id", 1).maybeSingle();
  const proveedor = (cfg && cfg.proveedor) || "anthropic";
  if (proveedor === "anthropic" && Deno.env.get("ANTHROPIC_API_KEY")) {
    for (const model of Array.from(new Set([cfg?.modelo, "claude-sonnet-5-5", "claude-haiku-5-5"].filter(Boolean)))) {
      const r = await fetch("https://api.anthropic.com/v1/messages", {
        method: "POST",
        headers: { "content-type": "application/json", "x-api-key": Deno.env.get("ANTHROPIC_API_KEY")!, "anthropic-version": "2023-06-01" },
        body: JSON.stringify({ model, max_tokens: 4000, system: SISTEMA, messages: [{ role: "user", content: user }] }),
      });
      const j = await r.json().catch(() => ({}));
      const t = (j?.content || []).find((b: any) => b?.type === "text")?.text;
      if (t) return t.trim();
      if (!(j?.error?.type === "not_found_error" || String(j?.error?.message || "").includes("model"))) throw new Error(JSON.stringify(j?.error || j).slice(0, 300));
    }
    throw new Error("Ningún modelo de Anthropic disponible");
  }
  const r = await fetch("https://api.openai.com/v1/chat/completions", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: "Bearer " + (Deno.env.get("OPENAI_API_KEY") || "") },
    body: JSON.stringify({ model: cfg?.modelo || "gpt-4o-mini", temperature: 0.7, max_tokens: 300, messages: [{ role: "system", content: SISTEMA }, { role: "user", content: user }] }),
  });
  const j = await r.json();
  const t = j?.choices?.[0]?.message?.content;
  if (!t) throw new Error(JSON.stringify(j?.error || j).slice(0, 300));
  return t.trim();
}

async function elegirRecurso(paso: number, lesion: string, leadId: string) {
  const tipo = TIPO_RECURSO[paso];
  if (!tipo) return null;
  const { data } = await sb.from("ig_recursos").select("*").eq("tipo", tipo).eq("activo", true);
  const lista = data || [];
  const propios = lista.filter((r: any) => (r.lesion || "").toLowerCase() === (lesion || "").toLowerCase());
  const generales = lista.filter((r: any) => (r.lesion || "General") === "General");
  const pool = propios.length ? propios : generales;
  if (!pool.length) return null;
  // Rotar: el menos usado primero
  const { data: usos } = await sb.from("ig_followups").select("recurso_id").not("recurso_id", "is", null);
  const cuenta = new Map<string, number>();
  (usos || []).forEach((u: any) => cuenta.set(u.recurso_id, (cuenta.get(u.recurso_id) || 0) + 1));
  pool.sort((a: any, b: any) => (cuenta.get(a.id) || 0) - (cuenta.get(b.id) || 0));
  return pool[0];
}

async function historial(lead: any): Promise<string> {
  let txt = lead.conversacion_txt || "";
  if (lead.igsid) {
    const { data } = await sb.from("ig_mensajes").select("direccion,texto,created_at").eq("igsid", lead.igsid).order("created_at", { ascending: true }).limit(60);
    if (data && data.length) txt += "\n" + data.map((m: any) => (m.direccion === "in" ? "LEAD: " : "FABIÁN: ") + (m.texto || "")).join("\n");
  }
  if (lead.wa_chat) {
    const { data: w } = await sb.from("wa_chats").select("texto").eq("wa_id", lead.wa_chat).maybeSingle();
    if (w?.texto) txt += "\n--- WHATSAPP (canal por el que se le escribe) ---\n" + w.texto;
  }
  return txt.slice(-7000);
}

async function ventanaAbierta(lead: any): Promise<boolean> {
  if (!lead.igsid) return false;
  const { data } = await sb.from("ig_mensajes").select("created_at").eq("igsid", lead.igsid).eq("direccion", "in").order("created_at", { ascending: false }).limit(1);
  const last = data && data[0];
  return !!last && Date.now() - new Date(last.created_at).getTime() < 23 * H;
}

async function enviarIG(igsid: string, texto: string) {
  const { data: cfg } = await sb.from("ia_config").select("ig_access_token").eq("id", 1).maybeSingle();
  const token = cfg?.ig_access_token || Deno.env.get("IG_ACCESS_TOKEN") || "";
  const r = await fetch(GRAPH + "/" + IGID + "/messages?access_token=" + token, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ recipient: { id: igsid }, message: { text: texto } }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.error) throw new Error(JSON.stringify(j.error || j).slice(0, 300));
}

async function generarPaso(lead: any, paso: number, existente?: any) {
  const recurso = await elegirRecurso(paso, lead.tipo_lesion || "", lead.id);
  const canal = lead.canal_seguimiento === "whatsapp" ? "whatsapp" : "instagram";
  const base = { lead_id: lead.id, paso, canal, programado_en: existente?.programado_en || new Date().toISOString() };
  if (TIPO_RECURSO[paso] && !recurso) {
    await sb.from("ig_followups").upsert({ ...base, estado: "sin_recurso", mensaje: null, error: "Falta un recurso de tipo " + TIPO_RECURSO[paso] + " para " + (lead.tipo_lesion || "General") }, { onConflict: "lead_id,paso" });
    return { estado: "sin_recurso" };
  }
  const prompt = [
    "DATOS DEL LEAD:",
    "Nombre: " + (lead.nombre || lead.username || "?"),
    "Tipo de lesión: " + (lead.tipo_lesion || "?") + (lead.lesion ? " — " + lead.lesion : ""),
    lead.resumen ? "Resumen: " + lead.resumen : "",
    lead.objecion ? "Cuando dijo que no a empezar (objeción): " + lead.objecion + (lead.objecion_puerta ? " · Dejó abierto: " + lead.objecion_puerta : "") : "",
    lead.estado === "no_cerrado" ? "IMPORTANTE: este lead ya dijo que no en su día. Es un reenganche tras meses: interésate de verdad por cómo sigue su lesión, sin mencionar precio, programa ni lo que rechazó, y sin presionar." : "",
    "",
    "CONVERSACIÓN PREVIA (lo más reciente al final):",
    await historial(lead),
    "",
    recurso ? "RECURSO A USAR:\nTítulo: " + recurso.titulo + "\nEnlace: " + (recurso.url || "(sin enlace)") + "\nDescripción / datos reales: " + (recurso.descripcion || "") : "",
    "",
    INSTR_PASO[paso],
    "Escribe el mensaje.",
  ].filter((x) => x !== null).join("\n");
  let mensaje = "";
  try { mensaje = await pensar(prompt); } catch (e) {
    await sb.from("ig_followups").upsert({ ...base, estado: "error", error: String(e).slice(0, 300), recurso_id: recurso?.id || null }, { onConflict: "lead_id,paso" });
    return { estado: "error" };
  }
  mensaje = mensaje.replace(/\s*¿\s*te (ves|sientes) (reflejad|identificad)[oa]\s*\?/gi, "").replace(/[,;]\s*(\n|$)/g, ".$1").trim();
  if (recurso?.url && !mensaje.includes(recurso.url)) mensaje += "\n" + recurso.url;
  if (paso === 2) mensaje = mensaje.replace(/^¿\s*qué tal\s+([^?]+?)\s*\?/i, "Buenas de nuevo $1, ¿qué tal?").replace(/([.!?]|^)\s*[^.!?\n]*(te lo dejo|te dejo|aquí lo tienes|échale)[^.!?\n]*:?\s*\n(https?:\/\/)/i, "$1 Te dejo aquí su caso por si quieres echarle un vistazo:\n$3");
  if (paso === 1) {
    mensaje = mensaje.replace(/^["“]|["”]$/g, "").trim();
    if (!/^buenas/i.test(mensaje)) mensaje = "Buenas " + String(lead.nombre || "").split(" ")[0] + ", " + mensaje;
    if (!/¿en qué punto estás\?$/i.test(mensaje)) mensaje = mensaje.replace(/[\s.?!¿]+$/, "") + ", ¿en qué punto estás?";
  }
  // Envío automático solo si la ventana de 24 h de Meta está abierta; si no, queda listo para envío manual desde el panel.
  if (canal === "instagram" && await ventanaAbierta(lead)) {
    try {
      await enviarIG(lead.igsid, mensaje);
      await sb.from("ig_followups").upsert({ ...base, estado: "enviado", via: "api", mensaje, recurso_id: recurso?.id || null, enviado_en: new Date().toISOString(), error: null }, { onConflict: "lead_id,paso" });
      await sb.from("ig_mensajes").insert({ igsid: lead.igsid, lead_id: lead.id, direccion: "out", texto: mensaje });
      await sb.from("ig_leads").update({ seq_paso: paso, ...(paso === 4 ? { seq_activa: false, seq_motivo_fin: "completada" } : {}) }).eq("id", lead.id);
      return { estado: "enviado" };
    } catch (_) { /* cae a manual */ }
  }
  await sb.from("ig_followups").upsert({ ...base, estado: "listo", mensaje, recurso_id: recurso?.id || null, error: null }, { onConflict: "lead_id,paso" });
  return { estado: "listo" };
}

async function correr(max = 15) {
  const { data: leads } = await sb.from("ig_leads").select("*").eq("seq_activa", true);
  const res: any[] = [];
  for (const lead of leads || []) {
    const paso = (lead.seq_paso || 0) + 1;
    if (paso > 4) { await sb.from("ig_leads").update({ seq_activa: false, seq_motivo_fin: "completada" }).eq("id", lead.id); continue; }
    const { data: fus } = await sb.from("ig_followups").select("*").eq("lead_id", lead.id);
    const actual = (fus || []).find((f: any) => f.paso === paso);
    if (actual && actual.estado !== "pendiente") continue; // ya generado: esperando envío manual o arreglo
    let base: number;
    if (paso === 1) base = new Date(lead.propuesta_en || lead.ultimo_mensaje || lead.creado).getTime();
    else {
      const prev = (fus || []).find((f: any) => f.paso === paso - 1);
      if (!prev || prev.estado !== "enviado" || !prev.enviado_en) continue;
      base = new Date(prev.enviado_en).getTime();
    }
    const cuando = base + RETRASO[paso];
    if (!actual) await sb.from("ig_followups").insert({ lead_id: lead.id, paso, canal: lead.canal_seguimiento === "whatsapp" ? "whatsapp" : "instagram", programado_en: new Date(cuando).toISOString(), estado: "pendiente" });
    if (Date.now() < cuando) continue;
    if (res.length >= max) break;
    const { data: claim } = await sb.from("ig_followups").update({ estado: "generando" }).eq("lead_id", lead.id).eq("paso", paso).eq("estado", "pendiente").select("id");
    if (!claim || !claim.length) continue;
    res.push({ lead: lead.username, paso, ...(await generarPaso(lead, paso, actual)) });
  }
  return { ok: true, procesados: res.length, res };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  let body: any = {};
  try { body = await req.json(); } catch (_) {}
  try {
    if (body.regenerar && body.followup_id) {
      const { data: f } = await sb.from("ig_followups").select("*").eq("id", body.followup_id).maybeSingle();
      if (!f) return json({ ok: false, error: "no existe" }, 404);
      const { data: lead } = await sb.from("ig_leads").select("*").eq("id", f.lead_id).maybeSingle();
      return json({ ok: true, ...(await generarPaso(lead, f.paso, f)) });
    }
    if (body.bg) { // @ts-ignore
      EdgeRuntime.waitUntil(correr(Math.min(+body.max || 30, 60))); return json({ ok: true, bg: true }); }
    return json(await correr(Math.min(+body.max || 15, 40)));
  } catch (e) {
    return json({ ok: false, error: String(e) }, 500);
  }
});
