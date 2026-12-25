import assert from "node:assert/strict";
import { test } from "node:test";

import { applySpecHsnReply } from "@/lib/accounting/hsn-flow";
import {
  batchHsnChoiceButtons,
  batchSavedWithoutHsnMessage,
  canSaveBatchItem,
  stockBatchButtons,
} from "./stock-batch";
import { readHinglishStockClause } from "./multi-add";

function baseSpec() {
  const spec = readHinglishStockClause("bed 10 pcs purchase pada 1000 sale 1200")!;
  assert.ok(spec);
  return spec;
}

test("batch cards always show Save Stock, Edit, and Cancel", () => {
  const buttons = stockBatchButtons("intake123", "item123", false);
  assert.deepEqual(
    buttons.map((button) => button.title),
    ["Save Stock", "Edit", "Cancel"],
  );
  const readyButtons = stockBatchButtons("intake123", "item123", true);
  assert.deepEqual(
    readyButtons.map((button) => button.title),
    ["Save Stock", "Edit", "Cancel"],
  );
});

test("missing HSN blocks canSave until settled", () => {
  const spec = baseSpec();
  assert.equal(canSaveBatchItem(spec), false);
});

test("HSN choice buttons include Skip HSN & Save", () => {
  assert.deepEqual(
    batchHsnChoiceButtons().map((button) => button.title),
    ["HSN likhein", "Category bataun", "Skip HSN & Save"],
  );
});

test("Skip HSN & Save marks skipped and allows batch save", () => {
  const spec = baseSpec();
  const turn = applySpecHsnReply({ ...spec, hsnPhase: "options" }, "hsn_skip");
  assert.ok(turn);
  assert.equal(turn.spec.hsnSkipped, true);
  assert.equal(canSaveBatchItem(turn.spec), true);
});

test("batchSavedWithoutHsnMessage mentions edit later", () => {
  const text = batchSavedWithoutHsnMessage("Table");
  assert.match(text, /Table/);
  assert.match(text, /HSN/);
  assert.match(text, /edit/i);
});