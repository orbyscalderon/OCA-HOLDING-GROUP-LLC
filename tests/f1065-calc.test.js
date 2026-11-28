import { test } from "node:test";
import assert from "node:assert/strict";
import {
  computeIncomeTotals,
  computeDeductionsAndIncome,
  allocateOrdinaryIncome,
  computeCapitalAccounts,
  qualifiesSmallPartnershipException,
  computeAll,
} from "../assets/js/f1065-calc.js";

const PARTNERS_80_10_10 = [
  { id: "a", profitPct: 80, lossPct: 80, capitalPct: 80, capitalContributed: 0, withdrawals: 0 },
  { id: "b", profitPct: 10, lossPct: 10, capitalPct: 10, capitalContributed: 0, withdrawals: 0 },
  { id: "c", profitPct: 10, lossPct: 10, capitalPct: 10, capitalContributed: 0, withdrawals: 0 },
];

const EMPTY_EXPENSES = {
  advertising: 0,
  software: 0,
  professionalServices: 0,
  bankCharges: 0,
  taxesLicenses: 0,
  rent: 0,
  salaries: 0,
  guaranteedPayments: 0,
  other: [],
};

test("ingresos $14, comisión $1, sin gastos -> ordinary income $13, reparto exacto 80/10/10", () => {
  const incomeTotals = computeIncomeTotals([{ label: "PayPal", grossSales: 14, commission: 1, refunds: 0 }]);
  assert.equal(incomeTotals.grossReceipts, 14);
  assert.equal(incomeTotals.returnsAllowances, 0);
  assert.equal(incomeTotals.processingFeesExpense, 1);

  const deductions = computeDeductionsAndIncome(incomeTotals, EMPTY_EXPENSES);
  assert.equal(deductions.totalIncome, 14);
  assert.equal(deductions.totalDeductions, 1);
  assert.equal(deductions.ordinaryIncome, 13);

  const box1 = allocateOrdinaryIncome(13, PARTNERS_80_10_10);
  // 13 * 0.8 = 10.4 -> 10 ; 13 * 0.1 = 1.3 -> 1 ; 13 * 0.1 = 1.3 -> 1
  // suma redondeada ingenua = 12, falta 1 -> se lo lleva el socio de 80%.
  assert.equal(box1.b, 1);
  assert.equal(box1.c, 1);
  assert.equal(box1.a, 11); // 10 + el ajuste de redondeo de 1
  assert.equal(box1.a + box1.b + box1.c, 13, "la suma de los Box 1 debe ser EXACTAMENTE el ordinary income");
});

test("pérdida: gastos mayores que ingresos -> Box 1 negativo, repartido correctamente", () => {
  const incomeTotals = computeIncomeTotals([{ label: "Stripe", grossSales: 100, commission: 5, refunds: 0 }]);
  const expenses = { ...EMPTY_EXPENSES, software: 200 };
  const deductions = computeDeductionsAndIncome(incomeTotals, expenses);

  assert.equal(deductions.totalIncome, 100);
  assert.equal(deductions.totalDeductions, 205); // 5 de comisión + 200 de software
  assert.equal(deductions.ordinaryIncome, -105);

  const box1 = allocateOrdinaryIncome(-105, PARTNERS_80_10_10);
  assert.equal(box1.a + box1.b + box1.c, -105);
  assert.ok(box1.a < 0 && box1.b < 0 && box1.c < 0, "con pérdida, los tres Box 1 deben ser negativos");
});

test("ingresos en cero -> todo en cero, sin errores", () => {
  const incomeTotals = computeIncomeTotals([]);
  assert.deepEqual(incomeTotals, { grossReceipts: 0, returnsAllowances: 0, netReceipts: 0, processingFeesExpense: 0 });

  const deductions = computeDeductionsAndIncome(incomeTotals, EMPTY_EXPENSES);
  assert.equal(deductions.ordinaryIncome, 0);
  assert.equal(deductions.otherDeductionsDetail.length, 0, "no debe listar líneas de gasto en $0");

  const box1 = allocateOrdinaryIncome(0, PARTNERS_80_10_10);
  assert.equal(box1.a + box1.b + box1.c, 0);
});

test("reembolsos reducen netReceipts pero la comisión NUNCA se resta del ingreso", () => {
  const incomeTotals = computeIncomeTotals([
    { label: "PayPal", grossSales: 1000, commission: 40, refunds: 50 },
  ]);
  assert.equal(incomeTotals.grossReceipts, 1000);
  assert.equal(incomeTotals.returnsAllowances, 50);
  assert.equal(incomeTotals.netReceipts, 950, "netReceipts = grossReceipts - refunds, la comisión no toca este número");
  assert.equal(incomeTotals.processingFeesExpense, 40);
});

test("cuenta de capital por socio: primer año, beginningCapital siempre 0", () => {
  const box1 = { a: 11, b: 1, c: 1 };
  const partners = [
    { id: "a", capitalContributed: 500, withdrawals: 100 },
    { id: "b", capitalContributed: 0, withdrawals: 0 },
    { id: "c", capitalContributed: 0, withdrawals: 0 },
  ];
  const accounts = computeCapitalAccounts(partners, box1);
  assert.equal(accounts.a.beginningCapital, 0);
  assert.equal(accounts.a.endingCapital, 0 + 500 + 11 - 100);
  assert.equal(accounts.b.endingCapital, 1);
});

test("excepción de sociedad pequeña (Schedule B Q4)", () => {
  assert.equal(qualifiesSmallPartnershipException({ totalIncome: 100000, totalAssets: 50000 }), true);
  assert.equal(qualifiesSmallPartnershipException({ totalIncome: 300000, totalAssets: 50000 }), false, "ingresos sobre 250k no califica");
  assert.equal(qualifiesSmallPartnershipException({ totalIncome: 100000, totalAssets: 2000000 }), false, "activos sobre 1M no califica");
  assert.equal(
    qualifiesSmallPartnershipException({ totalIncome: 100000, totalAssets: 50000, k1DeliveredOnTime: false }),
    false,
    "K-1 tarde no califica"
  );
});

test("computeAll integra todo el flujo sin lanzar errores", () => {
  const result = computeAll({
    incomeSources: [{ label: "PayPal", grossSales: 14, commission: 1, refunds: 0 }],
    expenses: EMPTY_EXPENSES,
    partners: PARTNERS_80_10_10,
    totalAssets: 1000,
    k1DeliveredOnTime: true,
  });
  assert.equal(result.deductions.ordinaryIncome, 13);
  assert.equal(result.totalDistributions, 0);
  assert.equal(result.smallPartnershipException, true);
});
