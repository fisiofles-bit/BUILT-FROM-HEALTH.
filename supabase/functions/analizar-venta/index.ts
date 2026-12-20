import "jsr:@supabase/functions-js/edge-runtime.d.ts";

const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type", "Access-Control-Allow-Methods": "POST, OPTIONS" };
const json = (o: any, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { ...CORS, "Content-Type": "application/json" } });

async function pensar(system: string, user: string): Promise<string> {
  const key = Deno.env.get("ANTHROPIC_API_KEY") || "";
  if (!key) return "Falta configurar ANTHROPIC_API_KEY en Supabase.";
  const cand = ["claude-sonnet-5-5", "claude-haiku-5-5", "claude-3-5-sonnet-latest"];
  for (const mdl of cand) {
    try {
      const r = await fetch("https://api.anthropic.com/v1/messages", {
        method: "POST",
        headers: { "content-type": "application/json", "x-api-key": key, "anthropic-version": "2023-06-01" },
        body: JSON.stringify({ model: mdl, max_tokens: 2200, system, messages: [{ role: "user", content: user }] }),
      });
      const j = await r.json();
      const blocks = (j && Array.isArray(j.content)) ? j.content : [];
      for (const b of blocks) { if (b && b.type === "text" && typeof b.text === "string") return b.text; }
      const em = (j && j.error && (j.error.message || "")) || "";
      const isModelErr = (j && j.error && j.error.type === "not_found_error") || em.indexOf("model") >= 0;
      if (!isModelErr && j && j.error) return "Error IA: " + (j.error.message || JSON.stringify(j.error));
    } catch (_) {}
  }
  return "No pude generar el análisis ahora mismo.";
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  let b: any = {};
  try { b = await req.json(); } catch (_) {}
  const transcript = ((b && b.transcript) || "").toString().trim();
  const contexto = ((b && b.contexto) || "").toString().trim();
  if (transcript.length < 40) return json({ ok: false, error: "transcripcion_corta" });
  const tx = transcript.slice(0, 48000);

  const system = "Eres un closer/setter SENIOR de ventas de alto rendimiento, especializado EXCLUSIVAMENTE en vender programas online 1-a-1 de readaptacion de futbolistas lesionados (LCA, menisco, pubalgia, isquios, pubis). Dominas la venta consultiva aplicada a este nicho: apertura y rapport, diagnostico del dolor y del objetivo real (volver a jugar sin miedo y al nivel de antes), amplificacion de consecuencias (recaidas, perder la temporada, el fin de carrera), presentacion del programa como el puente entre donde esta y donde quiere llegar, anclaje de valor ANTES del precio, cierre con compromiso y manejo de objeciones tipicas (precio, tiempo, confianza/escepticismo, 'me lo tengo que pensar', 'lo hablo con mi familia/entrenador'). Analizas la transcripcion de una videollamada de VENTA de Fabian (el vendedor) con un posible cliente y le das feedback brutalmente honesto pero accionable. Te basas SIEMPRE en lo que realmente se dijo: cita frases o momentos concretos. No inventes nada que no este en la transcripcion. Si la transcripcion no deja claro algo, dilo. Responde en espanol.\n\nDevuelve EXCLUSIVAMENTE texto con este formato EXACTO: encabezados en MAYUSCULAS tal cual, con sus dos puntos, sin markdown de codigo y sin texto introductorio.\n\nNOTA: N/10\n(un unico numero entero del 1 al 10 segun la calidad de la EJECUCION de venta: estructura, diagnostico, generacion de valor, manejo del precio, cierre y objeciones. Se exigente: un 10 es una llamada de closer de elite.)\n\nVEREDICTO:\n<1-2 frases: se cerro o no, y la razon de fondo>\n\nOBJECION PRINCIPAL:\n<solo si NO se cerro la venta: la objecion REAL de fondo que freno el cierre (no la superficial), citando como la expreso el cliente. Si se cerro, escribe exactamente: La venta se cerro>\n\nPUNTOS A MEJORAR:\n- <punto concreto, con el momento/cita y QUE hacer distinto la proxima vez>\n- <...>\n- <...>\n\nLO QUE HICISTE BIEN:\n- <...>\n- <...>\n\nANALISIS POR FASES:\n- Apertura y rapport: <valoracion breve>\n- Diagnostico (dolor y objetivo): <...>\n- Presentacion del programa: <...>\n- Precio y cierre: <...>\n- Objeciones: <...>\n\nSIGUIENTE PASO:\n<la accion concreta y aplicable que Fabian deberia dar con ESTE lead ahora (mensaje de seguimiento, propuesta, etc.)>\n\nRESPUESTA ACORDADA:\n<Cuando dijo el cliente que daria una respuesta o tomaria la decision, citando el momento exacto de la llamada y sus palabras (por ejemplo: 'dijo que lo hablaria con su pareja y contestaria el viernes', o 'quedo en responder tras hablar con su entrenador esta semana'). Si NO se concreto ninguna fecha ni momento, escribe EXACTAMENTE: No se concreto cuando responderia>";
  const user = (contexto ? ("Contexto del lead/llamada: " + contexto + "\n\n") : "") + "Transcripcion de la videollamada de venta:\n\n" + tx;
  const texto = await pensar(system, user);
  return json({ ok: true, texto });
});
