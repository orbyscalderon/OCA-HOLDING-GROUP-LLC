/**
 * OCA Holding Group LLC — Generador de Form 1065 + Schedule K-1 (panel admin)
 * ---------------------------------------------------------------------------
 * El cálculo y el relleno del PDF ocurren 100% en el navegador — nunca se
 * manda ningún dato del contribuyente a Supabase ni al backend. La única
 * llamada al backend que existe en este módulo es la descarga automática de
 * los PDF EN BLANCO del IRS (ver handleAutoDownloadClick / backend
 * /api/admin/irs-forms/{form_name}), que es un simple proxy porque irs.gov
 * no manda cabeceras CORS — ese PDF no lleva ningún dato nuestro, es el mismo
 * archivo que descarga cualquier persona desde irs.gov. La pestaña vive
 * detrás del mismo gate de staff que el resto de admin.html.
 *
 * Ver SPEC-generador-1065.md (en el repo, sección por sección) para el
 * detalle completo de reglas/validaciones que este archivo implementa.
 */
import * as calc from "./f1065-calc.js";
import { discoverFields, downloadDiscoveredFieldsAsJson } from "./f1065-discover.js";
import { fillPdf, downloadPdf, FieldMapMismatchError } from "./f1065-fill.js";
import { openSummaryInNewTab } from "./f1065-summary.js";

async function getAuthHeaders() {
  if (!window.supabase || !window.OCA_SUPABASE_URL) return {};
  if (!window.__ocaSupabaseClient) {
    window.__ocaSupabaseClient = window.supabase.createClient(window.OCA_SUPABASE_URL, window.OCA_SUPABASE_ANON_KEY);
  }
  const { data } = await window.__ocaSupabaseClient.auth.getSession();
  return data && data.session ? { Authorization: "Bearer " + data.session.access_token } : {};
}

const DEFAULT_PARTNERS = [
  { id: "p1", fullName: "Orbys Calderon", profitPct: 80, lossPct: 80, capitalPct: 80 },
  { id: "p2", fullName: "Eddy Nelson Brito", profitPct: 10, lossPct: 10, capitalPct: 10 },
  { id: "p3", fullName: "Abelina Burgos Gil", profitPct: 10, lossPct: 10, capitalPct: 10 },
];

const DEFAULT_INCOME_SOURCES = ["PayPal", "Stripe", "Google Play"];

let otherIncomeRowCount = 0;
let otherExpenseRowCount = 0;
let lastCalcState = null;
let lastCalcResult = null;
let autoDownloaded1065 = null;
let autoDownloadedK1 = null;

function el(id) {
  return document.getElementById(id);
}

function escapeHtml(str) {
  const div = document.createElement("div");
  div.textContent = str == null ? "" : String(str);
  return div.innerHTML;
}

function money(n, currency = "USD") {
  try {
    return new Intl.NumberFormat("es-US", { style: "currency", currency }).format(n);
  } catch (e) {
    return "$" + Number(n).toFixed(2);
  }
}

// ---------------------------------------------------------------------------
// Render inicial: socios e ingresos fijos (PayPal/Stripe/Google Play)
// ---------------------------------------------------------------------------

