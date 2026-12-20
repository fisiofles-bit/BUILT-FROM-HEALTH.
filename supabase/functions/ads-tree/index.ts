import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const GRAPH = "https://graph.facebook.com/v21.0";
const sb = createClient(Deno.env.get("SUPABASE_URL") ?? "", Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "");
const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "*", "Access-Control-Allow-Methods": "POST, GET, OPTIONS" };
const json = (o: any) => new Response(JSON.stringify(o), { headers: { ...CORS, "Content-Type": "application/json" } });
const enc = encodeURIComponent;

async function gj(u: string) { try { const r = await fetch(u); return await r.json().catch(() => ({})); } catch (e) { return { error: String(e) }; } }

async function tree(level: string, parentId: string | null, preset: string, activeOnly: boolean) {
  const { data: cfg } = await sb.from("ia_config").select("ads_token,ads_account_id").eq("id", 1).maybeSingle();
  const token = cfg && cfg.ads_token;
  if (!token) return { ok: false, error: "no_ads_token" };
  const acct = cfg && cfg.ads_account_id;
  if (!acct) return { ok: false, error: "no_ad_account" };
  const dp = preset || "this_month";
  const ins = "insights.date_preset(" + dp + "){spend,clicks,impressions,actions}";
  let edge = "";
  if (level === "campaign") edge = GRAPH + "/" + acct + "/campaigns";
  else if (level === "adset") edge = GRAPH + "/" + parentId + "/adsets";
  else edge = GRAPH + "/" + parentId + "/ads";
  const url = edge + "?fields=id,name,effective_status,daily_budget," + ins + "&limit=300&access_token=" + enc(token);
  const r = await gj(url);
  let rows = ((r && r.data) || []).map((e: any) => {
    const i = (e.insights && e.insights.data && e.insights.data[0]) || {};
    const A: any = {};
    (i.actions || []).forEach((a: any) => { A[a.action_type] = Number(a.value) || 0; });
    const leads = A["lead"] || A["onsite_conversion.lead_grouped"] || A["offsite_complete_registration_add_meta_leads"] || 0;
    const conversaciones = A["onsite_conversion.messaging_conversation_started_7d"] || A["onsite_conversion.total_messaging_connection"] || A["onsite_conversion.messaging_first_reply"] || 0;
    return {
      id: e.id, name: e.name, status: e.effective_status,
      daily_budget: e.daily_budget ? (Number(e.daily_budget) / 100) : null,
      spend: Number(i.spend) || 0, clicks: Number(i.clicks) || 0, impresiones: Number(i.impressions) || 0,
      link_clicks: A["link_click"] || 0, leads, conversaciones,
    };
  });
  if (activeOnly) rows = rows.filter((x: any) => x.status === "ACTIVE");
  rows.sort((a: any, b: any) => b.spend - a.spend);
  return { ok: true, level, parent: parentId, preset: dp, rows, error_api: (r && r.error) || null };
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  let b: any = {};
  if (req.method === "POST") { try { b = await req.json(); } catch (_) {} }
  else { const u = new URL(req.url); b = { level: u.searchParams.get("level"), parent_id: u.searchParams.get("parent_id"), preset: u.searchParams.get("preset"), active_only: u.searchParams.get("active_only") === "1" }; }
  const level = b.level || "campaign";
  try { return json(await tree(level, b.parent_id || null, b.preset || "this_month", b.active_only !== false)); } catch (e) { return json({ ok: false, error: String(e) }); }
});
