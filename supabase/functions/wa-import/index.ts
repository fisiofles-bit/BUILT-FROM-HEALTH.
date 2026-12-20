import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
const sb = createClient(Deno.env.get("SUPABASE_URL") ?? "", Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "");
const TOKEN = Deno.env.get("CRM_IMPORT_TOKEN") || crypto.randomUUID(); // secret en Supabase; sin él, falla cerrado

const PROMPT = `Analiza esta conversación de WhatsApp entre Fabián (fisioterapeuta y readaptador de futbolistas lesionados, Built From Health) y un contacto (puede ser un lead de una lesión, un cliente, un colaborador, un amigo...). Cada línea indica fecha y quién escribe (FABIÁN o LEAD).
Responde SOLO con JSON válido:
{"es_lead": bool,           // es un posible cliente (jugador/a o su familiar consultando por una lesión o por rendimiento). false para amigos, familia, colaboradores, proveedores, profesionales, spam
 "propuesta": bool,          // Fabián le propuso una videollamada / llamada de valoración
 "meet_enviado": bool,       // se le envió un enlace de videollamada (Google Meet, Zoom...) o se fijó día y hora
 "nombre": "",               // nombre de pila del lead (o de quien escribe) si aparece
 "tipo_lesion": "LCA|Pubalgia|Menisco|Isquios|Rendimiento|Otra",
 "lesion": "",               // lesión/problema con sus palabras, corto
 "videollamada_hecha": bool, // hay indicios de que la videollamada se llegó a hacer
 "no_se_presento": bool,     // indicios de que no se conectó / la canceló / la pospuso sin hacerla
 "cliente": bool,            // empezó a trabajar con Fabián: pagó, se le dio de alta, se le pasó plan/programa como cliente
 "descartado": bool,         // si no es una conversación de venta (colaborador, otro profesional, proveedor, amigo/familiar, spam) O si el jugador ya está recuperado / no tiene ninguna lesión. Un lead lesionado que dijo que no NO es descartado
 "dijo_no": bool,            // lead real que rechazó o aplazó empezar con Fabián (antes o después de la videollamada)
 "objecion": "",             // si dijo_no: la objeción real con sus palabras (frase literal corta si existe) y el contexto clave (p. ej. precio que se le dio)
 "objecion_tipo": "precio|otro_profesional|club_mutua|presencial|tiempo_aplaza|no_ve_necesidad|sin_motivo|otro",
 "puerta_abierta": "",       // si dijo_no: qué dejó abierto para retomarlo (p. ej. "más adelante", "tras la resonancia", "cuando cobre") o "" si nada
 "menor": bool,              // el jugador es menor de 18 (lo dice, o escribe un padre/madre por su hijo menor)
 "familiar": bool,           // escribe un familiar (padre, madre, pareja...) en nombre del jugador
 "pendiente_respuesta": bool,// el último mensaje es del LEAD y Fabián no le ha contestado
 "resumen": ""               // 1-2 frases SOLO sobre la lesión y en qué punto quedó la conversación con Fabián (videollamada, precio, decisión). No incluyas datos personales ajenos a la lesión (trabajo, dinero, papeles, familia, salud no deportiva)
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

const norm = (t: string) => String(t || "").replace(/\D/g, "").slice(-9);

async function aplicar(row: any, c: any) {
  const tel = norm(row.telefono);
  const { data: leads } = await sb.from("ig_leads").select("id,telefono,estado,seq_activa,resumen,nombre,tipo_lesion,lesion,canal_seguimiento").not("telefono", "is", null);
  const lead = (leads || []).find((l: any) => norm(l.telefono) === tel && tel.length === 9);
  const { data: cls } = await sb.from("clientes").select("id,telefono");
  const cli = (cls || []).find((x: any) => norm(x.telefono) === tel && tel.length === 9);
  const esCliente = !!cli || !!c.cliente;
  if (!lead && !cli && c.es_lead === false) { await sb.from("wa_chats").update({ clase: c, procesado: true }).eq("wa_id", row.wa_id); return; }
  const conMeet = row.con_meet !== false || !!c.meet_enviado;
  const etapaLead = esCliente ? "cliente" : conMeet ? "videollamada" : c.propuesta ? "propuesta" : "respondio";
  const estado = esCliente ? "cliente" : c.descartado ? "descartado" : c.dijo_no ? "no_cerrado" : conMeet ? "agendado" : c.propuesta ? "propuesta" : "templado";
  const motivo = esCliente ? "cliente" : c.descartado ? "descartado" : c.menor ? "menor_revisar" : c.pendiente_respuesta ? "conversacion_activa" : c.dijo_no ? "no_cerrado" : null;
  const base: any = {
    telefono: row.telefono, wa_chat: row.wa_id, etapa: etapaLead, estado,
    videollamada_hecha: !!c.videollamada_hecha, familiar: !!c.familiar,
    ...(cli ? { cliente_id: cli.id, comprado: true } : {}),
  };
  if (motivo) base.seq_motivo_fin = motivo;
  if (c.dijo_no && !esCliente && !c.descartado) { base.objecion = c.objecion || null; base.objecion_tipo = c.objecion_tipo || null; base.objecion_puerta = c.puerta_abierta || null; }
  let id: string;
  if (lead) {
    const upd: any = { ...base };
    if (!lead.resumen || c.dijo_no) upd.resumen = c.resumen;
    if (!lead.tipo_lesion) upd.tipo_lesion = c.tipo_lesion;
    if (!lead.lesion) upd.lesion = c.lesion;
    if (!lead.nombre) upd.nombre = c.nombre || row.nombre;
    if (!lead.seq_activa) upd.canal_seguimiento = "whatsapp";
    if (!conMeet && !esCliente && !c.dijo_no && !c.descartado) { delete upd.etapa; delete upd.estado; }
    if (lead.estado === "cliente" || lead.estado === "descartado") { delete upd.estado; delete upd.etapa; delete upd.seq_motivo_fin; }
    await sb.from("ig_leads").update(upd).eq("id", lead.id);
    id = lead.id;
  } else {
    const { data: ins, error } = await sb.from("ig_leads").insert({
      ...base, origen: "scan_wa", canal_seguimiento: "whatsapp", nombre: c.nombre || row.nombre,
      tipo_lesion: c.tipo_lesion, lesion: c.lesion, resumen: c.resumen, conversacion_txt: row.texto,
      propuesta_en: row.meet_en, ultimo_mensaje: row.ultimo, ia_activa: false, wa_meet_en: row.meet_en,
    }).select("id").single();
    if (error) throw new Error(error.message);
    id = ins.id;
  }
  await sb.from("wa_chats").update({ clase: c, lead_id: id, procesado: true }).eq("wa_id", row.wa_id);
}

Deno.serve(async (req) => {
  let token = "", data = "", lote = "", procesar = 0;
  const ct = req.headers.get("content-type") || "";
  if (ct.includes("form")) { const f = await req.formData(); token = String(f.get("token") || ""); data = String(f.get("data") || ""); lote = String(f.get("lote") || ""); }
  else { const b = await req.json().catch(() => ({})); token = b.token; data = b.data; lote = b.lote; procesar = +b.procesar || 0; }
  if (token !== TOKEN) return new Response("no", { status: 401 });
  if (procesar) {
    const { data: rows } = await sb.rpc("wa_claim", { n: procesar });
    const hoy = new Date().toISOString().slice(0, 10);
    const res: any[] = [];
    for (const row of rows || []) {
      const c = await clasificar(row.texto || "", hoy);
      if (c.error) { res.push({ wa: row.nombre, error: c.error }); continue; }
      try { await aplicar(row, c); res.push({ wa: row.nombre, ok: true }); } catch (e) { res.push({ wa: row.nombre, error: String(e) }); }
    }
    return new Response(JSON.stringify({ ok: true, res }), { headers: { "content-type": "application/json" } });
  }
  const { error } = await sb.from("wa_import_raw").insert({ lote, data });
  return new Response(error ? "error " + error.message : "ok " + data.length, { headers: { "content-type": "text/plain" } });
});