function renderPartnerRow(partner) {
  return `
  <div class="rounded-xl border border-slate-200 p-4" data-partner-row="${partner.id}">
    <div class="grid grid-cols-1 sm:grid-cols-3 gap-3 mb-3">
      <div>
        <label class="block text-xs font-medium text-navy mb-1">Nombre completo</label>
        <input type="text" data-field="fullName" value="${escapeHtml(partner.fullName)}" class="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-gold">
      </div>
      <div>
        <label class="block text-xs font-medium text-navy mb-1">TIN (000-00-0000 si no tiene)</label>
        <input type="text" data-field="tin" value="000-00-0000" class="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-gold">
      </div>
      <div>
        <label class="block text-xs font-medium text-navy mb-1">Tipo de miembro</label>
        <select data-field="memberType" class="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-gold">
          <option value="LLC member-manager" selected>LLC member-manager</option>
          <option value="Limited partner or other LLC member">Limited partner or other LLC member</option>
        </select>
      </div>
    </div>
    <div class="grid grid-cols-1 sm:grid-cols-2 gap-3 mb-3">
      <div>
        <label class="block text-xs font-medium text-navy mb-1">Dirección completa</label>
        <input type="text" data-field="address" placeholder="Calle, ciudad, código postal" class="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-gold">
      </div>
      <div>
        <label class="block text-xs font-medium text-navy mb-1">País</label>
        <input type="text" data-field="country" value="República Dominicana" class="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-gold">
      </div>
    </div>
    <div class="grid grid-cols-2 sm:grid-cols-5 gap-3 mb-3">
      <div>
        <label class="block text-xs font-medium text-navy mb-1">% ganancias</label>
        <input type="number" data-field="profitPct" value="${partner.profitPct}" min="0" max="100" step="0.01" class="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-gold">
      </div>
      <div>
        <label class="block text-xs font-medium text-navy mb-1">% pérdidas</label>
        <input type="number" data-field="lossPct" value="${partner.lossPct}" min="0" max="100" step="0.01" class="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-gold">
      </div>
      <div>
        <label class="block text-xs font-medium text-navy mb-1">% capital</label>
        <input type="number" data-field="capitalPct" value="${partner.capitalPct}" min="0" max="100" step="0.01" class="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-gold">
      </div>
      <div>
        <label class="block text-xs font-medium text-navy mb-1">Aporte capital (USD)</label>
        <input type="number" data-field="capitalContributed" value="0" min="0" step="0.01" class="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-gold">
      </div>
      <div>
        <label class="block text-xs font-medium text-navy mb-1">Retiros/distribuciones (USD)</label>
        <input type="number" data-field="withdrawals" value="0" min="0" step="0.01" class="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-gold">
      </div>
    </div>
    <label class="flex items-center gap-2 text-sm text-slate-700">
      <input type="checkbox" data-field="foreign" checked class="rounded border-slate-300">
      Socio extranjero (Foreign partner)
    </label>
  </div>`;
}

function renderIncomeRow({ label, removable }) {
  const rowId = removable ? `other-income-${++otherIncomeRowCount}` : label.toLowerCase().replace(/\s+/g, "-");
  return `
  <div class="grid grid-cols-1 sm:grid-cols-5 gap-2 items-end" data-income-row="${rowId}">
    <div class="sm:col-span-2">
      <label class="block text-xs font-medium text-navy mb-1">Fuente</label>
      ${
        removable
          ? `<input type="text" data-field="label" placeholder="Nombre de la fuente" class="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-gold">`
          : `<input type="text" data-field="label" value="${escapeHtml(label)}" readonly class="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-500">`
      }
    </div>
    <div>
      <label class="block text-xs font-medium text-navy mb-1">Ventas brutas</label>
      <input type="number" data-field="grossSales" value="0" min="0" step="0.01" class="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-gold">
    </div>
    <div>
      <label class="block text-xs font-medium text-navy mb-1">Comisión</label>
      <input type="number" data-field="commission" value="0" min="0" step="0.01" class="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-gold">
    </div>
    <div class="flex gap-2">
      <div class="flex-1">
        <label class="block text-xs font-medium text-navy mb-1">Reembolsos</label>
        <input type="number" data-field="refunds" value="0" min="0" step="0.01" class="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-gold">
      </div>
      ${removable ? `<button type="button" data-remove-income-row class="text-red-600 text-xs font-semibold pb-2">✕</button>` : ""}
    </div>
  </div>`;
}

function renderOtherExpenseRow() {
  const rowId = `other-expense-${++otherExpenseRowCount}`;
  return `
  <div class="flex gap-2 items-end" data-expense-row="${rowId}">
    <div class="flex-1">
      <label class="block text-xs font-medium text-navy mb-1">Concepto</label>
      <input type="text" data-field="concept" placeholder="Concepto del gasto" class="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-gold">
    </div>
    <div class="w-40">
      <label class="block text-xs font-medium text-navy mb-1">Monto (USD)</label>
      <input type="number" data-field="amount" value="0" min="0" step="0.01" class="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-gold">
    </div>
    <button type="button" data-remove-expense-row class="text-red-600 text-xs font-semibold pb-2">✕</button>
  </div>`;
}

