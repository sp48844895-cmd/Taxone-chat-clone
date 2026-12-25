import assert from "node:assert/strict";
import test from "node:test";

import { emptyEntryDraft, nextQuestion, type EntryDraft } from "./nlu";
import { isTaxableKind, missingFields, movesStockKind, needsModeKind, needsPartyKind, ruleFor, STOCK_ITEM_RULE, VOUCHER_RULES } from "./voucher-rules";

function draftOf(patch: Partial<EntryDraft>): EntryDraft {
  return { ...emptyEntryDraft("test"), ...patch } as EntryDraft;
}

test("every voucher kind states its own rule", () => {
  for (const [kind, rule] of Object.entries(VOUCHER_RULES)) {
    assert.ok(rule.label, kind + " needs a label");
    assert.ok(rule.required.length > 0, kind + " needs at least one required field");
    assert.ok(rule.guidance.length > 20, kind + " needs guidance for the wording prompt");
  }
});

test("goods entries move stock and carry tax, money entries do not", () => {
  assert.equal(movesStockKind("sale"), true);
  assert.equal(movesStockKind("purchase"), true);
  assert.equal(movesStockKind("receipt"), false);
  assert.equal(movesStockKind("payment"), false);
  assert.equal(isTaxableKind("sale"), true);
  assert.equal(isTaxableKind("credit_note"), true);
  assert.equal(isTaxableKind("receipt"), false);
  assert.equal(isTaxableKind("contra"), false);
});

test("contra and journal need no party; everything else does", () => {
  assert.equal(needsPartyKind("contra"), false);
  assert.equal(needsPartyKind("journal"), false);
  assert.equal(needsPartyKind("sale"), true);
  assert.equal(needsPartyKind("receipt"), true);
});

test("payment mode applies to sale, purchase, receipt and payment only", () => {
  assert.deepEqual(
    (["sale", "purchase", "receipt", "payment", "contra", "journal", "credit_note", "debit_note"] as const).filter(needsModeKind),
    ["sale", "purchase", "receipt", "payment"],
  );
});

test("a receipt is never asked for HSN or GST", () => {
  const rule = ruleFor("receipt")!;
  assert.equal(rule.required.includes("hsn"), false);
  assert.equal(rule.required.includes("gstRate"), false);
  const complete = draftOf({ kind: "receipt", party: "Rahul", amount: 5000, mode: "Cash" });
  assert.equal(nextQuestion(complete), null);
});

test("a purchase must settle resale vs fixed asset, a sale must not be asked it", () => {
  assert.equal(ruleFor("purchase")!.required.includes("purchasePurpose"), true);
  assert.equal(ruleFor("sale")!.required.includes("purchasePurpose"), false);
  const purchase = draftOf({
    kind: "purchase",
    party: "Sharma",
    amount: 1000,
    gstRate: 18,
    mode: "Cash",
    hsn: "6091",
    hsnConfirmed: true,
    purchasePurpose: "",
  });
  assert.equal(nextQuestion(purchase)?.field, "purchasePurpose");
});

test("missingFields reports what the rule still wants, in rule order", () => {
  const bare = draftOf({ kind: "sale" });
  const missing = missingFields(bare, false);
  assert.ok(missing.includes("party"));
  assert.ok(missing.includes("amount"));
  assert.ok(!missing.includes("hsn"), "HSN is optional until user opens HSN flow or confirm card");
  assert.ok(missing.includes("mode"));
  assert.ok(missing.indexOf("party") < missing.indexOf("mode"), "party is worth asking before payment mode");

  const settled = draftOf({ kind: "sale", party: "Dream Furniture", amount: 21000, gstRate: 18, mode: "Credit", hsn: "6091", hsnConfirmed: true });
  assert.deepEqual(missingFields(settled, true), []);
});

test("quantity, unit and rate are asked only once a product is named", () => {
  const lumpSum = draftOf({ kind: "sale", party: "Dream Furniture", amount: 21000, gstRate: 18, mode: "Cash", hsn: "6091", hsnConfirmed: true });
  assert.deepEqual(missingFields(lumpSum, true), [], "a lump-sum sale is a valid voucher on its own");

  const withItem = draftOf({
    ...lumpSum,
    amount: null,
    items: [{ name: "Chair", qty: 50, unit: "", rate: null, gstRate: 18, amount: null }],
  });
  const missing = missingFields(withItem, true);
  assert.ok(missing.includes("unit"), "a counted product needs its unit");
  assert.ok(missing.includes("rate"), "a counted product needs a per-unit rate");
});

test("a new stock item states its own rule: unit, quantity and rate (HSN optional)", () => {
  assert.deepEqual(STOCK_ITEM_RULE.required, ["item", "unit", "qty", "rate"]);
});

test("a sale with everything stated asks nothing", () => {
  const complete = draftOf({
    kind: "sale",
    party: "Dream Furniture",
    amount: 21000,
    gstRate: 18,
    mode: "Cash",
    hsn: "6091",
    hsnConfirmed: true,
    items: [{ name: "Chair", qty: 50, unit: "pcs", rate: 350, gstRate: 18, amount: 17500 }],
  });
  assert.equal(nextQuestion(complete), null);
});

test("a multi-item sale needs every line priced before it can save", () => {
  const partial = draftOf({
    kind: "sale",
    party: "Ramesh",
    gstRate: 18,
    mode: "Credit",
    items: [
      { name: "Dairy", qty: 50, unit: "pcs", rate: 80, gstRate: null, amount: 4000 },
      { name: "Glass", qty: 20, unit: "box", rate: null, gstRate: null, amount: null },
    ],
  });
  const missing = missingFields(partial, true);
  assert.ok(missing.includes("rate") || missing.includes("amount"));

  const complete = draftOf({
    ...partial,
    amount: 24000,
    items: [
      { name: "Dairy", qty: 50, unit: "pcs", rate: 80, gstRate: null, amount: 4000 },
      { name: "Glass", qty: 20, unit: "box", rate: 1000, gstRate: null, amount: 20000 },
    ],
  });
  assert.equal(nextQuestion(complete), null);
});
