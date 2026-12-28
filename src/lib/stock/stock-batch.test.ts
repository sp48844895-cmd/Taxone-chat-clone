import assert from "node:assert/strict";
import { test } from "node:test";

import { applyMultiBatchTurn, batchHsnChoicePrompt, itemHsnState } from "./batch-flow";
import { isFreshMultiStockAdd, readMultiStockAdds } from "./multi-add";
import {
  AMBIGUOUS_SAVE_STOCK,
  batchHsnChoiceButtons,
  batchSavedWithoutHsnMessage,
  canSaveBatchItem,
  newBatchItem,
  parseStockBatchButton,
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

const OFFICE_CHAIR_LIST = `Stock mein add karo:
1. Office Chair 100 pc, cost 1500 per pc, sale 2000 per pc.
2. Computer Table 40 pc, cost 4500 per pc, sale 5500 per pc.
3. Revolving Chair 25 pc, cost 3500 per pc, sale 4200 per pc.`;

test("new numbered stock list is a fresh multi-add, not an HSN answer", () => {
  assert.equal(isFreshMultiStockAdd(OFFICE_CHAIR_LIST), true);
  const parsed = readMultiStockAdds(OFFICE_CHAIR_LIST);
  assert.ok(parsed);
  assert.equal(parsed!.specs.length, 3);
  assert.deepEqual(
    parsed!.specs.map((spec) => spec.name),
    ["Office Chair", "Computer Table", "Revolving Chair"],
  );
  for (const spec of parsed!.specs) {
    assert.doesNotMatch(spec.name, /^\d/);
    assert.doesNotMatch(spec.name, /per\s*pc/i);
  }
  const { action, intakeId } = batchFrom(SCENARIO);
  const cooler = coolerOf(action);
  const afterSave = applyMultiBatchTurn(action, {
    body: "save_stock:" + intakeId + ":" + cooler.id,
    eventId: "wamid.save.cooler",
  });
  const afterTitle = applyMultiBatchTurn(afterSave.action, { body: "HSN likhein", eventId: "wamid.hsn.title" });
  assert.equal(afterTitle.kind, "handled");
  assert.equal(itemHsnState(afterTitle.action.items.find((row) => row.id === cooler.id)!), "awaiting_hsn_code");
});

test("legacy hsnPhase=ask without hsnState still accepts a 4-digit HSN", () => {
  const { action } = batchFrom(SCENARIO);
  const cooler = coolerOf(action);
  const legacy: StockMultiBatchAction = {
    ...action,
    focusId: cooler.id,
    items: action.items.map((row) =>
      row.id === cooler.id
        ? { ...row, spec: { ...row.spec, hsnPhase: "ask" as const }, status: "needs_hsn" }
        : row,
    ),
  };
  const typed = applyMultiBatchTurn(legacy, { body: "9403", eventId: "wamid.hsn.9403" });
  assert.equal(typed.kind, "handled");
  assert.equal(typed.saves.length, 1);
  assert.equal(typed.saves[0]!.spec.hsn, "9403");
  assert.equal(typed.saves[0]!.spec.name, cooler.spec.name);
});

test("gibberish during an open batch replies instead of staying silent", () => {
  const { action, intakeId } = batchFrom(SCENARIO);
  const cooler = coolerOf(action);
  const afterSave = applyMultiBatchTurn(action, {
    body: "save_stock:" + intakeId + ":" + cooler.id,
    eventId: "wamid.save.cooler2",
  });
  const noise = applyMultiBatchTurn(afterSave.action, { body: "hmm", eventId: "wamid.noise" });
  assert.equal(noise.kind, "handled");
  assert.equal(noise.replies.length, 1);
  assert.equal(noise.saves.length, 0);
});

function officeChairBatch(): { action: StockMultiBatchAction; intakeId: string } {
  const parsed = readMultiStockAdds(OFFICE_CHAIR_LIST);
  assert.ok(parsed);
  assert.deepEqual(
    parsed!.specs.map((spec) => spec.name),
    ["Office Chair", "Computer Table", "Revolving Chair"],
  );
  const intakeId = "intakeChair1";
  const ids = ["chair1xx", "table1xx", "revolve1"];
  return {
    intakeId,
    action: {
      op: "add_item_multi",
      category: parsed!.category,
      items: parsed!.specs.map((spec, index) => newBatchItem(spec, ids[index])),
    },
  };
}

function officeCardCopy(action: StockMultiBatchAction, itemId: string, index: number): string {
  const item = action.items.find((row) => row.id === itemId)!;
  return stockBatchCardText(item.spec, { index, total: action.items.length }) + "\nSave Stock";
}

test("Office Chair transcript: names, unique Save payloads, per-item HSN, no first-item trap", () => {
  const { action, intakeId } = officeChairBatch();
  const [chair, table, revolving] = action.items;
  assert.equal(chair!.spec.name, "Office Chair");
  assert.equal(table!.spec.name, "Computer Table");
  assert.equal(revolving!.spec.name, "Revolving Chair");

  const chairBtns = stockBatchButtons(intakeId, chair!.id, false);
  const tableBtns = stockBatchButtons(intakeId, table!.id, false);
  const revolvingBtns = stockBatchButtons(intakeId, revolving!.id, false);
  const saveIds = [chairBtns, tableBtns, revolvingBtns].map((buttons) => buttons[0]!.id);
  assert.deepEqual(saveIds, [
    "save_stock:" + intakeId + ":" + chair!.id,
    "save_stock:" + intakeId + ":" + table!.id,
    "save_stock:" + intakeId + ":" + revolving!.id,
  ]);
  assert.equal(new Set(saveIds).size, 3);
  for (const id of saveIds) {
    const parsed = parseStockBatchButton(id);
    assert.ok(parsed);
    assert.equal(parsed!.kind, "save");
  }

  const tap = (itemId: string, eventId: string, from = action) =>
    applyMultiBatchTurn(from, { body: "save_stock:" + intakeId + ":" + itemId, eventId });

  for (const row of [
    { item: chair!, eventId: "wamid.save.chair" },
    { item: table!, eventId: "wamid.save.table" },
    { item: revolving!, eventId: "wamid.save.revolve" },
  ]) {
    const result = tap(row.item.id, row.eventId);
    assert.equal(result.duplicate, false);
    assert.equal(result.saves.length, 0);
    assert.equal(result.replies.length, 1);
    const reply = result.replies[0]!;
    assert.equal(reply.kind, "buttons");
    if (reply.kind !== "buttons") throw new Error("expected HSN buttons");
    assert.equal(reply.text, batchHsnChoicePrompt(row.item.spec.name));
    assert.match(reply.text, new RegExp("^" + row.item.spec.name + " ka HSN"));
    assert.doesNotMatch(reply.text, /ke card par Save Stock dabayein/);
    if (row.item.id !== chair!.id) {
      assert.doesNotMatch(reply.text, /Office Chair/);
    }
  }

  const copiedTable = applyMultiBatchTurn(action, {
    body: officeCardCopy(action, table!.id, 2),
    eventId: "wamid.copy.table",
  });
  assert.equal(copiedTable.saves.length, 0);
  assert.equal(copiedTable.replies.length, 1);
  assert.equal(copiedTable.replies[0]!.kind, "text");
  if (copiedTable.replies[0]!.kind === "text") {
    assert.equal(copiedTable.replies[0]!.text, AMBIGUOUS_SAVE_STOCK);
  }
  assert.equal(copiedTable.action.items.find((row) => row.id === chair!.id)?.status, "needs_hsn");
  assert.equal(copiedTable.action.focusId, undefined);

  const titleOnly = applyMultiBatchTurn(action, { body: "Save Stock", eventId: "wamid.title.save" });
  assert.equal(titleOnly.saves.length, 0);
  assert.equal(titleOnly.replies.length, 1);
  if (titleOnly.replies[0]!.kind === "text") {
    assert.equal(titleOnly.replies[0]!.text, AMBIGUOUS_SAVE_STOCK);
  }

  const first = tap(chair!.id, "wamid.save.chair.once");
  const replay = applyMultiBatchTurn(first.action, {
    body: "save_stock:" + intakeId + ":" + chair!.id,
    eventId: "wamid.save.chair.once",
  });
  assert.equal(replay.duplicate, true);
  assert.equal(replay.replies.length, 0);
  assert.equal(replay.saves.length, 0);
  assert.equal(first.action.items.filter((row) => row.status === "saved").length, 0);
  assert.equal(itemHsnState(first.action.items.find((row) => row.id === chair!.id)!), "awaiting_hsn_choice");
});

test("legacy per-pc names on an open batch are cleaned on the next Save tap", () => {
  const { action, intakeId } = officeChairBatch();
  const dirty: StockMultiBatchAction = {
    ...action,
    items: action.items.map((row) => ({ ...row, spec: { ...row.spec, name: row.spec.name + " per pc." } })),
  };
  const table = dirty.items[1]!;
  const result = applyMultiBatchTurn(dirty, {
    body: "save_stock:" + intakeId + ":" + table.id,
    eventId: "wamid.legacy.table",
  });
  const reply = result.replies[0]!;
  assert.equal(reply.kind, "buttons");
  if (reply.kind !== "buttons") throw new Error("expected HSN buttons");
  assert.equal(reply.text, batchHsnChoicePrompt("Computer Table"));
  assert.equal(result.action.items[1]!.spec.name, "Computer Table");
});

test("desk thread body with Save Stock payload saves the clicked item, not the first", () => {
  const { action, intakeId } = officeChairBatch();
  const table = action.items[1]!;
  const thread = [
    stockBatchCardText(table.spec, { index: 2, total: 3 }),
    "",
    "*Options (button dabayein):*",
    "• Save Stock",
    "save_stock:" + intakeId + ":" + table.id,
    "• Edit",
    "edit_stock:" + intakeId + ":" + table.id,
    "• Cancel",
    "cancel_stock:" + intakeId + ":" + table.id,
    "",
    "Save Stock",
  ].join("\n");
  const result = applyMultiBatchTurn(action, { body: thread, eventId: "wamid.thread.table" });
  assert.equal(result.saves.length, 0);
  assert.equal(result.replies.length, 1);
  const reply = result.replies[0]!;
  assert.equal(reply.kind, "buttons");
  if (reply.kind !== "buttons") throw new Error("expected HSN buttons");
  assert.equal(reply.text, batchHsnChoicePrompt("Computer Table"));
  assert.doesNotMatch(reply.text, /Office Chair/);
  assert.doesNotMatch(reply.text, /ke card par Save Stock dabayein/);
  assert.equal(result.action.focusId, table.id);
});