function initStaticRows() {
  el("f1065-partners-list").innerHTML = DEFAULT_PARTNERS.map(renderPartnerRow).join("");

  el("f1065-income-list").innerHTML = DEFAULT_INCOME_SOURCES.map((label) => renderIncomeRow({ label, removable: false })).join("");

  el("f1065-income-add").addEventListener("click", () => {
    el("f1065-income-list").insertAdjacentHTML("beforeend", renderIncomeRow({ label: "", removable: true }));
    wireRemoveButtons();
  });

  el("f1065-expense-other-add").addEventListener("click", () => {
    el("f1065-expense-other-list").insertAdjacentHTML("beforeend", renderOtherExpenseRow());
    wireRemoveButtons();
  });

  wireRemoveButtons();
}

function wireRemoveButtons() {
  document.querySelectorAll("[data-remove-income-row]").forEach((btn) => {
    btn.onclick = () => btn.closest("[data-income-row]").remove();
  });
  document.querySelectorAll("[data-remove-expense-row]").forEach((btn) => {
    btn.onclick = () => btn.closest("[data-expense-row]").remove();
  });
}

// ---------------------------------------------------------------------------
// Leer el estado completo del formulario
// ---------------------------------------------------------------------------

function readState() {
  const llc = {
    name: el("f1065-llc-name").value.trim(),
    ein: el("f1065-llc-ein").value.trim(),
    address: el("f1065-llc-address").value.trim(),
    startDate: el("f1065-llc-start-date").value,
    fiscalYear: el("f1065-llc-fiscal-year").value.trim(),
    activity: el("f1065-llc-activity").value.trim(),
    product: el("f1065-llc-product").value.trim(),
    naics: el("f1065-llc-naics").value.trim(),
    totalAssets: parseFloat(el("f1065-llc-total-assets").value) || 0,
    initialReturn: el("f1065-llc-initial-return").checked,
    finalReturn: el("f1065-llc-final-return").checked,
  };
  const k1DeliveredOnTime = el("f1065-k1-on-time").checked;

  const partners = Array.from(document.querySelectorAll("[data-partner-row]")).map((row) => {
    const field = (name) => row.querySelector(`[data-field="${name}"]`);
    return {
      id: row.getAttribute("data-partner-row"),
      fullName: field("fullName").value.trim(),
      tin: field("tin").value.trim(),
      address: field("address").value.trim(),
      country: field("country").value.trim(),
      memberType: field("memberType").value,
      foreign: field("foreign").checked,
      profitPct: parseFloat(field("profitPct").value) || 0,
      lossPct: parseFloat(field("lossPct").value) || 0,
      capitalPct: parseFloat(field("capitalPct").value) || 0,
      capitalContributed: parseFloat(field("capitalContributed").value) || 0,
      withdrawals: parseFloat(field("withdrawals").value) || 0,
    };
  });

  const incomeSources = Array.from(document.querySelectorAll("[data-income-row]")).map((row) => {
    const field = (name) => row.querySelector(`[data-field="${name}"]`);
    return {
      label: field("label").value.trim() || "Otros",
      grossSales: parseFloat(field("grossSales").value) || 0,
      commission: parseFloat(field("commission").value) || 0,
      refunds: parseFloat(field("refunds").value) || 0,
    };
  });

  const otherExpenses = Array.from(document.querySelectorAll("[data-expense-row]")).map((row) => {
    const field = (name) => row.querySelector(`[data-field="${name}"]`);
    return { concept: field("concept").value.trim() || "Otro gasto", amount: parseFloat(field("amount").value) || 0 };
  });

  const expenses = {
    advertising: parseFloat(el("f1065-exp-advertising").value) || 0,
    software: parseFloat(el("f1065-exp-software").value) || 0,
    professionalServices: parseFloat(el("f1065-exp-professional").value) || 0,
    bankCharges: parseFloat(el("f1065-exp-bank").value) || 0,
    taxesLicenses: parseFloat(el("f1065-exp-taxes").value) || 0,
    rent: parseFloat(el("f1065-exp-rent").value) || 0,
    salaries: parseFloat(el("f1065-exp-salaries").value) || 0,
    guaranteedPayments: parseFloat(el("f1065-exp-guaranteed").value) || 0,
    other: otherExpenses,
  };

  const balance = {
    cashBegin: parseFloat(el("f1065-cash-begin").value) || 0,
    cashEnd: parseFloat(el("f1065-cash-end").value) || 0,
    debtsEnd: parseFloat(el("f1065-debts-end").value) || 0,
  };

  return { llc, k1DeliveredOnTime, partners, incomeSources, expenses, balance };
}

