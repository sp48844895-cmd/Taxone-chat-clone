import test from "node:test";
import assert from "node:assert/strict";

import { gstRateForHsn, resolveItemHsnAndGst, suggestHsnForProduct } from "@/lib/accounting/hsn";
import { parseButtonAction } from "@/lib/ai/live-turn";
import { classifyBillParties, entryToDraft, singleFacts, type DocEntry } from "@/lib/desk/doc-extract";
import { extractExplicitPrice, hasMoneyWord, priceItemBill } from "@/lib/desk/item-bill";
import { confirmationText, emptyEntryDraft } from "@/lib/desk/nlu";
import { isPdfRequest } from "@/lib/desk/pdf-request";
import { buildInvoice } from "@/lib/invoice/model";
import { stockDraftStep } from "@/lib/stock/intake-step";
import type { ItemSpec } from "@/lib/stock/parse";

test("1. No auto-qty on stock add: opening=null stays at opening step", () => {
  const spec: ItemSpec = {
    name: "iPhone",
    modelName: "15 Pro",
    unit: "",
    salePrice: 80000,
    purchasePrice: 80000,
    opening: null,
    lowStock: null,
    hsn: "8517",
    gstRate: 18,
    sku: "",
    category: "",
    aliases: [],
  };
  assert.equal(stockDraftStep(spec, false), "opening");
});

test("2. Price mistake guard: '3 pound cake ka price 1000rs.' prices at ₹1,000, never ₹3", () => {
  const text = "3 pound cake ka price 1000rs.";
  assert.equal(hasMoneyWord(text), true);
  assert.equal(extractExplicitPrice(text), 1000);
  const res = priceItemBill({
    kind: "sale",
    itemName: "3 pound cake",
    qty: 3,
    unit: "pcs",
    unitRate: null,
    amount: 3,
    amountIsRupees: hasMoneyWord(text),
    rawText: text,
    rows: [],
  });
  assert.equal(res.kind, "priced");
  if (res.kind === "priced") {
    assert.equal(res.amount, 1000);
    assert.equal(res.line.qty, 1);
  }
});

test("3. Model name renders on confirmation cards and invoice PDF model", () => {
  const draft = emptyEntryDraft("sale iphone 15 pro");
  draft.kind = "sale";
  draft.party = "Ramesh Traders";
  draft.amount = 80000;
  draft.gstRate = 18;
  draft.mode = "Bank";
  draft.date = "2026-12-21";
  draft.items = [{ name: "iPhone", modelName: "15 Pro", qty: 1, unit: "pcs", rate: 80000, gstRate: 18, amount: 80000 }];
  const card = confirmationText(draft);
  assert.match(card, /Item: iPhone \(Model: 15 Pro\)/);

  const inv = buildInvoice({
    voucher: {
      kind: "SALES", voucherNumber: "SAL-0010", voucherDate: "2026-12-21",
      partyLedger: "Ramesh Traders", amount: "94400", taxable: "80000", cgst: "7200", sgst: "7200", igst: "",
      gstin: "", status: "PUSHED", source: "WHATSAPP", accountLedger: "Sales Accounts",
    },
    lines: [{ description: "iPhone", modelName: "15 Pro", hsn: "8517", quantity: "1", rate: "80000", amount: "80000", gstRate: "18" }],
    seller: { name: "MetaLink", gstin: "22AAAAA0000A1Z5", phone: "", email: "" },
    buyer: null,
  });
  assert.equal(inv.items[0]?.description, "iPhone (Model: 15 Pro)");
});

test("4. Bill including item on Purchase, Sale, Payment, AND Receipt cards", () => {
  for (const kind of ["purchase", "sale", "payment", "receipt"] as const) {
    const draft = emptyEntryDraft("entry");
    draft.kind = kind;
    draft.party = "Table House";
    draft.amount = 3000;
    draft.gstRate = kind === "sale" || kind === "purchase" ? 12 : null;
    draft.mode = "Cash";
    draft.date = "2026-12-21";
    draft.items = [{ name: "Chair", qty: 10, unit: "pcs", rate: 300, gstRate: 12, amount: 3000 }];
    const card = confirmationText(draft);
    assert.match(card, /Item: Chair/, "Expected item on " + kind + " card");
  }
});

