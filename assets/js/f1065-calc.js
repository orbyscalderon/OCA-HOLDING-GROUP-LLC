/**
 * Motor de cálculo del Form 1065 + Schedule K-1 — funciones puras, sin DOM,
 * sin fetch, sin dependencias. Todo monto se redondea a dólares enteros
 * (el IRS lo permite) con Math.round antes de cualquier sumatoria, para que
 * los totales calzien exactamente igual que si se redondeara a mano.
 *
 * Los NÚMEROS DE LÍNEA del 1065 (1a, 1b, 21, 22, 23...) NO se usan aquí como
 * claves — el IRS los reordena entre años. Este módulo solo expone montos
 * con nombres semánticos (grossReceipts, ordinaryIncome, etc.); el mapeo a
 * la línea real de un año concreto vive en fieldMap.<año>.json y se aplica
 * en fill1065.js / fillK1.js.
 */

/**
 * @typedef {Object} IncomeSource
 * @property {string} label - "PayPal" | "Stripe" | "Google Play" | nombre libre ("Otros")
 * @property {number} grossSales - ventas brutas reportadas por esa fuente
 * @property {number} commission - comisión que cobró el procesador (se convierte
 *   automáticamente en un gasto de "Comisiones de procesadores" — NUNCA se resta
 *   aquí del ingreso, ver regla del spec sección 4.3: "las comisiones van como
 *   gasto, no se restan del ingreso")
 * @property {number} refunds - reembolsos otorgados por esa fuente
 */

/**
 * @typedef {Object} ExpenseInputs
 * @property {number} advertising - Línea 21 (Other) — "Advertising"
 * @property {number} software - Línea 21 (Other) — "Software/hosting/dominios"
 * @property {number} professionalServices - Línea 21 (Other) — "Professional services"
 * @property {number} bankCharges - Línea 21 (Other) — "Bank charges"
 * @property {number} taxesLicenses - Línea 14 (Taxes and licenses) — línea directa
 * @property {number} rent - Línea 13 (Rent) — línea directa
 * @property {number} salaries - Línea 9 (Salaries and wages, a no-socios) — línea directa
 * @property {number} guaranteedPayments - Línea 10 (Guaranteed payments a socios, normalmente 0) — línea directa
 * @property {{concept: string, amount: number}[]} other - otros gastos libres, Línea 21 (Other)
 */

/**
 * @typedef {Object} Partner
 * @property {string} id
 * @property {string} fullName
 * @property {string} tin - "000-00-0000" si no tiene SSN/ITIN
 * @property {string} address
 * @property {string} country
 * @property {boolean} foreign
 * @property {string} memberType - "LLC member-manager" | "Limited partner or other LLC member"
 * @property {number} profitPct
 * @property {number} lossPct
 * @property {number} capitalPct
 * @property {number} capitalContributed - aporte de capital en el año
 * @property {number} withdrawals - retiros/distribuciones en el año
 */

function round(n) {
  return Math.round(Number(n) || 0);
}

function sum(nums) {
  return nums.reduce((a, b) => a + (Number(b) || 0), 0);
}

/**
 * Totales de ingresos (Línea 1a/1b/1c) + el gasto de comisiones derivado
 * automáticamente — una sola fuente de verdad: el usuario escribe la
 * comisión UNA vez (en el ingreso), y este gasto nunca se vuelve a pedir
 * por separado en la pantalla de gastos, para que no se desalineen.
 * @param {IncomeSource[]} incomeSources
 */
export function computeIncomeTotals(incomeSources) {
  const grossReceipts = round(sum(incomeSources.map((s) => s.grossSales)));
  const returnsAllowances = round(sum(incomeSources.map((s) => s.refunds)));
  const processingFeesExpense = round(sum(incomeSources.map((s) => s.commission)));
  const netReceipts = grossReceipts - returnsAllowances;

  return { grossReceipts, returnsAllowances, netReceipts, processingFeesExpense };
}

/**
 * Totales de deducciones y el ingreso ordinario. costOfGoodsSold es 0
 * siempre (servicios digitales, sin inventario) — ver spec sección 5.
 * @param {{ netReceipts: number, processingFeesExpense: number }} incomeTotals
 * @param {ExpenseInputs} expenses
 */
export function computeDeductionsAndIncome(incomeTotals, expenses) {
  const costOfGoodsSold = 0;
  const grossProfit = incomeTotals.netReceipts - costOfGoodsSold;
  const totalIncome = grossProfit; // líneas 4-7 no se usan en este alcance

  const otherDeductionsDetail = [
    { concept: "Comisiones de procesadores (PayPal/Stripe/Google)", amount: incomeTotals.processingFeesExpense },
    { concept: "Publicidad", amount: round(expenses.advertising) },
    { concept: "Software, hosting y dominios", amount: round(expenses.software) },
    { concept: "Servicios profesionales", amount: round(expenses.professionalServices) },
    { concept: "Cargos bancarios", amount: round(expenses.bankCharges) },
    ...(expenses.other || []).map((o) => ({ concept: o.concept, amount: round(o.amount) })),
  ].filter((line) => line.amount !== 0);

  const otherDeductionsTotal = round(sum(otherDeductionsDetail.map((l) => l.amount)));

  const directLines = {
    salaries: round(expenses.salaries), // Línea 9
    guaranteedPayments: round(expenses.guaranteedPayments), // Línea 10
    rent: round(expenses.rent), // Línea 13
    taxesLicenses: round(expenses.taxesLicenses), // Línea 14
  };

  const totalDeductions = round(
    directLines.salaries + directLines.guaranteedPayments + directLines.rent + directLines.taxesLicenses + otherDeductionsTotal
  );

  const ordinaryIncome = totalIncome - totalDeductions;

  return {
    costOfGoodsSold,
    grossProfit,
    totalIncome,
    directLines,
    otherDeductionsDetail,
    otherDeductionsTotal,
    totalDeductions,
    ordinaryIncome,
  };
}

