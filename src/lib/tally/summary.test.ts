import assert from "node:assert/strict";
import test from "node:test";

import { invoicePdf } from "../pdf/invoice";
import { serviceWindowOpen, SERVICE_WINDOW_MS } from "../whatsapp/window";
import { displayDate, formatInr, postingSummary } from "./summary";

const bill = {
  number: "INV-102",
  date: "2026-11-27",
  party: "Mehta Traders",
  gstin: "27AABCM1234R1ZV",
  kind: "SALES" as const,
  taxable: "10000",
  taxes: [
    { ledger: "CGST", amount: "900" },
    { ledger: "SGST", amount: "900" },
  ],
  total: "11800",
};

test("Hinglish summary names the voucher, new ledgers, skips, and review rows", () => {
  const text = postingSummary({
    language: "HINGLISH",
    bill,
    created: [{ kind: "LEDGER", name: "Mehta Traders", parent: "Sundry Debtors" }],
    skipped: [{ label: "INV-100" }],
    review: [{ label: "INV-104 (70%)" }],
    rejected: [],
  });
  assert.match(text, /✅ Aapka bill Tally me add ho gaya!/);
  assert.match(text, /Invoice No: INV-102 \| Date: 27-11-2026/);
  assert.match(text, /Party: Mehta Traders/);
  assert.match(text, /GSTIN: 27AABCM1234R1ZV/);
  assert.match(text, /Taxable: ₹10,000 \| CGST: ₹900 \| SGST: ₹900 \| Total: ₹11,800/);
  assert.match(text, /Naye ledger banaye: Mehta Traders \(Sundry Debtors\)/);
  assert.match(text, /Voucher type: Sales/);
  assert.match(text, /Skip \(duplicate\): INV-100/);
  assert.match(text, /Review me rakha: INV-104 \(70%\)/);
  assert.equal(displayDate("20261127"), "27-11-2026");
  assert.equal(formatInr("11800.00"), "₹11,800");
});

test("English summary is the same facts in English", () => {
  const text = postingSummary({
    language: "ENGLISH",
    bill,
    created: [],
    skipped: [],
    review: [],
    rejected: [{ label: "INV-9" }],
  });
  assert.match(text, /Your bill has been added in Tally/);
  assert.match(text, /New masters: none/);
  assert.match(text, /Skipped duplicates: none/);
  assert.match(text, /Held for review: none/);
  assert.match(text, /Tally rejected: INV-9/);
});

test("the voucher PDF carries the firm, invoice, party, taxes, and total", () => {
  const pdf = invoicePdf({
    firm: "Sharma & Associates",
    company: "Sharma & Associates Books",
    title: "SALES VOUCHER",
    number: "INV-102",
    date: "27-11-2026",
    party: "Mehta Traders",
    gstin: "27AABCM1234R1ZV",
    lines: [{ description: "Sales Accounts", hsn: "9983", quantity: "1", amount: "10000.00" }],
    taxes: [
      { ledger: "CGST", amount: "900.00" },
      { ledger: "SGST", amount: "900.00" },
    ],
    total: "11800.00",
    narration: "Posted from Practiq",
  });
  const text = pdf.toString("latin1");
  assert.equal(text.startsWith("%PDF-1.4"), true);
  assert.match(text, /INV-102/);
  assert.match(text, /Mehta Traders/);
  assert.match(text, /27AABCM1234R1ZV/);
  assert.match(text, /11,800.00/);
  assert.match(text, /Sharma & Associates/);
});

test("a reply older than 24 hours must use a template", () => {
  const now = Date.parse("2026-11-27T09:00:00Z");
  assert.equal(serviceWindowOpen(new Date(now - SERVICE_WINDOW_MS + 1000), now), true);
  assert.equal(serviceWindowOpen(new Date(now - SERVICE_WINDOW_MS - 1000), now), false);
  assert.equal(serviceWindowOpen(null, now), false);
});
