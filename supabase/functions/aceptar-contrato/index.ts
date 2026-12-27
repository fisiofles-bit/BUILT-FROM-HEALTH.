import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import Stripe from "https://esm.sh/stripe@14?target=deno";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
function json(o: unknown, s = 200) {
  return new Response(JSON.stringify(o), { status: s, headers: { ...cors, "content-type": "application/json" } });
}
const stripe = new Stripe(Deno.env.get("STRIPE_SECRET_KEY") ?? "", { apiVersion: "2024-06-20" });
const sb = createClient(Deno.env.get("SUPABASE_URL") ?? "", Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "");
const PROGRAMA = "Built From Health \u00b7 Servicio 1a1 de recuperaci\u00f3n y rendimiento de deportistas";
// El PDF se genera aparte: si falla, la firma sigue adelante y se puede generar desde el panel
const generarPDF = (c: string) => {
  const k = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  // @ts-ignore: EdgeRuntime existe en Supabase
  EdgeRuntime.waitUntil(fetch(Deno.env.get("SUPABASE_URL") + "/functions/v1/contrato-pdf", { method: "POST", headers: { "content-type": "application/json", authorization: "Bearer " + k, apikey: k }, body: JSON.stringify({ c }) })
    .then(async (r) => { if (!r.ok) console.error("contrato-pdf", r.status, await r.text()); }).catch((e) => console.error("contrato-pdf", e)));
};
const addMonths = (d: string, m: number) => { const dt = new Date(d); dt.setMonth(dt.getMonth() + (m||0)); return dt.toISOString().slice(0,10); };

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const b = await req.json().catch(() => ({}));
    const c = b.c;
    if (!c) return json({ ok: false, error: "Falta el identificador." });
    if (!(b.acepta_contrato && b.acepta_consentimiento && b.acepta_datos))
      return json({ ok: false, error: "Debes aceptar los t\u00e9rminos, el consentimiento informado y el tratamiento de datos." });
    if (!b.nombre || !b.dni || !b.residencia || !b.email || !b.telefono || !b.fecha_nac)
      return json({ ok: false, error: "Rellena todos los datos obligatorios." });

    const { data: ct } = await sb.from("contratos").select("*").eq("id", c).maybeSingle();
    if (!ct) return json({ ok: false, error: "Contrato no encontrado." });
    if (ct.estado === "pagado") return json({ ok: false, error: "Este contrato ya est\u00e1 procesado." });
    if (ct.sin_pago && ct.estado === "aceptado") return json({ ok: false, error: "Este contrato ya est\u00e1 firmado." });

    const ip = (req.headers.get("x-forwarded-for") || "").split(",")[0].trim();
    const fecha = new Date().toISOString().slice(0,10);
    const aceptacion = {
      nombre_firma: b.nombre, dni: b.dni, residencia: b.residencia, email: b.email,
      telefono: b.telefono, fecha_nac: b.fecha_nac,
      acepta_contrato: true, acepta_consentimiento: true, acepta_datos: true, acepta_imagenes: !!b.acepta_imagenes,
      acepta_fecha: new Date().toISOString(), acepta_ip: ip, estado: "aceptado",
      terminos_texto: null, // contrato-pdf guarda aquí el texto legal vigente al firmar
    };

    // ----- Sin Stripe: el alta se hace al firmar y el cobro se confirma en el panel -----
    const altaSinStripe = async (fuente: string) => {
      let cliente: any = null;
      if (b.email) { const { data } = await sb.from("clientes").select("*").eq("email", b.email).maybeSingle(); cliente = data; }
      if (!cliente) {
        const { data: nuevo } = await sb.from("clientes").insert({
          nombre: ct.nombre_cliente || b.nombre || "Cliente",
          email: b.email, nif: b.dni, direccion: b.residencia, telefono: b.telefono,
          tarifa: Number(ct.importe || 0), estado: "activo", fecha_alta: fecha,
          duracion_plan: ct.duracion_meses ?? null,
          fecha_vencimiento: ct.duracion_meses ? addMonths(fecha, ct.duracion_meses) : null,
          pago_unico: ct.modo_pago !== "fraccionado", fuente_pago: fuente,
        }).select().single();
        cliente = nuevo;
      }
      await sb.from("contratos").update({ ...aceptacion, cliente_id: cliente?.id ?? null }).eq("id", c);
      generarPDF(c);
    };

    // ----- YA PAGADO: solo firma, nunca abre un cobro -----
    if (ct.sin_pago) {
      await altaSinStripe(ct.metodo === "whop" ? "Whop" : ct.metodo === "stripe" ? "Stripe" : "Transferencia");
      return json({ ok: true, firmado: true });
    }

    // ----- TRANSFERENCIA: muestra el IBAN -----
    if (ct.metodo === "transferencia") {
      await altaSinStripe("Transferencia");
      const { data: cfg } = await sb.from("config").select("*").eq("id", 1).single();
      const iban = cfg?.emisor_iban || "";
      return json({ ok: true, transferencia: true, iban, importe: Number(ct.importe || 0) });
    }

    // ----- WHOP (financiadora): firma y redirige al link de Whop del contrato -----
    if (ct.metodo === "whop") {
      const destino = String(ct.pago_url || "");
      if (!/^https:\/\/whop\.com\//.test(destino)) return json({ ok: false, error: "Este contrato no tiene un link de pago de Whop v\u00e1lido." });
      await altaSinStripe("Whop");
      return json({ ok: true, url: destino });
    }

    // ----- STRIPE -----
    if (!Deno.env.get("STRIPE_SECRET_KEY")) return json({ ok: false, error: "Falta STRIPE_SECRET_KEY en los secretos de Supabase." });
    const origin = b.origin || ("https://" + (req.headers.get("host") || ""));
    const nombrePlan = PROGRAMA + " \u00b7 " + (ct.duracion_meses ? ct.duracion_meses + " meses" : "mes a mes");
    const importe = Math.round(Number(ct.importe || 0) * 100);

    let cust, session;
    try {
      cust = await stripe.customers.create({
        name: b.nombre, email: b.email, phone: b.telefono,
        metadata: { dni: b.dni, residencia: b.residencia, contrato_id: c },
      });
      const common: any = {
        customer: cust.id,
        metadata: { contrato_id: c },
        success_url: origin + "/contrato.html?c=" + c + "&ok=1",
        cancel_url: origin + "/contrato.html?c=" + c + "&cancel=1",
      };
      if (ct.modo_pago === "fraccionado") {
        session = await stripe.checkout.sessions.create({
          mode: "subscription",
          line_items: [{ price_data: { currency: "eur", product_data: { name: nombrePlan }, unit_amount: importe, recurring: { interval: "month" } }, quantity: 1 }],
          subscription_data: { metadata: { contrato_id: c } },
          ...common,
        });
      } else {
        session = await stripe.checkout.sessions.create({
          mode: "payment",
          line_items: [{ price_data: { currency: "eur", product_data: { name: nombrePlan }, unit_amount: importe }, quantity: 1 }],
          ...common,
        });
      }
    } catch (se) {
      return json({ ok: false, error: "Stripe: " + String((se && (se as Error).message) || se) });
    }
    if (!session || !session.url) return json({ ok: false, error: "Stripe no devolvi\u00f3 un enlace de pago." });

    await sb.from("contratos").update({ ...aceptacion, stripe_session_id: session.id, stripe_customer_id: cust.id }).eq("id", c);
    generarPDF(c);
    return json({ ok: true, url: session.url });
  } catch (e) {
    return json({ ok: false, error: String((e && (e as Error).message) || e) });
  }
});
