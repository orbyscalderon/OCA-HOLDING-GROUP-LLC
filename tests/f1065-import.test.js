import test from "node:test";
import assert from "node:assert/strict";
import { parseCsv, classifyIncomeCsv, classifyInvoiceText } from "../assets/js/f1065-import.js";

test("parseCsv handles quoted fields with embedded commas", () => {
  const text = 'Name,Type,Gross\n"Smith, John",Payment,"1,250.00"\n';
  const { headers, rows } = parseCsv(text);
  assert.deepEqual(headers, ["Name", "Type", "Gross"]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].Name, "Smith, John");
  assert.equal(rows[0].Gross, "1,250.00");
});

test("classifyIncomeCsv detects a PayPal activity export", () => {
  const csv =
    "Date,Type,Status,Gross,Fee\n" +
    "2026-01-05,Payment,Completed,100.00,-3.50\n" +
    "2026-01-10,Payment,Completed,50.00,-2.00\n" +
    "2026-01-12,Refund,Completed,-20.00,0.00\n" +
    "2026-01-15,Payment,Pending,999.00,0.00\n";
  const { headers, rows } = parseCsv(csv);
  const result = classifyIncomeCsv(headers, rows);
  assert.equal(result.source, "PayPal");
  assert.equal(result.confidence, "alta");
  // Pending row excluded; refund tracked separately, not mixed into gross.
  assert.equal(result.grossSales, 150);
  assert.equal(result.commission, 5.5);
  assert.equal(result.refunds, 20);
});

test("classifyIncomeCsv detects a Stripe payments export", () => {
  const csv =
    "id,Created (UTC),Amount,Fee,Status,Amount Refunded\n" +
    "ch_1,2026-01-05,200.00,6.10,Paid,0\n" +
    "ch_2,2026-01-06,80.00,2.60,Paid,10.00\n" +
    "ch_3,2026-01-07,500.00,0,Failed,0\n";
  const { headers, rows } = parseCsv(csv);
  const result = classifyIncomeCsv(headers, rows);
  assert.equal(result.source, "Stripe");
  // Failed charge excluded from gross entirely.
  assert.equal(result.grossSales, 280);
  assert.equal(result.commission, 8.7);
  assert.equal(result.refunds, 10);
});

test("classifyIncomeCsv detects a Google Play-style export and doesn't match a plain Amount column", () => {
  const csv =
    "Order Charged Amount,Google Fee,Financial Status\n" +
    "10.00,3.00,Charged\n" +
    "5.00,1.50,Charged\n" +
    "-2.00,0,Refund\n";
  const { headers, rows } = parseCsv(csv);
  const result = classifyIncomeCsv(headers, rows);
  assert.equal(result.source, "Google Play");
  assert.equal(result.grossSales, 15);
  assert.equal(result.commission, 4.5);
  assert.equal(result.refunds, 2);
});

test("classifyIncomeCsv falls back to a generic low-confidence match", () => {
  const csv = "Description,Amount\nSale 1,42.50\nSale 2,17.00\n";
  const { headers, rows } = parseCsv(csv);
  const result = classifyIncomeCsv(headers, rows);
  assert.equal(result.source, null);
  assert.equal(result.confidence, "baja");
  assert.equal(result.grossSales, 59.5);
});

test("classifyIncomeCsv returns null for a CSV with no recognizable amount column", () => {
  const csv = "Name,Email\nJohn,john@example.com\n";
  const { headers, rows } = parseCsv(csv);
  assert.equal(classifyIncomeCsv(headers, rows), null);
});

test("classifyInvoiceText recognizes a known vendor and extracts the total", () => {
  const text = "Supabase Inc.\nInvoice #1234\nPro plan subscription\nSubtotal $25.00\nTotal $25.00\n";
  const result = classifyInvoiceText(text, "invoice-supabase.pdf");
  assert.equal(result.category, "software");
  assert.equal(result.amount, 25);
});

test("classifyInvoiceText falls back to largest amount and null category for an unknown vendor", () => {
  const text = "Acme Widgets Co.\nSubtotal $10.00\nTax $1.00\nTotal $11.00\n";
  const result = classifyInvoiceText(text, "random-invoice.pdf");
  assert.equal(result.category, null);
  assert.equal(result.amount, 11);
});
