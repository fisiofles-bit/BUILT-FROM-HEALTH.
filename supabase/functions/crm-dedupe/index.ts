import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
const sb = createClient(Deno.env.get("SUPABASE_URL") ?? "", Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "");
const TOKEN = Deno.env.get("CRM_IMPORT_TOKEN") || crypto.randomUUID(); // secret en Supabase; sin él, falla cerrado
const limpia = (n: string) => String(n || "").replace(/\s*\(.*?\)/g, " ").replace(/\b(lead|rs|bfh)\b/gi, " ").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-zñ ]/g, " ").replace(/\s+/g, " ").trim();

async function ia(prompt: string): Promise<any> {
  const key = Deno.env.get("ANTHROPIC_API_KEY") || "";
  for (const model of ["claude-sonnet-5-5", "claude-haiku-5-5"]) {
    const r = await fetch("https://api.anthropic.com/v1/messages", { method: "POST", headers: { "content-type": "application/json", "x-api-key": key, "anthropic-version": "2023-06-01" },
      body: JSON.stringify({ model, max_tokens: 4000, messages: [{ role: "user", content: prompt }] }) });
    const j = await r.json().catch(() => ({}));
    const t = (j?.content || []).find((b: any) => b?.type === "text")?.text;
    if (t) { try { return JSON.parse(t.slice(t.indexOf("{"), t.lastIndexOf("}") + 1)); } catch (_) { return {}; } }
  }
  return {};
}

async function lote(n: number) {
  const { data: wa } = await sb.from("ig_leads").select("id,nombre,tipo_lesion,lesion,resumen,wa_meet_en,wa_chat,estado,etapa").eq("origen", "scan_wa").is("username", null).neq("estado", "duplicado").is("dedupe_revisado", null).limit(n);
  for (const w of wa || []) {
    let res: any = null;
    const { data: chat } = await sb.from("wa_chats").select("nombre,texto").eq("wa_id", w.wa_chat).maybeSingle();
    const full = limpia(/[a-zA-Z]/.test(chat?.nombre || "") ? chat!.nombre : w.nombre); const pila = full.split(" ")[0];
    if (pila && pila.length > 1) {
      const { data: cands } = await sb.from("ig_leads").select("id,nombre,username,tipo_lesion,lesion,resumen,etapa,estado,propuesta_en,ultimo_mensaje").is("telefono", null).not("username", "is", null).neq("estado", "duplicado").ilike("nombre", pila + "%").limit(40);
      let cs = (cands || []).filter((c: any) => limpia(c.nombre).split(" ")[0] === pila);
      const apellido = full.split(" ")[1];
      if (apellido) { const conAp = cs.filter((c: any) => limpia(c.nombre).includes(apellido) || String(c.username).toLowerCase().includes(apellido)); if (conAp.length) cs = conAp; }
      cs = cs.slice(0, 15);
      if (cs.length) {
        const p = `¿Es alguno de estos leads de Instagram la MISMA persona que este contacto de WhatsApp? Fabián capta por Instagram y, cuando el lead da su teléfono para la videollamada, sigue por WhatsApp (por eso el contacto suele guardarse como "Nombre Lead"). Compara nombre y apellido, lesión, detalles y fechas. Si no hay evidencia clara, id null.
WHATSAPP: contacto "${chat?.nombre || w.nombre}" · ${w.tipo_lesion || ""} · ${w.lesion || ""} · ${w.resumen || ""} · meet ${w.wa_meet_en || ""}
Inicio de su chat de WhatsApp: ${(chat?.texto || "").slice(0, 1200)}
CANDIDATOS INSTAGRAM:
${cs.map((c: any) => `id=${c.id} · @${c.username} · ${c.nombre} · etapa ${c.etapa} · ${c.tipo_lesion || ""} · ${c.lesion || ""} · ${c.resumen || ""} · ${c.propuesta_en || c.ultimo_mensaje || ""}`).join("\n")}
Responde SOLO JSON: {"id": "<id o null>", "seguridad": "alta|media|baja", "motivo": "breve"}`;
        const r = await ia(p);
        if (r.id && r.id !== "null" && cs.some((c: any) => c.id === r.id)) res = { ig: r.id, seguridad: r.seguridad, motivo: r.motivo };
      }
    }
    if (res && res.seguridad !== "baja") {
      await sb.rpc("merge_leads", { keep: res.ig, drop: w.id });
      await sb.from("ig_leads").update({ dedupe_revisado: "fusionado:" + res.seguridad + ":" + String(res.motivo || "").slice(0, 200) }).eq("id", res.ig);
      await sb.from("ig_leads").update({ dedupe_revisado: "fusionado_en:" + res.ig }).eq("id", w.id);
    } else {
      await sb.from("ig_leads").update({ dedupe_revisado: res ? "dudoso:" + res.ig : "sin_match" }).eq("id", w.id);
    }
  }
}

Deno.serve(async (req) => {
  const b = await req.json().catch(() => ({}));
  if (b.token !== TOKEN) return new Response("no", { status: 401 });
  // @ts-ignore
  EdgeRuntime.waitUntil(lote(+b.n || 20));
  return new Response(JSON.stringify({ ok: true }), { headers: { "content-type": "application/json" } });
});
