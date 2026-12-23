import assert from "node:assert/strict";
import { test } from "node:test";

import {
  fixedAssetLedger,
  flowImpactLines,
  isFixedAssetLedger,
  purposeFromWords,
  readPurposeAnswer,
  resolvePurchasePurpose,
  TRANSACTION_FLOW_PROMPT,
} from "./transaction-flow";
import { confirmationText, emptyEntryDraft, nextQuestion, type EntryDraft } from "@/lib/desk/nlu";
import { buildDoubleEntry } from "@/lib/accounting/engine";

function purchase(over: Partial<EntryDraft> = {}): EntryDraft {
  return { ...emptyEntryDraft("purchase"), kind: "purchase", amount: 5000, date: "2026-12-21", hsn: "9403", hsnConfirmed: true, ...over };
}

test("business-use words classify a purchase as fixed asset", () => {
  assert.equal(purposeFromWords("office ke liye table kharida", "Table"), "fixed_asset");
  assert.equal(purposeFromWords("dukaan ke liye laptop liya", "Laptop"), "fixed_asset");
  assert.equal(purposeFromWords("shop ke liye AC purchase kiya", "AC"), "fixed_asset");
  assert.equal(purposeFromWords("office ke liye 1 computer 45000 ka kharida, 18% gst, bank se", "Computer"), "fixed_asset");
  assert.equal(purposeFromWords("bechne ke liye 50 mugs kharide", "Mugs"), "resale");
  assert.equal(purposeFromWords("dukaan ke liye 50 mugs kharide", "Mugs"), null);
});

test("purchase purpose resolution follows the diagram", () => {
  // Clearly for business use.
  assert.equal(resolvePurchasePurpose({ kind: "purchase", itemName: "Table", text: "office ke liye table kharida", knownItems: [] }), "fixed_asset");
  // Office use wins even when the item is also sold.
  assert.equal(resolvePurchasePurpose({ kind: "purchase", itemName: "Chair", text: "office ke liye 2 chair kharidi", knownItems: ["Chair"] }), "fixed_asset");
  // Resale words.
  assert.equal(resolvePurchasePurpose({ kind: "purchase", itemName: "Mugs", text: "bechne ke liye 50 mugs kharide", knownItems: [] }), "resale");
  // Existing stock item is the clear resale match.
  assert.equal(resolvePurchasePurpose({ kind: "purchase", itemName: "Chair", text: "10 chair kharida", knownItems: ["Chair"] }), "resale");
  // Ambiguous item not in stock: ask.
  assert.equal(resolvePurchasePurpose({ kind: "purchase", itemName: "Chair", text: "10 chair kharida", knownItems: ["Mugs"] }), "");
  assert.equal(resolvePurchasePurpose({ kind: "purchase", itemName: "Laptop", text: "laptop kharida", knownItems: [] }), "");
  // Ordinary goods: resale.
  assert.equal(resolvePurchasePurpose({ kind: "purchase", itemName: "Cement", text: "ramesh se 20 cement kharida", knownItems: [] }), "resale");
  assert.equal(resolvePurchasePurpose({ kind: "purchase", itemName: null, text: "sharma se 5000 ka maal kharida", knownItems: [] }), "resale");
  // Answer to the question.
  assert.equal(resolvePurchasePurpose({ kind: "purchase", itemName: "Chair", current: "", text: "office ke liye", knownItems: [], answering: true }), "fixed_asset");
  assert.equal(resolvePurchasePurpose({ kind: "purchase", itemName: "Chair", current: "", text: "stock", knownItems: [], answering: true }), "resale");
  // Draft keeps its purpose.
  assert.equal(resolvePurchasePurpose({ kind: "purchase", itemName: "Chair", current: "fixed_asset", text: "18%", knownItems: [] }), "fixed_asset");
  // Claude's purpose is used when the words say nothing.
  assert.equal(resolvePurchasePurpose({ kind: "purchase", itemName: "Chair", fromModel: "fixed_asset", text: "10 chair kharida", knownItems: [] }), "fixed_asset");
  // Not a purchase.
  assert.equal(resolvePurchasePurpose({ kind: "sale", itemName: "Chair", text: "chair bechi", knownItems: [] }), undefined);
  assert.equal(readPurposeAnswer("bechne ke liye"), "resale");
  assert.equal(readPurposeAnswer("fixed asset"), "fixed_asset");
});