test("5. Item edit on active draft preserves amount instead of corrupting or double-adding", () => {
  const res = priceItemBill({
    kind: "sale",
    itemName: "Table",
    modelName: "Oak Pro",
    qty: null,
    unit: null,
    unitRate: null,
    amount: null,
    existingLine: { name: "Chair", qty: 10, unit: "pcs", rate: 300, amount: 3000 },
    rows: [],
  });
  assert.equal(res.kind, "priced");
  if (res.kind === "priced") {
    assert.equal(res.line.name, "Table");
    assert.equal(res.line.modelName, "Oak Pro");
    assert.equal(res.amount, 3000);
  }
});

test("6. HSN is never auto-assigned from the product name", () => {
  assert.equal(gstRateForHsn("2523"), 28);
  assert.equal(gstRateForHsn("8471"), 18);
  assert.equal(suggestHsnForProduct("3 Pound Cake")?.hsn, "1905");

  const cake = resolveItemHsnAndGst({ name: "3 Pound Cake" });
  assert.equal(cake.hsn, "");
  assert.equal(cake.autoAssigned, false);

  const cement = resolveItemHsnAndGst({ name: "UltraTech Cement" });
  assert.equal(cement.hsn, "");

  const laptop = resolveItemHsnAndGst({ name: "Laptop", modelName: "ThinkPad X1" });
  assert.equal(laptop.hsn, "");

  const override = resolveItemHsnAndGst({ name: "Cake", hsn: "1905", gstRate: 5 });
  assert.equal(override.hsn, "1905");
  assert.equal(override.gstRate, 5);
});

test("7. Bill image OCR: Sold By & Bill To classification and display", () => {
  const base: DocEntry = {
    kind: "purchase",
    date: "2026-12-21",
    party: "",
    gstin: "",
    invoiceNo: "SLS/2026-27/0215",
    soldBy: { name: "MetaLink Vision", gstin: "22AAAAA0000A1Z5", address: "Raipur" },
    billTo: { name: "Green Leaf Fresh Mart", gstin: "22LMNOP9012H1Z8", address: "Bhilai" },
    items: [{ name: "PET Punnet Boxes", qty: 500, unit: "pcs", rate: 11, gstRate: 18, amount: 5500 }],
    taxable: 5500,
    gst: 990,
    total: 6490,
    gstRate: 18,
    mode: "",
  };
  const asSale = classifyBillParties(base, "MetaLink Vision", "22AAAAA0000A1Z5");
  assert.equal(asSale.kind, "sale");
  assert.equal(asSale.party, "Green Leaf Fresh Mart");
  assert.equal(asSale.gstin, "22LMNOP9012H1Z8");

  const asPurchase = classifyBillParties(base, "Green Leaf Fresh Mart", "22LMNOP9012H1Z8");
  assert.equal(asPurchase.kind, "purchase");
  assert.equal(asPurchase.party, "MetaLink Vision");

  const facts = singleFacts(asSale, "Photo");
  assert.match(facts, /Sold By: MetaLink Vision/);
  assert.match(facts, /Bill To: Green Leaf Fresh Mart/);
  const card = confirmationText(entryToDraft(asSale, "image", new Date("2026-12-21")));
  assert.match(card, /Sold By: MetaLink Vision/);
  assert.match(card, /Bill To: Green Leaf Fresh Mart/);
});

test("8. Per-draft Save/Cancel/Kyun buttons & send_pdf button + pdf bhejo", () => {
  assert.deepEqual(parseButtonAction("confirm_draft:cm_abc123"), { kind: "confirm_draft", id: "cm_abc123" });
  assert.deepEqual(parseButtonAction("cancel_draft:cm_xyz789"), { kind: "cancel_draft", id: "cm_xyz789" });
  assert.deepEqual(parseButtonAction("why_draft:cm_abc123"), { kind: "why_draft", id: "cm_abc123" });
  assert.deepEqual(parseButtonAction("send_pdf:vch_0009"), { kind: "send_pdf", id: "vch_0009" });
  assert.equal(parseButtonAction("haan"), null);
  assert.deepEqual(parseButtonAction("confirm_purchase:cm_abc123"), { kind: "confirm_purchase", id: "cm_abc123" });
  assert.deepEqual(parseButtonAction("skip_stock:cm_abc123"), { kind: "skip_stock", id: "cm_abc123" });
  assert.equal(isPdfRequest("Pdf bhejo"), true);
  assert.equal(isPdfRequest("SAL-0009 ka pdf"), true);
});