// ---------------------------------------------------------------------------
// Validaciones (spec sección 8)
// ---------------------------------------------------------------------------

function validateState(state) {
  const errors = [];

  if (!state.llc.name) errors.push("Falta el nombre de la LLC.");
  if (!/^\d{2}-\d{7}$/.test(state.llc.ein)) errors.push('El EIN debe tener el formato XX-XXXXXXX (ej. 12-3456789).');
  if (!state.llc.startDate) errors.push("Falta la fecha de inicio del negocio (Item E).");

  for (const key of ["profitPct", "lossPct", "capitalPct"]) {
    const total = state.partners.reduce((sum, p) => sum + (p[key] || 0), 0);
    if (Math.round(total * 100) / 100 !== 100) {
      const label = { profitPct: "% de ganancias", lossPct: "% de pérdidas", capitalPct: "% de capital" }[key];
      errors.push(`La suma de ${label} de los socios es ${total}%, debe ser exactamente 100%.`);
    }
  }

  state.partners.forEach((p) => {
    if (!p.fullName) errors.push("Hay un socio sin nombre.");
  });

  return errors;
}

function renderPartnerPctWarning(state) {
  const box = el("f1065-partners-pct-warning");
  const errors = [];
  for (const key of ["profitPct", "lossPct", "capitalPct"]) {
    const total = state.partners.reduce((sum, p) => sum + (p[key] || 0), 0);
    if (Math.round(total * 100) / 100 !== 100) {
      const label = { profitPct: "ganancias", lossPct: "pérdidas", capitalPct: "capital" }[key];
      errors.push(`${label}: suma ${total}% (debe ser 100%)`);
    }
  }
  if (errors.length) {
    box.textContent = "⚠️ " + errors.join(" · ");
    box.classList.remove("hidden");
  } else {
    box.classList.add("hidden");
  }
}

// ---------------------------------------------------------------------------
// Calcular + mostrar resultados
// ---------------------------------------------------------------------------

function runCalculation() {
  const state = readState();
  renderPartnerPctWarning(state);

  const errors = validateState(state);
  const errorBox = el("f1065-validation-errors");
  if (errors.length) {
    errorBox.innerHTML = "<strong>No se puede calcular todavía:</strong><ul class='list-disc pl-5 mt-2'>" + errors.map((e) => `<li>${escapeHtml(e)}</li>`).join("") + "</ul>";
    errorBox.classList.remove("hidden");
    el("f1065-results").classList.add("hidden");
    el("f1065-summary-button").disabled = true;
    el("f1065-fill-button").disabled = true;
    return;
  }
  errorBox.classList.add("hidden");

  const result = calc.computeAll({
    incomeSources: state.incomeSources,
    expenses: state.expenses,
    partners: state.partners,
    totalAssets: state.llc.totalAssets,
    k1DeliveredOnTime: state.k1DeliveredOnTime,
  });

  lastCalcState = state;
  lastCalcResult = result;

  el("f1065-result-income").textContent = money(result.deductions.totalIncome);
  el("f1065-result-deductions").textContent = money(result.deductions.totalDeductions);
  el("f1065-result-ordinary").textContent = money(result.deductions.ordinaryIncome);

  const banner = el("f1065-schedule-b-banner");
  if (result.smallPartnershipException) {
    banner.className = "rounded-lg border border-green-200 bg-green-50 p-4 text-sm text-green-800 mb-6";
    banner.textContent = "Schedule B, pregunta 4: SÍ — califica como sociedad pequeña. No hace falta llenar Schedules L, M-1, M-2 ni el Item F de activos.";
  } else {
    banner.className = "rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm text-amber-800 mb-6";
    banner.textContent = "Schedule B, pregunta 4: NO — hay que llenar Schedules L, M-1 y M-2, y revisar si aplican K-2/K-3 (ingresos ≥ $250,000 o activos ≥ $1,000,000, o K-1 fuera de plazo).";
  }

  el("f1065-other-deductions-table").innerHTML =
    result.deductions.otherDeductionsDetail.map((d) => `<tr><td>${escapeHtml(d.concept)}</td><td>${money(d.amount)}</td></tr>`).join("") ||
    `<tr><td colspan="2" class="text-slate-400">— sin gastos de esta categoría —</td></tr>`;

  el("f1065-partners-table").innerHTML = state.partners
    .map((p) => {
      const box1 = result.box1ByPartnerId[p.id] ?? 0;
      const cap = result.capitalAccounts[p.id] || {};
      const warn = cap.endingCapital < 0 ? ' <span class="text-red-600 font-semibold">(negativo)</span>' : "";
      return `<tr><td>${escapeHtml(p.fullName)}</td><td>${p.profitPct}%</td><td>${money(box1)}</td><td>${money(p.withdrawals)}</td><td>${money(cap.endingCapital ?? 0)}${warn}</td></tr>`;
    })
    .join("");

  el("f1065-results").classList.remove("hidden");
  el("f1065-summary-button").disabled = false;
  el("f1065-fill-button").disabled = false;
}

