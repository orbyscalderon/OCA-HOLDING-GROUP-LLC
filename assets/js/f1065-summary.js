/**
 * Hoja resumen imprimible (spec sección 9 + checklist sección 10). Abre una
 * pestaña nueva con HTML listo para Ctrl+P / Cmd+P — nada se genera como
 * PDF aquí (el PDF real es el propio f1065/K-1 rellenado por f1065-fill.js);
 * esto es solo la hoja de trabajo para revisar antes de firmar.
 */

function money(n, currency = "USD") {
  try {
    return new Intl.NumberFormat("es-US", { style: "currency", currency }).format(n);
  } catch (e) {
    return "$" + Number(n).toFixed(2);
  }
}

function escapeHtml(str) {
  const div = document.createElement("div");
  div.textContent = str == null ? "" : String(str);
  return div.innerHTML;
}

/**
 * @param {object} state - estado completo del formulario (ver admin-f1065.js)
 * @param {object} result - lo que devuelve calc.computeAll()
 */
export function buildSummaryHtml(state, result) {
  const { incomeTotals, deductions, box1ByPartnerId, capitalAccounts, totalDistributions, smallPartnershipException } = result;

  const incomeRows = state.incomeSources
    .map(
      (s) => `<tr><td>${escapeHtml(s.label)}</td><td>${money(s.grossSales)}</td><td>${money(s.commission)}</td><td>${money(s.refunds)}</td></tr>`
    )
    .join("");

  const deductionRows = deductions.otherDeductionsDetail
    .map((d) => `<tr><td>${escapeHtml(d.concept)}</td><td>${money(d.amount)}</td></tr>`)
    .join("");

  const partnerRows = state.partners
    .map((p) => {
      const box1 = box1ByPartnerId[p.id] ?? 0;
      const cap = capitalAccounts[p.id] || {};
      return `<tr>
        <td>${escapeHtml(p.fullName)}</td>
        <td>${p.profitPct}%</td>
        <td>${money(box1)}</td>
        <td>${money(p.withdrawals)}</td>
        <td>${money(cap.endingCapital ?? 0)}</td>
      </tr>`;
    })
    .join("");

  const scheduleBNote = smallPartnershipException
    ? `<p style="color:#166534"><strong>Schedule B, pregunta 4: Sí.</strong> Califica como sociedad pequeña — no hace falta llenar Schedules L, M-1, M-2 ni el Item F de activos.</p>`
    : `<p style="color:#991B1B"><strong>Schedule B, pregunta 4: No.</strong> Hay que llenar Schedules L, M-1 y M-2, y revisar si aplican K-2/K-3.</p>`;

  return `<!DOCTYPE html>
<html lang="es">
<head>
<meta charset="UTF-8">
<title>Hoja resumen — Form 1065 ${escapeHtml(state.llc.fiscalYear || "")}</title>
<style>
  body { font-family: Georgia, 'Times New Roman', serif; color: #2E2E33; max-width: 800px; margin: 32px auto; padding: 0 20px; }
  h1 { font-size: 20px; color: #0B1F3A; }
  h2 { font-size: 15px; color: #0B1F3A; border-bottom: 1px solid #E4E0D6; padding-bottom: 6px; margin-top: 28px; }
  table { width: 100%; border-collapse: collapse; font-size: 13px; margin: 10px 0; }
  th, td { border: 1px solid #E4E0D6; padding: 6px 10px; text-align: left; }
  th { background: #FAF9F6; }
  .totals td { font-weight: bold; }
  ul.checklist { padding-left: 20px; }
  ul.checklist li { margin-bottom: 6px; }
  .print-bar { position: sticky; top: 0; background: #F7F5F1; padding: 10px 0; margin-bottom: 10px; }
  @media print { .print-bar { display: none; } }
</style>
</head>
<body>
  <div class="print-bar"><button onclick="window.print()" style="padding:8px 16px;font-size:14px;cursor:pointer;">Imprimir / Guardar como PDF</button></div>

  <h1>${escapeHtml(state.llc.name)} — Hoja resumen Form 1065</h1>
  <p><strong>EIN:</strong> ${escapeHtml(state.llc.ein || "—")} &nbsp; <strong>Año fiscal:</strong> ${escapeHtml(state.llc.fiscalYear || "—")}</p>

  <h2>Ingresos por fuente</h2>
  <table><thead><tr><th>Fuente</th><th>Ventas brutas</th><th>Comisión</th><th>Reembolsos</th></tr></thead><tbody>${incomeRows}</tbody></table>

  <h2>Cálculo línea por línea (Form 1065)</h2>
  <table>
    <tr><td>Línea 1a — Gross receipts or sales</td><td>${money(incomeTotals.grossReceipts)}</td></tr>
    <tr><td>Línea 1b — Returns and allowances</td><td>${money(incomeTotals.returnsAllowances)}</td></tr>
    <tr><td>Línea 1c — Net receipts</td><td>${money(incomeTotals.netReceipts)}</td></tr>
    <tr><td>Línea 2 — Cost of goods sold</td><td>${money(deductions.costOfGoodsSold)}</td></tr>
    <tr><td>Línea 3 — Gross profit</td><td>${money(deductions.grossProfit)}</td></tr>
    <tr><td>Línea 8 — Total income</td><td>${money(deductions.totalIncome)}</td></tr>
    <tr><td>Línea 9 — Salaries and wages</td><td>${money(deductions.directLines.salaries)}</td></tr>
    <tr><td>Línea 10 — Guaranteed payments</td><td>${money(deductions.directLines.guaranteedPayments)}</td></tr>
    <tr><td>Línea 13 — Rent</td><td>${money(deductions.directLines.rent)}</td></tr>
    <tr><td>Línea 14 — Taxes and licenses</td><td>${money(deductions.directLines.taxesLicenses)}</td></tr>
    <tr><td>Línea 21 — Other deductions (ver detalle abajo)</td><td>${money(deductions.otherDeductionsTotal)}</td></tr>
    <tr class="totals"><td>Línea 22 — Total deductions</td><td>${money(deductions.totalDeductions)}</td></tr>
    <tr class="totals"><td>Ordinary business income (loss)</td><td>${money(deductions.ordinaryIncome)}</td></tr>
  </table>

  <h2>Detalle — Línea 21 (Other deductions)</h2>
  <table><thead><tr><th>Concepto</th><th>Monto</th></tr></thead><tbody>${deductionRows || "<tr><td colspan=2>— sin gastos de esta categoría —</td></tr>"}</tbody></table>

  <h2>Por socio — Schedule K-1</h2>
  <table><thead><tr><th>Socio</th><th>% ganancia</th><th>Box 1 (ordinary income)</th><th>Distribuciones (Box 19)</th><th>Capital final</th></tr></thead><tbody>${partnerRows}</tbody></table>
  <p>Total distribuciones (Schedule K, línea 19a): ${money(totalDistributions)}</p>

  <h2>Schedule B — Sociedad pequeña</h2>
  ${scheduleBNote}
  <p>Schedules K-2 / K-3: probablemente exento (domestic filing exception) — esta herramienta no los genera; confírmalo con tu contador.</p>

  <h2>Checklist de envío</h2>
  <ul class="checklist">
    <li>Revisar esta hoja resumen completa.</li>
    <li>Imprimir el Form 1065 + hoja de la línea 21 + los 3 K-1.</li>
    <li>Firmar el 1065 (un miembro autorizado).</li>
    <li>Enviar al IRS a la dirección de "Where To File" de las instrucciones del Form 1065 del año (verificar en irs.gov — hay una dirección específica para sociedades sin oficina principal en EE. UU.).</li>
    <li>Enviar por courier con rastreo (DHL/FedEx) y guardar el comprobante.</li>
    <li>Entregar a cada socio su copia del K-1 antes de la fecha límite.</li>
    <li>Guardar copia de todo durante al menos 7 años.</li>
  </ul>

  <h2>Fechas importantes</h2>
  <p><strong>Fecha límite:</strong> 15 de marzo de 2027 (si cae en fin de semana/feriado, el siguiente día hábil). Extensión: Form 7004 antes de esa fecha (+6 meses).</p>
  <p><strong>Multa por atraso:</strong> $255 por socio por mes de atraso (cifra de 2026 — verificar la cifra vigente para 2027).</p>

  <p style="margin-top:32px;font-size:11px;color:#8a8a80;">Esta hoja ayuda a preparar el Form 1065, pero el responsable de lo presentado es quien firma. Revisar con un contador antes de enviar, sobre todo el primer año.</p>
</body>
</html>`;
}

export function openSummaryInNewTab(state, result) {
  const html = buildSummaryHtml(state, result);
  const blob = new Blob([html], { type: "text/html" });
  const url = URL.createObjectURL(blob);
  const win = window.open(url, "_blank");
  if (!win) {
    URL.revokeObjectURL(url);
    throw new Error("El navegador bloqueó la ventana nueva — permite pop-ups para este sitio.");
  }
  // Revocar el object URL después de que la pestaña nueva termine de cargarlo
  // (si se revoca antes, la pestaña se queda en blanco).
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}
