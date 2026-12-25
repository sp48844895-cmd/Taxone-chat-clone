import assert from "node:assert/strict";
import { test } from "node:test";

import { emptyEntryDraft, type EntryDraft } from "./nlu";
import {
  applyPurchaseConfirmTurn,
  preparePurchaseConfirm,
  purchasePaymentText,
  purchaseReadyToSave,
  purchaseStockText,
  purchaseSummaryText,
} from "./purchase-confirm";

function teaTable(over: Partial<EntryDraft> = {}): EntryDraft {
  return {
    ...emptyEntryDraft("purchase"),
    kind: "purchase",
    party: "Sharma Furniture",
    amount: 100,
    gstRate: 18,
    gstIncluded: false,
    date: "2026-12-21",
    mode: "Bank",
    purchasePurpose: "resale",
    hsn: "9403",
    hsnConfirmed: true,
    items: [{ name: "Tea Table", qty: 400, unit: "pcs", rate: 0.25, gstRate: 18, amount: 100 }],
    ...over,
  };
}

test("purchase summary is short and has Confirm / Edit / Cancel", () => {
  const draft = teaTable();
  const text = purchaseSummaryText(draft);
  assert.match(text, /Purchase — check karein/);
  assert.match(text, /Party: Sharma Furniture/);
  assert.match(text, /Tea Table/);
  assert.match(text, /400 pcs/);
  assert.match(text, /Taxable: ₹100/);
  assert.match(text, /GST 18%: ₹18/);
  assert.match(text, /Total: ₹118/);
  assert.match(text, /Payment: Bank/);
  assert.doesNotMatch(text, /Dr\/Cr/);
  assert.doesNotMatch(text, /Stock will increase/);
  const prepared = preparePurchaseConfirm(draft, "intake1234");
  assert.deepEqual(prepared.buttons.map((b) => b.title), ["Confirm Purchase", "Edit Purchase", "Cancel"]);
  assert.equal(purchaseReadyToSave(prepared.draft), false);
});

test("stock and payment are separate short messages", () => {
  const draft = teaTable();
  assert.match(purchaseStockText(draft), /Stock update/);
  assert.match(purchaseStockText(draft), /\+400 pcs/);
  assert.match(purchaseStockText(draft), /Tea Table/);
  assert.match(purchasePaymentText(draft), /Payment \/ bank/);
  assert.match(purchasePaymentText(draft), /Bank se jayegi/);
  assert.doesNotMatch(purchasePaymentText(draft), /Dr\/Cr/);
});

test("purchase is not saved until summary, stock, payment and GSTIN are confirmed", () => {
  let draft = preparePurchaseConfirm(teaTable(), "intake1234").draft;
  const summary = applyPurchaseConfirmTurn(draft, "confirm_purchase:intake1234", "intake1234");
  assert.equal(summary.handled, true);
  if (!summary.handled || "save" in summary || "cancel" in summary) throw new Error("expected stock step");
  draft = summary.draft;
  assert.match(summary.text, /Stock update/);
  assert.match(summary.text, /Tea Table/);
  assert.deepEqual(summary.buttons.map((b) => b.title), ["Confirm Stock Update", "Edit Quantity", "Do Not Update Stock"]);
  assert.equal(purchaseReadyToSave(draft), false);

  const stock = applyPurchaseConfirmTurn(draft, "confirm_stock:intake1234", "intake1234");
  if (!stock.handled || "save" in stock || "cancel" in stock) throw new Error("expected payment step");
  draft = stock.draft;
  assert.match(stock.text, /Bank se jayegi/);
  assert.deepEqual(stock.buttons.map((b) => b.title), ["Confirm Payment", "Change Payment Mode", "Skip Payment Entry"]);

  const pay = applyPurchaseConfirmTurn(draft, "confirm_pay:intake1234", "intake1234");
  if (!pay.handled || "save" in pay || "cancel" in pay) throw new Error("expected GSTIN step");
  draft = pay.draft;
  assert.match(pay.text, /GSTIN \/ ITC/);
  assert.match(pay.text, /Supplier ka GSTIN/);
  assert.deepEqual(pay.buttons.map((b) => b.title), ["Enter GSTIN", "Skip GSTIN", "No GST Bill"]);
  assert.equal(purchaseReadyToSave(draft), false);

  const skip = applyPurchaseConfirmTurn(draft, "skip_gstin:intake1234", "intake1234");
  if (!skip.handled || !("save" in skip) || !skip.save) throw new Error("expected save after GSTIN skip");
  assert.equal(purchaseReadyToSave(skip.draft), true);
});

test("Do Not Update Stock and Skip Payment Entry still wait for remaining confirms", () => {
  const draft = preparePurchaseConfirm(teaTable({ gstRate: 0, hsnSkipped: true }), "intake1234").draft;
  const summary = applyPurchaseConfirmTurn(draft, "haan", "intake1234");
  if (!summary.handled || "save" in summary || "cancel" in summary) throw new Error("stock");
  const stock = applyPurchaseConfirmTurn(summary.draft, "skip_stock:intake1234", "intake1234");
  if (!stock.handled || "save" in stock || "cancel" in stock) throw new Error("payment");
  assert.equal(stock.draft.skipStockUpdate, true);
  const pay = applyPurchaseConfirmTurn(stock.draft, "skip_pay:intake1234", "intake1234");
  if (!pay.handled || !("save" in pay) || !pay.save) throw new Error("save");
  assert.equal(pay.draft.skipPaymentEntry, true);
  assert.equal(pay.draft.mode, "Credit");
});
