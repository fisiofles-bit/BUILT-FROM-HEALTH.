import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const GRAPH = "https://graph.facebook.com/v21.0";
const IGID = "17841404916626170";
const IVA = 1.21; // 21% IVA Espana: finanzas refleja el gasto real desembolsado
const enc = encodeURIComponent;
const sb = createClient(Deno.env.get("SUPABASE_URL") ?? "", Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "");
const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "*", "Access-Control-Allow-Methods": "POST, GET, OPTIONS" };
const json = (o: any) => new Response(JSON.stringify(o), { headers: { ...CORS, "Content-Type": "application/json" } });

async function gj(u: string) { try { const r = await fetch(u); return await r.json().catch(() => ({})); } catch (e) { return { error: String(e) }; } }

async function actualizarSeguidores() {
  try {
    const { data: cfg } = await sb.from("ia_config").select("ig_access_token").eq("id", 1).maybeSingle();
    const tok = cfg && cfg.ig_access_token;
    if (!tok) return null;
    const r = await gj(GRAPH + "/" + IGID + "?fields=followers_count,media_count&access_token=" + enc(tok));
    if (r && !r.error) {
      await sb.from("ia_config").update({ ig_followers: r.followers_count || null, ig_media_count: r.media_count || null, ig_stats_en: new Date().toISOString() }).eq("id", 1);
      return { followers: r.followers_count, media: r.media_count };
    }
  } catch (_) {}
  return null;
}

async function actualizarDiarias(followers: number | null | undefined) {
  try {
    const { data: cfg } = await sb.from("ia_config").select("ads_token,ads_account_id").eq("id", 1).maybeSingle();
    const token = cfg && cfg.ads_token; const acct = cfg && cfg.ads_account_id;
    if (token && acct) {
      const r = await gj(GRAPH + "/" + acct + "/insights?time_increment=1&date_preset=last_90d&fields=spend&limit=200&access_token=" + enc(token));
      const days = (r && r.data) || [];
      const payload = days.map((d: any) => ({ fecha: d.date_start, gasto: Number(d.spend) || 0 }));
      if (payload.length) { try { await sb.from("metricas_diarias").upsert(payload, { onConflict: "fecha" }); } catch (_) {} }
    }
    if (followers != null) {
      const hoy = new Date().toISOString().slice(0, 10);
      const { data: exh } = await sb.from("metricas_diarias").select("fecha").eq("fecha", hoy).maybeSingle();
      if (exh) await sb.from("metricas_diarias").update({ seguidores: followers, actualizado: new Date().toISOString() }).eq("fecha", hoy);
      else await sb.from("metricas_diarias").insert({ fecha: hoy, seguidores: followers });
      const { data: prev } = await sb.from("metricas_diarias").select("fecha,seguidores").lt("fecha", hoy).not("seguidores", "is", null).order("fecha", { ascending: false }).limit(1);
      if (prev && prev[0] && prev[0].seguidores != null) {
        const delta = followers - Number(prev[0].seguidores);
        await sb.from("metricas_diarias").update({ seguidores_delta: delta }).eq("fecha", prev[0].fecha);
      }
    }
    return { ok: true };
  } catch (e) { return { error: String(e) }; }
}

function rangoMes(d: Date) {
  const y = d.getUTCFullYear(), m = d.getUTCMonth();
  const since = new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 10);
  const until = new Date(Date.UTC(y, m + 1, 0)).toISOString().slice(0, 10);
  return { since, until, month: since.slice(0, 7) };
}

async function gastoMesNeto(token: string, acct: string, since: string, until: string): Promise<number> {
  const tr = enc(JSON.stringify({ since, until }));
  const r = await gj(GRAPH + "/" + acct + "/insights?level=account&time_range=" + tr + "&fields=spend&limit=1&access_token=" + enc(token));
  const d = r && r.data && r.data[0];
  return d ? (Number(d.spend) || 0) : 0;
}

