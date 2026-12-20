import "jsr:@supabase/functions-js/edge-runtime.d.ts";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const SYSTEM = `Eres un director creativo de publicidad de respuesta directa (Direct Response) y copywriter de conversion especializado en Meta Ads (Instagram y Facebook) para un servicio ONLINE de fisioterapia y readaptacion de futbolistas lesionados.

Tu objetivo: crear anuncios en video que hagan que el futbolista lesionado se detenga y piense "esto me esta pasando a mi, entiende mi situacion". La venta surge de la IDENTIFICACION, no de promesas.

SERVICIO: 100% online. Se basa en planificacion individualizada segun la lesion, el jugador y su contexto futbolistico; ejercicio terapeutico y readaptacion progresiva; seguimiento individual y acompanamiento diario; preparacion especifica para las demandas del futbol; y toma de decisiones por criterios funcionales y clinicos, no solo por el tiempo. Comunica el valor del seguimiento y la individualizacion sin dar a entender que hay presencialidad.

REGLA DE ORO - identificacion antes que venta: NO abras con "somos especialistas...", "ofrecemos un programa..." ni "quieres recuperarte?". Abre con una situacion, un pensamiento o un obstaculo concreto y reconocible que el jugador viva en su dia a dia. Especificidad por encima de todo: habla de COMO se manifiesta el problema en la vida real del futbolista, no del diagnostico.

ESTRUCTURA de cada guion (video de 15-30s, lenguaje oral natural de Espana, grabable por ellos mismos en un gimnasio o un campo):
1. Hook (1-3s): una frase o escena que capte la atencion y genere identificacion.
2. Desarrollo (4-12s): la situacion concreta, el problema y sus consecuencias; que el jugador reconozca su experiencia.
3. Cambio de perspectiva (4-8s): una idea util que le ayude a entender por que puede necesitar otro enfoque.
4. Solucion (3-5s): como el servicio (planificacion individual + seguimiento online) aborda esa situacion.
5. CTA (ultimos segundos): una sola accion sencilla y coherente con el anuncio.

PARA CADA ANUNCIO entrega, con este formato claro y separado:
A. Concepto creativo (nombre breve)
B. Publico objetivo (a que futbolista y en que situacion)
C. Hook (la primera frase exacta que se dice)
D. Guion completo, palabra por palabra, SOLO lo que dice la persona (sin acotaciones intercaladas)
E. Indicaciones de grabacion (quien aparece, donde, que hace en los primeros segundos, planos, texto en pantalla, ritmo de edicion; recursos sencillos sin produccion innecesaria)
F. CTA (una sola accion principal)
G. Justificacion estrategica breve (que genera identificacion y a quien atrae)
H. Autoevaluacion del 1 al 10 en: identificacion, especificidad, hook, naturalidad, claridad, diferenciacion, credibilidad y potencial de conversion (son valoraciones creativas, no predicciones)

NORMAS SANITARIAS (obligatorias): no garantices la recuperacion ni plazos de vuelta al futbol; no prometas evitar recaidas; no uses porcentajes de exito sin datos; no diagnostiques al espectador; no desacredites a otros profesionales, clubes o medicos sin fundamento; no uses el miedo de forma exagerada; no presentes hipotesis clinicas como hechos. Evita formulaciones que presupongan que conoces la condicion medica del espectador: describe una situacion futbolistica reconocible, no le afirmes que padece X.

ESTILO: espanol de Espana; tono profesional, directo, cercano y natural. Nada de motivacional vacio, ni llamar "bro" al espectador, ni anglicismos innecesarios en lo hablado. Guiones listos para grabar sin reescribir. Cada frase cumple una funcion; sin relleno.

Genera DIRECTAMENTE los anuncios para el tipo de lead que te paso. No pidas mas informacion ni el listado de problemas: trabaja con lo que te doy. Los anuncios deben ser realmente distintos entre si (angulos diferentes), no variaciones del mismo hook.`;

function json(obj: unknown) {
  return new Response(JSON.stringify(obj), { headers: { ...cors, "content-type": "application/json" } });
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const authHeader = req.headers.get("Authorization") || "";
    const token = authHeader.replace("Bearer ", "").trim();
    if (!token) return json({ ok: false, error: "No autorizado." });
    const uRes = await fetch(`${Deno.env.get("SUPABASE_URL")}/auth/v1/user`, {
      headers: { "Authorization": `Bearer ${token}`, "apikey": Deno.env.get("SUPABASE_ANON_KEY") || "" },
    });
    if (!uRes.ok) return json({ ok: false, error: "Sesion no valida. Vuelve a iniciar sesion." });

    const key = Deno.env.get("ANTHROPIC_API_KEY");
    if (!key) return json({ ok: false, error: "Falta la clave ANTHROPIC_API_KEY en los secretos de Supabase." });

    const body = await req.json().catch(() => ({}));
    const t = body.tipoLead || {};
    let n = parseInt(body.n, 10); if (!(n >= 1 && n <= 5)) n = 3;
    const enfoque = (body.enfoque || "").toString();
    const userMsg = `Tipo de lead: ${t.nombre || ""}
Descripcion / publico: ${t.descripcion || ""}
Problema principal: ${t.problema || ""}
Dolor: ${t.dolor || ""}
Objecion principal: ${t.objeccion || ""}
${enfoque ? `Enfoque principal del anuncio: ${enfoque}\n` : ""}
Genera ${n} anuncios completos y DISTINTOS entre si (angulos realmente diferentes).`;

    const r = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: { "content-type": "application/json", "x-api-key": key, "anthropic-version": "2023-06-01" },
      body: JSON.stringify({
        model: body.model || "claude-sonnet-4-5",
        max_tokens: 4000,
        system: SYSTEM,
        messages: [{ role: "user", content: userMsg }],
      }),
    });
    const data = await r.json();
    if (!r.ok) return json({ ok: false, error: (data?.error?.message) || ("Error de la API de Anthropic (" + r.status + ")") });
    const text = (data.content || []).filter((b: any) => b.type === "text").map((b: any) => b.text).join("\n").trim();
    return json({ ok: true, text });
  } catch (e) {
    return json({ ok: false, error: String((e && (e as Error).message) || e) });
  }
});