// ---------------------------------------------------------------------------
// PDFs: descubrir campos + rellenar
// ---------------------------------------------------------------------------

async function readFileAsArrayBuffer(fileInput) {
  const file = fileInput.files?.[0];
  if (!file) return null;
  return await file.arrayBuffer();
}

/** Prefiere el PDF subido a mano; si no hay ninguno, usa el descargado automáticamente de irs.gov. */
async function getPdfBytes(fileInput, autoBytes) {
  return (await readFileAsArrayBuffer(fileInput)) ?? autoBytes;
}

async function handleAutoDownloadClick() {
  const status = el("f1065-auto-download-status");
  const button = el("f1065-auto-download-button");
  button.disabled = true;
  status.classList.remove("hidden", "text-red-600");
  status.textContent = "Descargando f1065.pdf y f1065sk1.pdf desde irs.gov…";

  try {
    const apiBase = window.OCA_API_BASE_URL || "";
    const headers = await getAuthHeaders();
    if (!headers.Authorization) throw new Error("Sesión no encontrada — vuelve a iniciar sesión.");

    const [resp1065, respK1] = await Promise.all([
      fetch(`${apiBase}/api/admin/irs-forms/f1065`, { headers }),
      fetch(`${apiBase}/api/admin/irs-forms/f1065sk1`, { headers }),
    ]);
    if (!resp1065.ok) throw new Error(`No se pudo descargar f1065.pdf (código ${resp1065.status}).`);
    if (!respK1.ok) throw new Error(`No se pudo descargar f1065sk1.pdf (código ${respK1.status}).`);

    autoDownloaded1065 = await resp1065.arrayBuffer();
    autoDownloadedK1 = await respK1.arrayBuffer();

    status.textContent =
      `Listo — f1065.pdf (${(autoDownloaded1065.byteLength / 1024).toFixed(0)} KB) y ` +
      `f1065sk1.pdf (${(autoDownloadedK1.byteLength / 1024).toFixed(0)} KB) descargados. ` +
      `Ya puedes usar "Descubrir campos" o "Rellenar y descargar PDFs" sin subir nada a mano.`;
  } catch (err) {
    status.classList.add("text-red-600");
    status.textContent =
      "Error: " + err.message + " — puedes descargar los PDF tú mismo de irs.gov/forms-instructions y subirlos abajo.";
  } finally {
    button.disabled = false;
  }
}

