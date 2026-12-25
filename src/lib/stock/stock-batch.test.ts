import assert from "node:assert/strict";
import { test } from "node:test";

import { applyMultiBatchTurn, batchHsnChoicePrompt, itemHsnState } from "./batch-flow";
import { readMultiStockAdds } from "./multi-add";
import {
  batchHsnChoiceButtons,
  batchSavedWithoutHsnMessage,
  canSaveBatchItem,
  newBatchItem,
  sanitizeStockCategory,
  stockBatchButtons,
  stockBatchCardText,
  type StockMultiBatchAction,
} from "./stock-batch";

const SCENARIO = `bed 50 pcs purchase 20000 sale 25000
table 100 pcs purchase 2500 sale 3000
cooler 200 pcs purchase 12000 sale 15000`;

const ORIGINAL_SENTENCE = `mujhe stock add karn hai
${SCENARIO}`;

function batchFrom(text: string): { action: StockMultiBatchAction; intakeId: string } {
  const parsed = readMultiStockAdds(text);
  assert.ok(parsed);
  assert.equal(parsed!.specs.length, 3);
  const intakeId = "intakeCooler1";
  const items = parsed!.specs.map((spec, index) => newBatchItem(spec, ["bed1", "table1", "cooler1"][index]));
  return {
    intakeId,
    action: { op: "add_item_multi", category: parsed!.category, items },
  };
}

function coolerOf(action: StockMultiBatchAction) {
  return action.items.find((row) => /cooler/i.test(row.spec.name))!;
}

test("batch cards always show Save Stock, Edit, and Cancel", () => {
  const buttons = stockBatchButtons("intake123", "item123", false);
  assert.deepEqual(
    buttons.map((button) => button.title),
    ["Save Stock", "Edit", "Cancel"],
  );
});

test("cooler does not inherit the original multi-item sentence as category", () => {
  const parsed = readMultiStockAdds(ORIGINAL_SENTENCE);
  assert.ok(parsed);
  const cooler = parsed!.specs.find((spec) => /cooler/i.test(spec.name));
  assert.ok(cooler);
  assert.equal(sanitizeStockCategory(ORIGINAL_SENTENCE, parsed!.specs.map((spec) => spec.name)), "");
  assert.equal(cooler!.category, "");
  assert.equal(parsed!.category, "");
  for (const spec of parsed!.specs) {
    assert.equal(spec.category, "");
    assert.ok(!spec.category.toLowerCase().includes("mujhe"));
    assert.ok(!spec.category.toLowerCase().includes("purchase"));
  }
  const card = stockBatchCardText(cooler!, { index: 3, total: 3 });
  assert.doesNotMatch(card, /Category:/i);
  assert.doesNotMatch(card, /mujhe stock add/i);
});

test("Save Stock on cooler with missing HSN sends exactly one HSN prompt, no card", () => {
  const { action, intakeId } = batchFrom(SCENARIO);
  const cooler = coolerOf(action);
  assert.equal(canSaveBatchItem(cooler.spec), false);
  const save = applyMultiBatchTurn(action, {
    body: "save_stock:" + intakeId + ":" + cooler.id,
    eventId: "wamid.save.1",
  });
  assert.equal(save.duplicate, false);
  assert.equal(save.saves.length, 0);
  assert.equal(save.replies.length, 1);
  const reply = save.replies[0]!;
  assert.equal(reply.kind, "buttons");
  if (reply.kind !== "buttons") throw new Error("expected buttons");
  assert.equal(reply.text, batchHsnChoicePrompt(cooler.spec.name));
  assert.deepEqual(
    reply.buttons.map((button) => button.title),
    ["HSN likhein", "Category bataun", "Skip HSN & Save"],
  );
  assert.equal(save.replies.filter((row) => row.kind === "card").length, 0);
  assert.equal(itemHsnState(save.action.items.find((row) => row.id === cooler.id)!), "awaiting_hsn_choice");
  assert.equal(save.action.items.find((row) => /table/i.test(row.spec.name))?.status, "needs_hsn");
  assert.equal(save.action.items.find((row) => /bed/i.test(row.spec.name))?.status, "needs_hsn");
});

test("Skip HSN & Save saves only cooler once; duplicate webhook is a no-op", () => {
  const { action, intakeId } = batchFrom(SCENARIO);
  const cooler = coolerOf(action);
  const afterPrompt = applyMultiBatchTurn(action, {
    body: "save_stock:" + intakeId + ":" + cooler.id,
    eventId: "wamid.save.1",
  });
  const skip = applyMultiBatchTurn(afterPrompt.action, { body: "hsn_skip", eventId: "wamid.skip.1" });
  assert.equal(skip.saves.length, 1);
  assert.equal(skip.saves[0]!.itemId, cooler.id);
  assert.equal(skip.saves[0]!.spec.hsnSkipped, true);
  assert.equal(skip.replies.length, 1);
  assert.equal(skip.replies[0]!.kind, "text");
  if (skip.replies[0]!.kind !== "text") throw new Error("expected text");
  assert.equal(skip.replies[0]!.text, batchSavedWithoutHsnMessage(cooler.spec.name));
  assert.match(skip.replies[0]!.text, /Cooler/i);
  const savedCooler = skip.action.items.find((row) => row.id === cooler.id)!;
  assert.equal(savedCooler.status, "saved");
  const table = skip.action.items.find((row) => /table/i.test(row.spec.name))!;
  const bed = skip.action.items.find((row) => /bed/i.test(row.spec.name))!;
  assert.equal(table.status, "needs_hsn");
  assert.equal(bed.status, "needs_hsn");
  assert.equal(table.spec.hsnSkipped, undefined);
  assert.equal(bed.spec.hsnSkipped, undefined);

  const dupSkip = applyMultiBatchTurn(skip.action, { body: "hsn_skip", eventId: "wamid.skip.1" });
  assert.equal(dupSkip.duplicate, true);
  assert.equal(dupSkip.saves.length, 0);
  assert.equal(dupSkip.replies.length, 0);
  assert.equal(dupSkip.action.items.filter((row) => row.status === "saved").length, 1);

  const dupSave = applyMultiBatchTurn(afterPrompt.action, {
    body: "save_stock:" + intakeId + ":" + cooler.id,
    eventId: "wamid.save.1",
  });
  assert.equal(dupSave.duplicate, true);
  assert.equal(dupSave.replies.length, 0);
  assert.equal(dupSave.saves.length, 0);
});

test("HSN choice buttons include Skip HSN & Save", () => {
  assert.deepEqual(
    batchHsnChoiceButtons().map((button) => button.title),
    ["HSN likhein", "Category bataun", "Skip HSN & Save"],
  );
});
