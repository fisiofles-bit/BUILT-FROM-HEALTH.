import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, GET, OPTIONS",
};
function json(o: unknown, s = 200) {
  return new Response(JSON.stringify(o), { status: s, headers: { ...cors, "content-type": "application/json" } });
}
const sb = createClient(Deno.env.get("SUPABASE_URL") ?? "", Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "");

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const url = new URL(req.url);
    let c = url.searchParams.get("c");
    if (!c && req.method === "POST") { const b = await req.json().catch(() => ({})); c = b.c; }
    if (!c) return json({ ok: false, error: "Falta el identificador." });
    const { data, error } = await sb.from("contratos")
      .select("id,nombre_cliente,tipo_servicio,duracion_meses,modo_pago,importe,estado,metodo,sin_pago,email")
      .eq("id", c).maybeSingle();
    if (error || !data) return json({ ok: false, error: "Contrato no encontrado." });
    if (data.estado !== "pendiente") data.email = null; // solo se precarga antes de firmar
    return json({ ok: true, contrato: data });
  } catch (e) {
    return json({ ok: false, error: String((e && (e as Error).message) || e) });
  }
});
