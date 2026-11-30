/**
 * Importar facturas/estados de cuenta (PayPal, Stripe, Google Play, o
 * facturas sueltas de proveedores como Supabase/Railway/Google Ads) para
 * pre-llenar las secciones 3 (Ingresos) y 4 (Gastos) del Form 1065.
 *
 * Todo ocurre en el navegador — los archivos nunca se suben a ningún
 * servidor. La clasificación es heurística (encabezados de CSV conocidos,
 * o palabras clave + montos en el texto de un PDF vía pdf.js) y el
 * resultado SIEMPRE se muestra para revisión/edición antes de aplicarse —
 * nunca se escribe directo al formulario, porque una mala clasificación
 * aquí afectaría números reales de una declaración de impuestos.
 */

const PDFJS_WORKER_URL = "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js";

export const EXPENSE_CATEGORY_LABELS = {
  advertising: "Publicidad",
  software: "Software / hosting / dominios",
  professionalServices: "Servicios profesionales",
  bankCharges: "Cargos bancarios",
  taxesLicenses: "Impuestos y licencias",
  rent: "Alquiler",
  other: "Otro gasto (Línea 21)",
};

// Más específico primero — la primera coincidencia gana.
const VENDOR_KEYWORDS = [
  [/google\s*ads|facebook\s*ads|meta\s*ads|instagram\s*ads|linkedin\s*ads|tiktok\s*ads/i, "advertising"],
  [/\bdoola\b|registered agent|wyoming secretary of state|annual report fee|northwest registered agent/i, "taxesLicenses"],
  [/\bwise\b|\bmercury\b|bank fee|wire fee|monthly maintenance fee/i, "bankCharges"],
  [
    /supabase|railway|cloudflare|\bgithub\b|\bvercel\b|netlify|godaddy|namecheap|digitalocean|amazon web services|\baws\b|google cloud|openai|anthropic|\bfigma\b|\bcanva\b|\badobe\b|dominio|hosting/i,
    "software",
  ],
];

function guessExpenseCategory(text) {
  for (const [re, cat] of VENDOR_KEYWORDS) {
    if (re.test(text)) return cat;
  }
  return null;
}

function round2(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}

function num(v) {
  if (v == null) return 0;
  const n = parseFloat(String(v).replace(/[^0-9.-]/g, ""));
  return Number.isFinite(n) ? n : 0;
}

// ---------------------------------------------------------------------------
// CSV: parser genérico + detectores por proveedor
// ---------------------------------------------------------------------------

/** Parser RFC4180-ish: maneja campos entre comillas con comas/comillas/saltos de línea. */
export function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = "";
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else inQuotes = false;
      } else field += c;
    } else if (c === '"') {
      inQuotes = true;
    } else if (c === ",") {
      row.push(field);
      field = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(field);
      field = "";
      if (row.length > 1 || row[0] !== "") rows.push(row);
      row = [];
    } else {
      field += c;
    }
  }
  if (field !== "" || row.length) {
    row.push(field);
    rows.push(row);
  }
  if (!rows.length) return { headers: [], rows: [] };
  const headers = rows[0].map((h) => h.trim());
  const dataRows = rows.slice(1).map((r) => {
    const obj = {};
    headers.forEach((h, idx) => (obj[h] = (r[idx] ?? "").trim()));
    return obj;
  });
  return { headers, rows: dataRows };
}

function hasHeaders(headers, names) {
  const lower = headers.map((h) => h.toLowerCase());
  return names.every((n) => lower.includes(n.toLowerCase()));
}

function findHeader(headers, re) {
  return headers.find((h) => re.test(h)) || null;
}

function classifyPaypalCsv(headers, rows) {
  if (!hasHeaders(headers, ["Gross", "Fee", "Type", "Status"])) return null;
  let gross = 0,
    fee = 0,
    refunds = 0,
    matched = 0;
  for (const r of rows) {
    const status = (r["Status"] || "").toLowerCase();
    if (status && status !== "completed") continue;
    const type = (r["Type"] || "").toLowerCase();
    const g = num(r["Gross"]);
    fee += Math.abs(num(r["Fee"]));
    if (type.includes("refund") || g < 0) refunds += Math.abs(g);
    else if (g > 0) gross += g;
    matched++;
  }
  return {
    source: "PayPal",
    grossSales: round2(gross),
    commission: round2(fee),
    refunds: round2(refunds),
    matchedRows: matched,
    confidence: "alta",
    note: `Detectado como reporte de actividad de PayPal (encabezados Gross/Fee/Type/Status) — ${matched} filas completadas.`,
  };
}

