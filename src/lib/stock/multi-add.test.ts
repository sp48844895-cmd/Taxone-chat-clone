import assert from "node:assert/strict";
import { test } from "node:test";

import { applySpecHsnReply } from "@/lib/accounting/hsn-flow";
import { batchHsnChoiceButtons, canSaveBatchItem, purchaseLineTotal, saleLineTotal, stockBatchButtons } from "./stock-batch";
import { readHinglishStockClause, readMultiStockAdds, splitStockProductClauses } from "./multi-add";
import { readStockCommand } from "./parse";

const USER_MSG = `mujhe stock add karn hai
bad 50pc per pc mujhe pada 20000 aur mai sele karunga isko 25000 me
table 100pc per pc mujhe pada 2500 me aur mai isko sale karunga 3000 me
cooler 200 pc per pc mere ko pada 12000 me mai isko sale karunga 15000 me`;

test("splitStockProductClauses: inline Hinglish list", () => {
  const parts = splitStockProductClauses(USER_MSG);
  assert.equal(parts.length, 3);
});

test("readMultiStockAdds: bed table cooler with purchase and sale totals", () => {
  const batch = readMultiStockAdds(USER_MSG);
  assert.ok(batch);
  assert.equal(batch!.specs.length, 3);
  const names = batch!.specs.map((s) => s.name.toLowerCase());
  assert.ok(names.some((n) => n.includes("bad") || n.includes("bed")));
  assert.ok(names.some((n) => n.includes("table")));
  assert.ok(names.some((n) => n.includes("cooler")));
  const bed = batch!.specs.find((s) => /bad|bed/i.test(s.name))!;
  assert.equal(bed.opening, 50);
  assert.equal(purchaseLineTotal(bed), 20000);
  assert.equal(saleLineTotal(bed), 25000);
  const table = batch!.specs.find((s) => /table/i.test(s.name))!;
  assert.equal(table.opening, 100);
  assert.equal(purchaseLineTotal(table), 2500);
  assert.equal(saleLineTotal(table), 3000);
});

test("readStockCommand returns add_item_batch for multi inline stock add", () => {
  const cmd = readStockCommand(USER_MSG, [], new Date("2026-12-19T06:00:00Z"));
  assert.equal(cmd?.kind, "add_item_batch");
  if (cmd?.kind === "add_item_batch") assert.equal(cmd.specs.length, 3);
});

test("HSN blocks single batch item save until provided", () => {
  const spec = readHinglishStockClause("bed 10 pcs purchase pada 1000 sale 1200")!;
  assert.ok(spec);
  assert.equal(canSaveBatchItem(spec), false);
  const withHsn = { ...spec, hsn: "9401", hsnConfirmed: true };
  assert.equal(canSaveBatchItem(withHsn), true);
  assert.equal(canSaveBatchItem({ ...spec, hsnSkipped: true }), true);
});

test("batch cards keep Save Stock visible when HSN is required", () => {
  const buttons = stockBatchButtons("intake123", "item123", false);
  assert.deepEqual(buttons.map((button) => button.title), ["Save Stock", "Edit", "Cancel"]);
});

test("Save without HSN: hsn_skip settles only that item for save", () => {
  const spec = readHinglishStockClause("cooler 5 pcs purchase pada 500 sale 600")!;
  assert.ok(spec);
  assert.equal(canSaveBatchItem(spec), false);
  const skipped = applySpecHsnReply({ ...spec, hsnPhase: "options" }, "hsn_skip");
  assert.ok(skipped);
  assert.equal(skipped.spec.hsnSkipped, true);
  assert.equal(canSaveBatchItem(skipped.spec), true);
  assert.equal(batchHsnChoiceButtons().length, 3);
});
