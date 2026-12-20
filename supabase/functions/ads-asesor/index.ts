import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const GRAPH = "https://graph.facebook.com/v21.0";
const enc = encodeURIComponent;
const sb = createClient(Deno.env.get("SUPABASE_URL") ?? "", Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "");
const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "*", "Access-Control-Allow-Methods": "POST, GET, OPTIONS" };
const json = (o: any) => new Response(JSON.stringify(o), { headers: { ...CORS, "Content-Type": "application/json" } });

async function gj(u: string) { try { const r = await fetch(u); return await r.json().catch(() => ({})); } catch (e) { return { error: String(e) }; } }

async function contextoAnuncios(): Promise<string> {
  const { data: cfg } = await sb.from("ia_config").select("ads_token,ads_account_id,ig_followers").eq("id", 1).maybeSingle();
  const token = cfg && cfg.ads_token; const acct = cfg && cfg.ads_account_id;
  if (!token || !acct) return "No hay conexion de anuncios.";
  const ins = "insights.date_preset(this_month){spend,clicks,impressions,actions}";
  const r = await gj(GRAPH + "/" + acct + "/campaigns?fields=id,name,effective_status,daily_budget," + ins + "&limit=300&access_token=" + enc(token));
  const camps = ((r && r.data) || []).map((e: any) => {
    const i = (e.insights && e.insights.data && e.insights.data[0]) || {};
    const A: any = {}; (i.actions || []).forEach((a: any) => { A[a.action_type] = Number(a.value) || 0; });
    const leads = A["lead"] || A["onsite_conversion.lead_grouped"] || 0;
    const conv = A["onsite_conversion.messaging_conversation_started_7d"] || A["onsite_conversion.total_messaging_connection"] || 0;
    const link = A["link_click"] || 0;
    const spend = Number(i.spend) || 0;
    const estado = e.effective_status === "ACTIVE" ? "ACTIVA" : ("pausada/" + (e.effective_status || "?"));
    const presup = e.daily_budget ? (" | presup " + (Number(e.daily_budget) / 100).toFixed(0) + "e/dia") : "";
    const cpl = leads > 0 ? (" | CPL " + (spend / leads).toFixed(2) + "e") : "";
    return { spend, line: "- " + (e.name || "?") + " [" + estado + "] | gasto " + spend.toFixed(0) + "e | " + leads + " leads | " + conv + " conv | " + link + " clics enlace" + cpl + presup };
  }).filter((c: any) => c.spend > 0).sort((a: any, b: any) => b.spend - a.spend).slice(0, 25);
  const total = camps.reduce((s: number, c: any) => s + c.spend, 0);
  const seg = cfg && cfg.ig_followers;
  let out = "Cuenta: " + acct + (seg ? (" | seguidores IG: " + seg) : "") + "\nGasto total del mes (campanas con gasto): " + total.toFixed(0) + "e\nCampanas (mes en curso, mayor gasto primero):\n";
  out += camps.map((c: any) => c.line).join("\n");
  if (!camps.length) out += "(sin campanas con gasto este mes)";
  return out;
}

async function pensar(system: string, mensajes: any[]): Promise<string> {
  const key = Deno.env.get("ANTHROPIC_API_KEY") || "";
  if (!key) return "Falta configurar ANTHROPIC_API_KEY en Supabase.";
  const cand = ["claude-sonnet-5-5", "claude-haiku-5-5", "claude-3-5-sonnet-latest"];
  for (const mdl of cand) {
    try {
      const r = await fetch("https://api.anthropic.com/v1/messages", {
        method: "POST", headers: { "content-type": "application/json", "x-api-key": key, "anthropic-version": "2023-06-01" },
        body: JSON.stringify({ model: mdl, max_tokens: 1100, system, messages: mensajes }),
      });
      const j = await r.json();
      const blocks = (j && Array.isArray(j.content)) ? j.content : [];
      for (const b of blocks) { if (b && b.type === "text" && typeof b.text === "string") return b.text; }
      const em = (j && j.error && (j.error.message || "")) || "";
      const isModelErr = (j && j.error && j.error.type === "not_found_error") || em.indexOf("model") >= 0;
      if (!isModelErr && j && j.error) return "Error IA: " + (j.error.message || JSON.stringify(j.error));
    } catch (_) {}
  }
  return "No pude generar la respuesta ahora mismo.";
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  let b: any = {};
  try { b = await req.json(); } catch (_) {}
  const pregunta = ((b && b.pregunta) || "").toString().trim();
  if (!pregunta) return json({ ok: false, error: "sin_pregunta" });
  const historia = Array.isArray(b.historia) ? b.historia.slice(-12) : [];
  const ctx = await contextoAnuncios();
  const hoy = new Date().toISOString().slice(0, 10);
  const system = "Eres un estratega senior de Meta Ads que asesora a Fabian, fisioterapeuta que vende un programa online 1-a-1 de readaptacion de futbolistas lesionados (LCA, menisco, pubalgia, isquios). Hablas claro, directo y practico, SIN ahogar en datos ni tecnicismos. Te basas SOLO en los datos reales de sus campanas que tienes abajo. Reglas: 1) Justifica SIEMPRE cada recomendacion con numeros concretos. 2) Si no hay datos suficientes (poco gasto, pocos dias, pocas conversiones), dilo y recomienda ESPERAR un numero concreto de dias antes de tocar nada, explicando por que y que gasto/eventos hacen falta para decidir. 3) Cuando propongas un cambio (pausar, subir/bajar presupuesto, duplicar, cambiar publico o creatividad), concreta que campana y por que. 4) IMPORTANTE: tu NO puedes ejecutar cambios todavia (solo lectura). Si procede un cambio, cierra con una linea que empiece por 'Accion sugerida:' para que Fabian lo aplique o se lo pida a Claude. 5) No inventes metricas que no tengas. 6) Responde en espanol, breve y accionable, con vinetas cuando ayude.\n\nDATOS ACTUALES (fecha " + hoy + "):\n" + ctx;
  const mensajes = historia.map((m: any) => ({ role: m.rol === "user" ? "user" : "assistant", content: (m.texto || "").toString() }));
  mensajes.push({ role: "user", content: pregunta });
  const reply = await pensar(system, mensajes);
  return json({ ok: true, reply });
});