function classifyStripeCsv(headers, rows) {
  if (!hasHeaders(headers, ["Amount", "Fee"]) || !findHeader(headers, /created/i)) return null;
  const statusHeader = findHeader(headers, /^status$/i);
  const refundHeader = findHeader(headers, /amount refunded/i);
  let gross = 0,
    fee = 0,
    refunds = 0,
    matched = 0;
  for (const r of rows) {
    const status = statusHeader ? (r[statusHeader] || "").toLowerCase() : "";
    if (statusHeader && status && !["paid", "succeeded"].includes(status)) continue;
    gross += num(r["Amount"]);
    fee += Math.abs(num(r["Fee"]));
    if (refundHeader) refunds += Math.abs(num(r[refundHeader]));
    matched++;
  }
  return {
    source: "Stripe",
    grossSales: round2(gross),
    commission: round2(fee),
    refunds: round2(refunds),
    matchedRows: matched,
    confidence: "alta",
    note: `Detectado como reporte de pagos de Stripe (encabezados Amount/Fee/Created) — ${matched} filas.`,
  };
}

function classifyGooglePlayCsv(headers, rows) {
  const amountHeader = findHeader(headers, /amount.*merchant|order charged amount/i);
  const feeHeader = findHeader(headers, /google fee|service fee/i);
  if (!amountHeader && !feeHeader) return null;
  const statusHeader = findHeader(headers, /financial status/i);
  let gross = 0,
    fee = 0,
    refunds = 0,
    matched = 0;
  for (const r of rows) {
    const status = statusHeader ? (r[statusHeader] || "").toLowerCase() : "";
    const amt = amountHeader ? num(r[amountHeader]) : 0;
    if (status.includes("refund") || amt < 0) refunds += Math.abs(amt);
    else gross += amt;
    if (feeHeader) fee += Math.abs(num(r[feeHeader]));
    matched++;
  }
  return {
    source: "Google Play",
    grossSales: round2(gross),
    commission: round2(fee),
    refunds: round2(refunds),
    matchedRows: matched,
    confidence: "media",
    note: "El formato de reportes de Google Play Console varía bastante entre tipos de reporte — revisa estos números con cuidado antes de aplicar.",
  };
}

function classifyGenericIncomeCsv(headers, rows) {
  const amountHeader = findHeader(headers, /amount|total|gross/i);
  if (!amountHeader) return null;
  const feeHeader = findHeader(headers, /fee|commission/i);
  const refundHeader = findHeader(headers, /refund/i);
  let gross = 0,
    fee = 0,
    refunds = 0;
  for (const r of rows) {
    const amt = num(r[amountHeader]);
    if (amt >= 0) gross += amt;
    else refunds += Math.abs(amt);
    if (feeHeader) fee += Math.abs(num(r[feeHeader]));
    if (refundHeader) refunds += Math.abs(num(r[refundHeader]));
  }
  return {
    source: null,
    grossSales: round2(gross),
    commission: round2(fee),
    refunds: round2(refunds),
    matchedRows: rows.length,
    confidence: "baja",
    note: 'No reconocí el formato exacto de este CSV — sumé columnas con nombre parecido a "amount"/"fee"/"refund". Revisa bien antes de aplicar, o desmárcalo si no es un reporte de ingresos.',
  };
}

export function classifyIncomeCsv(headers, rows) {
  return (
    classifyPaypalCsv(headers, rows) ||
    classifyStripeCsv(headers, rows) ||
    classifyGooglePlayCsv(headers, rows) ||
    classifyGenericIncomeCsv(headers, rows)
  );
}

// ---------------------------------------------------------------------------
// PDF: extracción de texto (pdf.js) + clasificación de facturas de proveedores
// ---------------------------------------------------------------------------