async function handleDiscoverClick() {
  const output = el("f1065-discover-output");
  output.innerHTML = '<p class="text-xs text-slate-500">Leyendo PDF(s)…</p>';

  try {
    const bytes1065 = await getPdfBytes(el("f1065-upload-1065"), autoDownloaded1065);
    const bytesK1 = await getPdfBytes(el("f1065-upload-k1"), autoDownloadedK1);

    if (!bytes1065 && !bytesK1) {
      output.innerHTML = '<p class="text-xs text-red-600">Sube al menos uno de los dos PDF primero.</p>';
      return;
    }

    let html = "";
    if (bytes1065) {
      const result = await discoverFields(bytes1065);
      html += renderDiscoverTable("f1065.pdf", result);
      window.__f1065DiscoverResult1065 = result;
    }
    if (bytesK1) {
      const result = await discoverFields(bytesK1);
      html += renderDiscoverTable("f1065sk1.pdf", result);
      window.__f1065DiscoverResultK1 = result;
    }
    output.innerHTML = html;

    const btn1065 = el("f1065-discover-export-1065");
    if (btn1065) btn1065.onclick = () => downloadDiscoveredFieldsAsJson(window.__f1065DiscoverResult1065, "f1065-fields.json");
    const btnK1 = el("f1065-discover-export-k1");
    if (btnK1) btnK1.onclick = () => downloadDiscoveredFieldsAsJson(window.__f1065DiscoverResultK1, "f1065sk1-fields.json");
  } catch (err) {
    output.innerHTML = `<p class="text-xs text-red-600">Error leyendo el PDF: ${escapeHtml(err.message)}</p>`;
  }
}

function renderDiscoverTable(label, result) {
  const rows = result.fields
    .map(
      (f) =>
        `<tr><td class="font-mono text-[11px]">${escapeHtml(f.name)}</td><td>${escapeHtml(f.type)}</td><td>${escapeHtml(f.page)}</td><td class="text-xs">${escapeHtml(f.tooltip)}</td></tr>`
    )
    .join("");
  const exportId = label.includes("sk1") ? "f1065-discover-export-k1" : "f1065-discover-export-1065";
  return `
    <div class="mt-4">
      <div class="flex items-center justify-between mb-2">
        <h4 class="font-serif text-sm font-semibold text-navy">${escapeHtml(label)} — ${result.fields.length} campos, ${result.pageCount} páginas</h4>
        <button type="button" id="${exportId}" class="text-xs font-semibold text-navy hover:text-gold">Exportar a JSON</button>
      </div>
      <div class="overflow-x-auto rounded-xl border border-slate-200 max-h-80 overflow-y-auto">
        <table class="admin-table"><thead><tr><th>Nombre del campo</th><th>Tipo</th><th>Página</th><th>Tooltip</th></tr></thead><tbody>${rows}</tbody></table>
      </div>
    </div>`;
}

function buildF1065Values(state, result) {
  return {
    partnershipName: state.llc.name,
    ein: state.llc.ein,
    addressLine: state.llc.address,
    itemA_activity: state.llc.activity,
    itemB_product: state.llc.product,
    itemC_naics: state.llc.naics,
    itemE_startDate: state.llc.startDate,
    itemF_totalAssets: state.llc.totalAssets,
    itemG_initialReturn: state.llc.initialReturn,
    itemG_finalReturn: state.llc.finalReturn,
    itemH_cashMethod: true,
    itemI_numK1: state.partners.length,
    line1a_grossReceipts: result.incomeTotals.grossReceipts,
    line1b_returnsAllowances: result.incomeTotals.returnsAllowances,
    line1c_netReceipts: result.incomeTotals.netReceipts,
    line2_costOfGoodsSold: result.deductions.costOfGoodsSold,
    line3_grossProfit: result.deductions.grossProfit,
    line8_totalIncome: result.deductions.totalIncome,
    line9_salaries: result.deductions.directLines.salaries,
    line10_guaranteedPayments: result.deductions.directLines.guaranteedPayments,
    line13_rent: result.deductions.directLines.rent,
    line14_taxesLicenses: result.deductions.directLines.taxesLicenses,
    line21_otherDeductions: result.deductions.otherDeductionsTotal,
    line22_totalDeductions: result.deductions.totalDeductions,
    lineOrdinaryIncome: result.deductions.ordinaryIncome,
    scheduleB_domesticLlc: true,
    scheduleB_q4Yes: result.smallPartnershipException,
    scheduleB_q4No: !result.smallPartnershipException,
    partnershipRepresentativeName: state.partners[0]?.fullName,
    partnershipRepresentativeTin: state.partners[0]?.tin,
    scheduleK_line1_ordinaryIncome: result.deductions.ordinaryIncome,
    scheduleK_line19a_distributions: result.totalDistributions,
    analysisNetIncome_total: result.deductions.ordinaryIncome,
  };
}