/**
 * Reparte el ingreso ordinario entre los socios según % de ganancias,
 * garantizando que la suma de los Box 1 sea EXACTAMENTE igual al ingreso
 * ordinario de la sociedad (requisito de validación, spec sección 8).
 *
 * Redondear cada parte por separado casi nunca suma el total exacto (p.ej.
 * $13 repartido 80/10/10 da 10.4/1.3/1.3 → redondeado 10/1/1 = 12, falta 1).
 * La diferencia se ajusta en el socio con mayor % de ganancias, tal como
 * indica el spec — así solo un socio absorbe el centavo de redondeo, nunca
 * se reparte de forma arbitraria entre todos.
 *
 * @param {number} ordinaryIncome
 * @param {Partner[]} partners
 * @returns {Record<string, number>} box1 por partner.id
 */
export function allocateOrdinaryIncome(ordinaryIncome, partners) {
  const raw = partners.map((p) => round(ordinaryIncome * (p.profitPct / 100)));
  const diff = ordinaryIncome - sum(raw);

  const result = {};
  partners.forEach((p, i) => {
    result[p.id] = raw[i];
  });

  if (diff !== 0) {
    const majorityPartner = partners.reduce((max, p) => (p.profitPct > max.profitPct ? p : max), partners[0]);
    result[majorityPartner.id] += diff;
  }

  return result;
}

/**
 * Cuenta de capital por socio (K-1 Item L). Primer año de la sociedad, así
 * que el capital inicial siempre es 0 (spec sección 5).
 * @param {Partner[]} partners
 * @param {Record<string, number>} box1ByPartnerId
 */
export function computeCapitalAccounts(partners, box1ByPartnerId) {
  const accounts = {};
  partners.forEach((p) => {
    const beginningCapital = 0;
    const contributed = round(p.capitalContributed);
    const currentYearIncome = box1ByPartnerId[p.id] ?? 0;
    const withdrawals = round(p.withdrawals);
    const endingCapital = beginningCapital + contributed + currentYearIncome - withdrawals;
    accounts[p.id] = { beginningCapital, contributed, currentYearIncome, withdrawals, endingCapital };
  });
  return accounts;
}

/**
 * Pregunta 4 del Schedule B ("sociedad pequeña"): si se cumple, la
 * herramienta debe ocultar/omitir Schedules L, M-1, M-2 y el Item F de
 * activos al rellenar el PDF (spec sección 5). k1DeliveredOnTime y
 * noScheduleM3 son banderas de la propia operación (no se calculan a
 * partir de otros montos) — por defecto true porque este alcance nunca
 * genera Schedule M-3 y se asume que los K-1 se entregan a tiempo.
 * @param {{ totalIncome: number, totalAssets: number, k1DeliveredOnTime?: boolean, noScheduleM3?: boolean }} params
 */
export function qualifiesSmallPartnershipException({ totalIncome, totalAssets, k1DeliveredOnTime = true, noScheduleM3 = true }) {
  return totalIncome < 250000 && totalAssets < 1000000 && k1DeliveredOnTime && noScheduleM3;
}

/**
 * Corre el cálculo completo de punta a punta a partir de los datos crudos
 * del formulario. Es la única función que normalmente llama app.js.
 * @param {{ incomeSources: IncomeSource[], expenses: ExpenseInputs, partners: Partner[], totalAssets: number, k1DeliveredOnTime?: boolean }} input
 */
export function computeAll(input) {
  const incomeTotals = computeIncomeTotals(input.incomeSources);
  const deductions = computeDeductionsAndIncome(incomeTotals, input.expenses);
  const box1ByPartnerId = allocateOrdinaryIncome(deductions.ordinaryIncome, input.partners);
  const capitalAccounts = computeCapitalAccounts(input.partners, box1ByPartnerId);
  const totalDistributions = round(sum(input.partners.map((p) => p.withdrawals)));
  const smallPartnershipException = qualifiesSmallPartnershipException({
    totalIncome: deductions.totalIncome,
    totalAssets: input.totalAssets,
    k1DeliveredOnTime: input.k1DeliveredOnTime,
  });

  return {
    incomeTotals,
    deductions,
    box1ByPartnerId,
    capitalAccounts,
    totalDistributions,
    smallPartnershipException,
  };
}