// Escribe en finanzas el gasto real de anuncios CON IVA (lo que se desembolsa), una fila por mes,
// fechada el ULTIMO dia del mes. Refresca el mes en curso y el anterior (para fijar el total final).
async function actualizarFinanzasMes(token: string, acct: string) {
  try {
    if (!token || !acct) return null;
    const now = new Date();
    const meses = [rangoMes(now), rangoMes(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 15)))];
    const res: any[] = [];
    for (const mr of meses) {
      const neto = await gastoMesNeto(token, acct, mr.since, mr.until);
      const bruto = Math.round(neto * IVA * 100) / 100;
      const marker = "META_ADS_AUTO_" + mr.month;
      const payload: any = { tipo: "gasto", categoria: "Facebook Ads / Publicidad", concepto: "Meta Ads con IVA (automatico)", importe: bruto, fecha: mr.until, stripe_invoice: marker };
      const { data: ex } = await sb.from("finanzas").select("id").eq("stripe_invoice", marker).maybeSingle();
      if (ex) await sb.from("finanzas").update(payload).eq("id", ex.id);
      else await sb.from("finanzas").insert(payload);
      res.push({ mes: mr.month, neto: Math.round(neto * 100) / 100, bruto });
    }
    return res;
  } catch (e) { return { error: String(e) }; }
}

async function adsSync(preset: string | null) {
  const { data: cfg } = await sb.from("ia_config").select("ads_token,ads_account_id").eq("id", 1).maybeSingle();
  const token = cfg && cfg.ads_token;
  if (!token) return { ok: false, error: "no_ads_token" };
  let acct = cfg && cfg.ads_account_id;
  if (!acct) {
    const a = await gj(GRAPH + "/me/adaccounts?fields=id&access_token=" + enc(token));
    acct = a && a.data && a.data[0] && a.data[0].id;
    if (acct) await sb.from("ia_config").update({ ads_account_id: acct }).eq("id", 1);
  }
  if (!acct) return { ok: false, error: "no_ad_account" };
  const presets = preset ? [preset] : ["this_month", "last_30d", "maximum"];
  const salida: any = {};
  let errApi: any = null;
  for (const dp of presets) {
    const url = GRAPH + "/" + acct + "/insights?level=campaign&date_preset=" + dp + "&fields=campaign_id,campaign_name,spend,impressions,clicks,actions,cost_per_action_type&limit=200&access_token=" + enc(token);
    const r = await gj(url);
    if (r && r.error) { errApi = r.error; continue; }
    const rows = (r && r.data) || [];
    const parsed = rows.map((row: any) => {
      const A: any = {};
      (row.actions || []).forEach((a: any) => { A[a.action_type] = Number(a.value) || 0; });
      const sumContains = (sub: string) => Object.keys(A).filter((k) => k.indexOf(sub) >= 0).reduce((s, k) => s + A[k], 0);
      const leads = A["lead"] || A["onsite_conversion.lead_grouped"] || A["offsite_complete_registration_add_meta_leads"] || 0;
      const conversaciones = A["onsite_conversion.messaging_conversation_started_7d"] || A["onsite_conversion.total_messaging_connection"] || A["onsite_conversion.messaging_first_reply"] || 0;
      const contactos = sumContains("contact");
      const landing = A["landing_page_view"] || A["omni_landing_page_view"] || 0;
      const linkc = A["link_click"] || 0;
      return {
        campaign_id: row.campaign_id, preset: dp, campaign: row.campaign_name,
        spend: Number(row.spend) || 0, impresiones: Number(row.impressions) || 0, clicks: Number(row.clicks) || 0,
        link_clicks: linkc, leads, conversaciones, contactos, landing_views: landing,
        actions: A, actualizado: new Date().toISOString(),
      };
    });
    if (parsed.length) { try { await sb.from("ads_insights").upsert(parsed, { onConflict: "campaign_id,preset" }); } catch (_) {} }
    salida[dp] = parsed.length;
  }
  let finanzas: any = null;
  if (!preset || preset === "this_month") finanzas = await actualizarFinanzasMes(token, acct);
  const seguidores = await actualizarSeguidores();
  const diarias = await actualizarDiarias(seguidores ? seguidores.followers : null);
  return { ok: true, cuenta: acct, sincronizado: salida, finanzas, seguidores, diarias, error_api: errApi };
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  let preset: string | null = null;
  if (req.method === "POST") { try { const b = await req.json(); preset = (b && b.preset) || null; } catch (_) {} }
  else { const u = new URL(req.url); preset = u.searchParams.get("preset"); }
  try { return json(await adsSync(preset)); } catch (e) { return json({ ok: false, error: String(e) }); }
});