test("ambiguous purchase asks resale vs fixed asset, bundled with missing GST and mode", () => {
  const q = nextQuestion(purchase({ party: "Ramesh", items: [{ name: "Chair", qty: 10, unit: "pcs", rate: 500, gstRate: null, amount: 5000 }], purchasePurpose: "" }));
  assert.equal(q?.field, "purchasePurpose");
  assert.match(q!.text, /GST kitna %/);
  assert.match(q!.text, /Cash, Bank \(UPI\) ya Credit/);
  assert.match(q!.text, /bechne ke liye stock hai ya office\/business use ke liye fixed asset/);
  const only = nextQuestion(purchase({ party: "Ramesh", gstRate: 18, mode: "Credit", purchasePurpose: "" }));
  assert.equal(only?.field, "purchasePurpose");
  assert.match(only!.text, /^Ye bechne ke liye stock hai ya office\/business use ke liye fixed asset\?/);
  // Once decided, no purpose question.
  assert.equal(nextQuestion(purchase({ party: "Ramesh", gstRate: 18, mode: "Credit", purchasePurpose: "fixed_asset" })), null);
});

test("confirmation card shows goods vs money impact and the golden rules", () => {
  const asset = confirmationText(purchase({ party: "Croma", amount: 45000, gstRate: 18, mode: "Bank", purchasePurpose: "fixed_asset", items: [{ name: "Computer", qty: 1, unit: "", rate: null, gstRate: null, amount: 45000 }] }));
  assert.match(asset, /Fixed Asset \(Business Use, not resale stock\)/);
  assert.match(asset, /Stock\/Inventory mein nahi jayega/);
  assert.match(asset, /Bank se ₹53,100 jayega/);

  const resale = confirmationText(purchase({ party: "Mug Supplier", gstRate: 12, mode: "Credit", purchasePurpose: "resale", items: [{ name: "Mugs", qty: 50, unit: "pcs", rate: 100, gstRate: null, amount: 5000 }] }));
  assert.match(resale, /Stock \(bechne ke liye maal\): \+50 pcs Mugs/);
  assert.match(resale, /Mug Supplier ko dena \(Payable\) ₹5,600 badhega; Cash\/Bank abhi nahi jayega/);

  const sale = confirmationText({ ...emptyEntryDraft("sale"), kind: "sale", party: "Table House", amount: 3000, gstRate: 0, mode: "Credit", date: "2026-12-21", items: [{ name: "Mugs", qty: 30, unit: "pcs", rate: 100, gstRate: null, amount: 3000 }] });
  assert.match(sale, /Stock: −30 pcs Mugs/);
  assert.match(sale, /Table House se lena \(Receivable\) ₹3,000 badhega; Cash\/Bank abhi nahi badhega/);

  const receipt = flowImpactLines({ kind: "receipt", mode: "Cash", party: "Table House" }, 6000);
  assert.match(receipt[0]!, /Cash \+₹6,000; Table House se lena/);
  const payment = flowImpactLines({ kind: "payment", mode: "Bank", party: "Mug Supplier" }, 5000);
  assert.match(payment[0]!, /Bank −₹5,000; Mug Supplier ko dena/);
});

test("fixed asset purchase is debited to a Fixed Assets ledger", () => {
  assert.equal(fixedAssetLedger("Computer"), "Computer & Office Equipment");
  assert.equal(fixedAssetLedger("Office Chair"), "Furniture & Fixtures");
  assert.equal(fixedAssetLedger("AC"), "Fixed Assets");
  assert.equal(isFixedAssetLedger("Furniture & Fixtures"), true);
  assert.equal(isFixedAssetLedger("Purchase Accounts"), false);
  const de = buildDoubleEntry({ kind: "PURCHASE", party: "Croma", amount: 45000, gstRate: 18, mode: "bank", assetLedger: "Computer & Office Equipment" });
  const dr = de.entries.find((e) => e.side === "DR" && e.ledger === "Computer & Office Equipment");
  assert.ok(dr);
  assert.equal(dr!.group, "Fixed Assets");
  assert.ok(!de.entries.some((e) => e.ledger === "Purchase Accounts"));
  assert.ok(de.entries.some((e) => e.side === "CR" && /bank/i.test(e.ledger)));
  const normal = buildDoubleEntry({ kind: "PURCHASE", party: "Mug Supplier", amount: 5000, gstRate: 12, mode: "credit" });
  assert.ok(normal.entries.some((e) => e.ledger === "Purchase Accounts"));
});

test("knowledge text carries the flow and both golden rules", () => {
  assert.match(TRANSACTION_FLOW_PROMPT, /Fixed Assets/);
  assert.match(TRANSACTION_FLOW_PROMPT, /GOLDEN RULE 1/);
  assert.match(TRANSACTION_FLOW_PROMPT, /GOLDEN RULE 2/);
  assert.match(TRANSACTION_FLOW_PROMPT, /Maya bought 50 mugs/);
});