function buildK1Values(partner, state, result) {
  const cap = result.capitalAccounts[partner.id] || {};
  return {
    partnershipEin: state.llc.ein,
    partnershipNameAddress: `${state.llc.name}\n${state.llc.address}`,
    notPTP: true,
    partnerTin: partner.tin,
    partnerNameAddress: `${partner.fullName}\n${partner.address}\n${partner.country}`,
    llcMemberManager: partner.memberType === "LLC member-manager",
    limitedPartnerOrOtherMember: partner.memberType !== "LLC member-manager",
    foreignPartner: partner.foreign,
    entityTypeIndividual: "Individual",
    profitPctBeginning: partner.profitPct,
    profitPctEnding: partner.profitPct,
    lossPctBeginning: partner.lossPct,
    lossPctEnding: partner.lossPct,
    capitalPctBeginning: partner.capitalPct,
    capitalPctEnding: partner.capitalPct,
    capitalBeginning: cap.beginningCapital,
    capitalContributed: cap.contributed,
    capitalCurrentYearIncome: cap.currentYearIncome,
    capitalWithdrawals: cap.withdrawals,
    capitalEnding: cap.endingCapital,
    contributedPropertyGainLossNo: true,
    finalK1: state.llc.finalReturn,
    box1_ordinaryIncome: result.box1ByPartnerId[partner.id],
    box19_code: partner.withdrawals ? "A" : "",
    box19_amount: partner.withdrawals,
  };
}

async function handleFillClick() {
  const errorBox = el("f1065-fill-errors");
  errorBox.classList.add("hidden");

  if (!lastCalcState || !lastCalcResult) {
    errorBox.textContent = "Primero dale a 'Calcular'.";
    errorBox.classList.remove("hidden");
    return;
  }

  try {
    const fieldMapResp = await fetch("assets/js/f1065-fieldmap-2025.json");
    const fieldMap = await fieldMapResp.json();

    const bytes1065 = await getPdfBytes(el("f1065-upload-1065"), autoDownloaded1065);
    const bytesK1 = await getPdfBytes(el("f1065-upload-k1"), autoDownloadedK1);
    if (!bytes1065 || !bytesK1) {
      errorBox.textContent = 'Sube f1065.pdf y f1065sk1.pdf, o dale a "Descargar automáticamente" primero.';
      errorBox.classList.remove("hidden");
      return;
    }

    const filled1065 = await fillPdf(bytes1065, fieldMap.f1065, buildF1065Values(lastCalcState, lastCalcResult));
    downloadPdf(filled1065, `f1065-${lastCalcState.llc.fiscalYear.replace(/\D/g, "").slice(0, 4) || "relleno"}.pdf`);

    for (const partner of lastCalcState.partners) {
      const filledK1 = await fillPdf(bytesK1, fieldMap.k1, buildK1Values(partner, lastCalcState, lastCalcResult));
      downloadPdf(filledK1, `k1-${partner.fullName.replace(/\s+/g, "-").toLowerCase()}.pdf`);
    }
  } catch (err) {
    if (err instanceof FieldMapMismatchError) {
      errorBox.textContent =
        "El mapa de campos (assets/js/f1065-fieldmap-2025.json) todavía tiene campos sin completar o no coincide con el PDF subido:\n\n" + err.message;
    } else {
      errorBox.textContent = "Error al rellenar el PDF: " + err.message;
    }
    errorBox.classList.remove("hidden");
  }
}

// ---------------------------------------------------------------------------
// Init
// ---------------------------------------------------------------------------

document.addEventListener("DOMContentLoaded", () => {
  if (!el("f1065-partners-list")) return; // esta pestaña no existe en esta página

  initStaticRows();

  el("f1065-calculate-button").addEventListener("click", runCalculation);
  el("f1065-summary-button").addEventListener("click", () => {
    if (lastCalcState && lastCalcResult) openSummaryInNewTab(lastCalcState, lastCalcResult);
  });
  el("f1065-discover-button").addEventListener("click", handleDiscoverClick);
  el("f1065-fill-button").addEventListener("click", handleFillClick);
  el("f1065-auto-download-button").addEventListener("click", handleAutoDownloadClick);
});
