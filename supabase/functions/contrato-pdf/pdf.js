// Dibuja el PDF del contrato firmado. Recibe pdf-lib desde fuera para poder probarlo también en el navegador.
const PROGRAMA = "Built From Health · Servicio 1a1 de recuperación y rendimiento de deportistas";
const METODO = { stripe: "Stripe", transferencia: "Transferencia bancaria", whop: "Whop (financiado)" };
const ENT = { "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&#39;": "'", "&nbsp;": " " };

// Texto legal: de terminos.html se guardan solo los <h3> y <p>
export function extraerTerminos(html) {
  return (html.match(/<(h3|p)>[\s\S]*?<\/\1>/g) || []).filter((x) => x.startsWith("<h3") || !/^<p>Consentimiento informado y contrato/.test(x)).join("\n");
}
function bloques(t) {
  return (t.match(/<(h3|p)>[\s\S]*?<\/\1>/g) || []).map((x) => ({
    titulo: x.startsWith("<h3"),
    texto: x.replace(/<[^>]+>/g, "").replace(/&[a-z#0-9]+;/g, (e) => ENT[e] || e).replace(/\s+/g, " ").trim(),
  }));
}
export async function sha256(x) {
  const b = await crypto.subtle.digest("SHA-256", typeof x === "string" ? new TextEncoder().encode(x) : x);
  return [...new Uint8Array(b)].map((n) => n.toString(16).padStart(2, "0")).join("");
}
const dia = (d) => { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(d || ""); return m ? m[3] + "/" + m[2] + "/" + m[1] : (d || "—"); };
const eur = (n) => { n = Number(n) || 0; return new Intl.NumberFormat("es-ES", { useGrouping: "always", minimumFractionDigits: n % 1 ? 2 : 0, maximumFractionDigits: 2 }).format(n) + " €"; };

export async function contratoPDF(lib, ct, logos = []) {
  const { PDFDocument, StandardFonts, rgb } = lib;
  const doc = await PDFDocument.create();
  const f = await doc.embedFont(StandardFonts.Helvetica), fb = await doc.embedFont(StandardFonts.HelveticaBold), mono = await doc.embedFont(StandardFonts.Courier);
  const okChars = new Set(f.getCharacterSet());
  // Las letras que la fuente no tiene se escriben sin su tilde; si tampoco existen, con "?"
  const lim = (s) => [...String(s ?? "").normalize("NFC").replace(/\s/g, " ").replace(/[łŁđĐı]/g, (c) => ({ ł: "l", Ł: "L", đ: "d", Đ: "D", ı: "i" })[c])].map((c) => okChars.has(c.codePointAt(0)) ? c : ([...c.normalize("NFD")].filter((x) => okChars.has(x.codePointAt(0)) && !/\p{M}/u.test(x)).join("") || "?")).join("");
  const NEGRO = rgb(.043, .051, .063), GRIS = rgb(.36, .388, .427), LIN = rgb(.867, .878, .894), AZUL = rgb(0, .475, .69), BLANCO = rgb(.953, .961, .969);
  const W = 595.28, HH = 841.89, M = 56, A = W - 2 * M, PIE = 64;
  let p, y;
  const pagina = () => { p = doc.addPage([W, HH]); y = HH - M; };
  const hueco = (h) => { if (y - h < PIE) pagina(); };
  const partir = (s, font, t, ancho) => {
    const out = []; let l = "";
    for (let w of lim(s).split(" ")) {
      while (font.widthOfTextAtSize(w, t) > ancho) { let n = w.length - 1; while (n > 1 && font.widthOfTextAtSize(w.slice(0, n), t) > ancho) n--; if (l) { out.push(l); l = ""; } out.push(w.slice(0, n)); w = w.slice(n); }
      const x = l ? l + " " + w : w;
      if (font.widthOfTextAtSize(x, t) > ancho) { out.push(l); l = w; } else l = x;
    }
    if (l) out.push(l); return out;
  };
  const texto = (s, o = {}) => {
    const t = o.t || 10, font = o.font || f, x = o.x || M, alto = t * 1.5;
    for (const l of partir(s, font, t, o.ancho || (W - M - x))) { hueco(alto); y -= alto; p.drawText(l, { x, y: y + t * .3, size: t, font, color: o.color || NEGRO }); }
  };
  const seccion = (s) => { hueco(70); y -= 17; texto(s, { t: 14, font: fb }); y -= 5; p.drawLine({ start: { x: M, y }, end: { x: W - M, y }, thickness: .7, color: LIN }); y -= 5; };
  const dato = (k, v, font = f, t = 10) => {
    const ls = partir(v || "—", font, t, A - 150); hueco(ls.length * 15 + 6);
    y -= 15; p.drawText(lim(k), { x: M, y: y + 3, size: 9.5, font: f, color: GRIS });
    ls.forEach((l, i) => { if (i) y -= 15; p.drawText(l, { x: M + 150, y: y + 3, size: t, font, color: NEGRO }); }); y -= 2;
  };

  pagina();
  p.drawRectangle({ x: 0, y: HH - 150, width: W, height: 150, color: rgb(0, 0, 0) });
  let x = M;
  for (const [i, png] of logos.entries()) { if (!png) continue; const im = await doc.embedPng(png), h = i ? 25 : 46; p.drawImage(im, { x, y: HH - 44 - h / 2 - 4, height: h, width: h * im.width / im.height }); x += h * im.width / im.height + 8; }
  p.drawText("Contrato de prestación de servicios", { x: M, y: HH - 106, size: 21, font: fb, color: BLANCO });
  p.drawText("Firmado electrónicamente el " + fechaHora(ct.acepta_fecha), { x: M, y: HH - 126, size: 10, font: f, color: rgb(.545, .573, .612) });
  y = HH - 156;

  seccion("Datos del cliente");
  dato("Nombre y apellidos", ct.nombre_firma, fb); dato("DNI / pasaporte", ct.dni); dato("Fecha de nacimiento", dia(ct.fecha_nac));
  dato("Lugar de residencia", ct.residencia); dato("Email", ct.email); dato("Teléfono", ct.telefono);

  const frac = ct.modo_pago === "fraccionado";
  seccion("Servicio contratado");
  dato("Programa", PROGRAMA); dato("Tipo de servicio", ct.tipo_servicio);
  dato("Duración", ct.duracion_meses ? ct.duracion_meses + (ct.duracion_meses === 1 ? " mes" : " meses") : "Mes a mes, sin permanencia");
  dato("Precio", frac ? eur(ct.importe) + " al mes" : eur(ct.importe) + " en total", fb);
  dato("Forma de pago", METODO[ct.metodo] || ct.metodo);

  seccion("Lo que ha aceptado");
  for (const [v, s] of [[ct.acepta_contrato, "He leído y acepto los términos y condiciones del servicio"], [ct.acepta_consentimiento, "Acepto el consentimiento informado"], [ct.acepta_datos, "Acepto el tratamiento de datos conforme al RGPD"], [ct.acepta_imagenes, "Autorizo el uso de imágenes y vídeos con fines de promoción durante el programa (opcional, revocable)"]]) {
    hueco(34); const y0 = y; texto(s, { ancho: A - 90 }); const y1 = y; p.drawText(v ? "SÍ" : "NO", { x: W - M - (v ? 14 : 18), y: y0 - 12, size: 10, font: fb, color: v ? AZUL : GRIS }); y = y1 - 3;
  }

  seccion("Registro de la firma");
  dato("Firmado por", ct.nombre_firma + " · " + ct.dni); dato("Fecha y hora", fechaHora(ct.acepta_fecha) + " (hora de España)"); dato("Dirección IP", ct.acepta_ip);
  dato("Nº de contrato", ct.id, mono, 9); dato("Huella del texto legal", await sha256(ct.terminos_texto), mono, 8);
  y -= 6;
  texto("El cliente rellenó sus datos, marcó las casillas indicadas y confirmó la aceptación desde su enlace personal. El texto íntegro que aceptó va a continuación.", { t: 9, color: GRIS });

  pagina();
  texto("Términos y condiciones del servicio", { t: 18, font: fb }); y -= 2;
  texto("Consentimiento informado y contrato de prestación de servicios", { color: GRIS });
  for (const b of bloques(ct.terminos_texto)) { if (b.titulo) { hueco(56); y -= 12; texto(b.texto, { t: 11, font: fb }); y -= 1; } else { texto(b.texto, { t: 9.5 }); y -= 3; } }

  const ps = doc.getPages();
  ps.forEach((q, i) => { const n = (i + 1) + " / " + ps.length; q.drawText("Built From Health · Contrato " + ct.id, { x: M, y: 34, size: 7.5, font: f, color: GRIS }); q.drawText(n, { x: W - M - f.widthOfTextAtSize(n, 7.5), y: 34, size: 7.5, font: f, color: GRIS }); });
  doc.setTitle("Contrato de prestación de servicios · " + ct.nombre_firma); doc.setAuthor("Built From Health"); doc.setLanguage("es-ES");
  return await doc.save();
}
function fechaHora(d) { return new Intl.DateTimeFormat("es-ES", { timeZone: "Europe/Madrid", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit" }).format(new Date(d)).replace(",", " a las"); }
