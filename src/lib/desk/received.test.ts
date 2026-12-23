import assert from "node:assert/strict";
import { test } from "node:test";

import { applyExtraction, confirmationText, emptyEntryDraft, nextQuestion, parseReceived, receivedNow, ruleExtract, type EntryDraft, type NluContext } from "./nlu";
import { buildInvoice, paidOf } from "@/lib/invoice/model";

const NOW = new Date("2026-12-17T06:00:00Z");
const ctx = (draft: EntryDraft | null = null): NluContext => ({ draft, history: [], now: NOW });

test("bill with a part payment: bill amount and received are split", () => {
  const extraction = ruleExtract("200000 ka bill bna aur party 100000 de diya", ctx());
  assert.equal(extraction.intent, "sale");
  assert.equal(extraction.amount, 200000);
  assert.equal(extraction.received_amount, 100000);
  const sale = ruleExtract("Ramesh ko 2 lakh ka maal becha, 1 lakh advance mila", ctx());
  assert.equal(sale.intent, "sale");
  assert.equal(sale.party, "Ramesh");
  assert.equal(sale.amount, 200000);
  assert.equal(sale.received_amount, 100000);
  const purchase = ruleExtract("Suresh se 50000 ka maal kharida, 20000 de diya", ctx());
  assert.equal(purchase.intent, "purchase");
  assert.equal(purchase.amount, 50000);
  assert.equal(purchase.received_amount, 20000);
});

test("a plain receipt is not a part payment", () => {
  const receipt = ruleExtract("Ramesh se 50000 payment mila", ctx());
  assert.equal(receipt.intent, "receipt");
  assert.equal(receipt.amount, 50000);
  assert.equal(receipt.received_amount, undefined);
  assert.equal(ruleExtract("ayush enterprises se 1 lac aaya plus 18 percent gst", ctx()).received_amount, undefined);
});

test("full payment and later advance on the pending bill", () => {
  assert.equal(parseReceived("poora payment mil gaya")?.full, true);
  let draft = applyExtraction(emptyEntryDraft(), ruleExtract("sale Ramesh 10000 gst 0", ctx()), NOW);
  draft = applyExtraction(draft, ruleExtract("4000 advance mila tha", ctx(draft)), NOW);
  assert.equal(draft.amount, 10000);
  assert.equal(draft.received, 4000);
  assert.equal(receivedNow(draft), 4000);
  const text = confirmationText(draft);
  assert.match(text, /Received abhi \(advance \/ payment\): ₹4,000/);
  assert.match(text, /Baaki: ₹6,000/);
});

test("received above the bill is asked again", () => {
  const draft: EntryDraft = { ...emptyEntryDraft(), kind: "sale", party: "Ramesh", amount: 1000, gstRate: 0, received: 5000, mode: "Cash", hsnSkipped: true };
  assert.equal(nextQuestion(draft)?.field, "received");
  const fixed = applyExtraction(draft, ruleExtract("500", ctx({ ...draft, asking: "received" })), NOW);
  assert.equal(fixed.received, 500);
  assert.equal(nextQuestion(fixed), null);
});

test("invoice shows received and balance due", () => {
  assert.deepEqual(paidOf("SALES", 100000, 200000), { label: "Received", amount: 100000, balance: 100000 });
  assert.equal(paidOf("RECEIPT", 100, 100), null);
  const model = buildInvoice({
    voucher: { kind: "SALES", voucherNumber: "SAL-0001", voucherDate: "2026-12-17", partyLedger: "Ramesh", amount: "200000", taxable: "200000", cgst: "", sgst: "", igst: "", gstin: "", status: "QUEUED", source: "PASTE", accountLedger: "Sales Accounts" },
    lines: [],
    seller: { name: "Shop", gstin: "", phone: "", email: "" },
    buyer: null,
    received: 100000,
  });
  assert.deepEqual(model.paid, { label: "Received", amount: 100000, balance: 100000 });
});