function ensurePdfJsWorker() {
  if (window.pdfjsLib && !window.pdfjsLib.GlobalWorkerOptions.workerSrc) {
    window.pdfjsLib.GlobalWorkerOptions.workerSrc = PDFJS_WORKER_URL;
  }
}

export async function extractPdfText(bytes) {
  if (!window.pdfjsLib) {
    throw new Error("pdf.js no está cargado (revisa el script de admin.html).");
  }
  ensurePdfJsWorker();
  const pdf = await window.pdfjsLib.getDocument({ data: bytes }).promise;
  let text = "";
  for (let i = 1; i <= pdf.numPages; i++) {
    const page = await pdf.getPage(i);
    const content = await page.getTextContent();
    // pdf.js no incluye saltos de línea reales en los items — hay que
    // inferirlos por el cambio de coordenada Y entre items consecutivos,
    // si no todo el texto de la página queda en una sola línea gigante.
    let lastY = null;
    for (const item of content.items) {
      const y = item.transform ? item.transform[5] : null;
      if (lastY !== null && y !== null && Math.abs(y - lastY) > 1) text += "\n";
      else if (lastY !== null) text += " ";
      text += item.str;
      lastY = y;
    }
    text += "\n";
  }
  return text;
}

export function classifyInvoiceText(text, filename) {
  const category = guessExpenseCategory(text) || guessExpenseCategory(filename);

  const firstLines = text
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(0, 5);
  const vendor = firstLines[0] || filename.replace(/\.[^.]+$/, "");

  const amounts = [];
  const amountRe = /\$\s?([\d,]+\.\d{2})/g;
  let m;
  while ((m = amountRe.exec(text))) amounts.push(parseFloat(m[1].replace(/,/g, "")));

  const totalMatch = text.match(/\btotal\b[^$\n]{0,20}\$\s?([\d,]+\.\d{2})/i);
  const amount = totalMatch ? parseFloat(totalMatch[1].replace(/,/g, "")) : amounts.length ? Math.max(...amounts) : 0;

  return {
    vendor,
    category,
    amount: round2(amount),
    confidence: category && totalMatch ? "media" : "baja",
    note: category
      ? `Detecté "${vendor}" como posible proveedor de "${EXPENSE_CATEGORY_LABELS[category]}". Revisa el monto antes de aplicar.`
      : "No reconocí el proveedor por nombre — revisa y elige la categoría manualmente.",
  };
}

// ---------------------------------------------------------------------------
// Orquestador
// ---------------------------------------------------------------------------

function randomId() {
  return "f" + Math.random().toString(36).slice(2, 10);
}

/** @param {FileList|File[]} fileList */
export async function processFiles(fileList) {
  const results = [];
  for (const file of Array.from(fileList)) {
    const isCsv = /\.csv$/i.test(file.name) || file.type === "text/csv";
    const isPdf = /\.pdf$/i.test(file.name) || file.type === "application/pdf";
    try {
      if (isCsv) {
        const text = await file.text();
        const { headers, rows } = parseCsv(text);
        const result = classifyIncomeCsv(headers, rows);
        if (!result) {
          results.push({
            id: randomId(),
            filename: file.name,
            kind: "unknown",
            note: "No reconocí este CSV como un reporte de ingresos (no encontré columnas de monto). Revísalo manualmente.",
          });
        } else {
          results.push({ id: randomId(), filename: file.name, kind: "income", ...result });
        }
      } else if (isPdf) {
        const bytes = await file.arrayBuffer();
        const text = await extractPdfText(bytes);
        const result = classifyInvoiceText(text, file.name);
        results.push({ id: randomId(), filename: file.name, kind: "expense", ...result });
      } else {
        results.push({
          id: randomId(),
          filename: file.name,
          kind: "unknown",
          note: "Formato no soportado — sube un .csv (reporte de ingresos) o un .pdf (factura de proveedor).",
        });
      }
    } catch (e) {
      results.push({ id: randomId(), filename: file.name, kind: "error", note: "Error leyendo el archivo: " + e.message });
    }
  }
  return results;
}
