import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import * as pdfLib from "https://esm.sh/pdf-lib@1.17.1";
import { contratoPDF, extraerTerminos, sha256 } from "./pdf.js";

// Genera el PDF de un contrato firmado y lo guarda en el almacén privado "documentos".
// La llama aceptar-contrato al firmar (clave de servicio) o el panel (solo admin).
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (o: unknown, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { ...cors, "content-type": "application/json" } });
const WEB = "https://built-from-health-dash.vercel.app/";
const CLAVE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const sb = createClient(Deno.env.get("SUPABASE_URL") ?? "", CLAVE);

async function permitido(req: Request) {
  const t = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
  if (!t) return false;
  if (CLAVE && t === CLAVE) return true;
  const { data } = await sb.auth.getUser(t);
  if (!data?.user?.email) return false;
  const { data: u } = await sb.from("app_usuarios").select("rol").eq("email", data.user.email).maybeSingle();
  return u?.rol === "admin";
}
const logo = async (n: string) => { try { const r = await fetch(WEB + n, { signal: AbortSignal.timeout(5000) }); return r.ok ? new Uint8Array(await r.arrayBuffer()) : null; } catch (_) { return null; } };

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    if (!(await permitido(req))) return json({ ok: false, error: "Sin permiso." }, 401);
    const { c } = await req.json().catch(() => ({}));
    if (!c) return json({ ok: false, error: "Falta el contrato." }, 400);
    const { data: ct } = await sb.from("contratos").select("*").eq("id", c).maybeSingle();
    if (!ct) return json({ ok: false, error: "Contrato no encontrado." }, 404);
    if (!ct.acepta_fecha || !ct.acepta_contrato) return json({ ok: false, error: "Este contrato no está firmado." }, 409);
    if (!ct.terminos_texto) {
      // Solo vale el texto publicado hoy si la firma es reciente: nunca se le atribuye un texto que no vio
      if (Date.now() - Date.parse(ct.acepta_fecha) > 3600_000) return json({ ok: false, error: "No consta el texto legal que se aceptó." }, 409);
      const r = await fetch(WEB + "terminos.html", { signal: AbortSignal.timeout(8000) });
      ct.terminos_texto = r.ok ? extraerTerminos(await r.text()) : "";
      if (!ct.terminos_texto) return json({ ok: false, error: "No se pudo leer el texto legal." }, 502);
    }
    const pdf = await contratoPDF(pdfLib, ct, await Promise.all([logo("marca-logo.png"), logo("marca-wordmark.png")]));
    const path = "contratos/" + ct.id + "/" + Date.now() + ".pdf";
    const up = await sb.storage.from("documentos").upload(path, pdf, { contentType: "application/pdf", upsert: false });
    if (up.error) throw up.error;
    // El trigger contrato_pdf_a_documentos lo coloca en la ficha del cliente
    const { error } = await sb.from("contratos").update({ pdf_path: path, pdf_sha256: await sha256(pdf), terminos_texto: ct.terminos_texto }).eq("id", ct.id).eq("acepta_fecha", ct.acepta_fecha);
    if (error) throw error;
    return json({ ok: true, path });
  } catch (e) {
    console.error("contrato-pdf", e);
    return json({ ok: false, error: String((e && (e as Error).message) || e) }, 500);
  }
});
