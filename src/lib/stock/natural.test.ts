import assert from "node:assert/strict";
import { test } from "node:test";

import { isAffirmativeConfirm, isNegativeCancel } from "@/lib/desk/confirm";
import { readStockDraftReplyWithAi } from "@/lib/stock/ai";
import type { FetchLike } from "@/lib/desk/nlu-ai";

import { applySpecEdit, readSpecEdit } from "./parse";
import { isNaturalItemSentence, readNaturalItem } from "./natural";

const emptySpec = { name: "", unit: "pcs", salePrice: null, purchasePrice: null, opening: null, lowStock: null, hsn: "", gstRate: null, sku: "", category: "", aliases: [] };

test("natural sentence gives name, rate and opening stock in one turn", () => {
  const text = "bottoles hai per bottlers 12 rupes and i have 2000 bottols";
  assert.equal(isNaturalItemSentence(text), true);
  const read = readNaturalItem(text);
  assert.deepEqual([read?.name, read?.salePrice, read?.opening, read?.unit], ["Bottles", 12, 2000, "bottle"]);
  const spec = applySpecEdit(emptySpec, read!);
  assert.deepEqual([spec.name, spec.salePrice, spec.opening], ["Bottles", 12, 2000]);
});

test("other natural Hinglish sentences", () => {
  const cement = readNaturalItem("mere paas 500 bag cement hai 350 rupaye ka");
  assert.deepEqual([cement?.name, cement?.salePrice, cement?.opening, cement?.unit], ["Cement", 350, 500, "bag"]);
  const more = readNaturalItem("i have 2000 bottols");
  assert.equal(more?.opening, 2000);
  const rice = readNaturalItem("rice 50 kg 40 rs per kg");
  assert.deepEqual([rice?.name, rice?.salePrice, rice?.opening], ["Rice", 40, 50]);
});

test("natural parser does not intercept labelled edits, pack specs, movements or commands", () => {
  for (const text of [
    "unit bag",
    "rate 15",
    "stock 500",
    "name cement",
    "naam Cement",
    "ok rate 15 kar do",
    "30 kg ka bag",
    "Cement 1200kg, 30kg per bag, per bag 250 rupaye",
    "cement 300 kg aaya",
    "cash balance",
    "add stock cement",
    "skip",
    "cancel",
    "okay add kar do",
    "bottols",
  ]) {
    assert.equal(isNaturalItemSentence(text), false, text);
  }
  // The existing readers still handle those.
  assert.deepEqual(readSpecEdit("unit bag"), { unit: "bag" });
  assert.deepEqual(readSpecEdit("rate 15"), { salePrice: 15 });
  assert.deepEqual(readSpecEdit("stock 500"), { opening: 500 });
  assert.deepEqual(readSpecEdit("30 kg ka bag"), { packUnit: "bag", packSize: 30, unit: "kg" });
});

test("natural confirmations", () => {
  for (const text of [
    "haan",
    "ha",
    "yes",
    "ok",
    "okay",
    "done",
    "confirm",
    "ji",
    "bilkul",
    "thik hai",
    "theek hai",
    "sahi hai",
    "kar do",
    "save kar do",
    "add kar do",
    "ok add kar do",
    "okay add kar do",
    "ok save kar do",
    "haan save kar do",
    "thik hai kar do",
    "yes add",
    "go ahead",
    "proceed",
    "bana do",
    "daal do",
    "entry kar do",
    "👍",
    "✅",
    "Okay add kar do.",
  ]) {
    assert.equal(isAffirmativeConfirm(text), true, text);
    assert.equal(isNegativeCancel(text), false, text);
  }
});

test("edits are not confirmations", () => {
  for (const text of ["ok rate 15 kar do", "haan date kal kar do", "okay party Ramesh hai", "50000 advance mila", "add stock cement", "rate 15", "i have 2000 bottols", "do", "entry", "save mat karo", "nahi"]) {
    assert.equal(isAffirmativeConfirm(text), false, text);
  }
});

test("natural cancellations", () => {
  for (const text of ["nahi", "no", "cancel", "skip", "chhodo", "chhod do", "mat karo", "nahi mat karo", "rehne do", "baad me", "leave it", "cancel kar do", "❌"]) {
    assert.equal(isNegativeCancel(text), true, text);
  }
  for (const text of ["cement nahi cement hai", "haan", "okay add kar do", "rate 15"]) {
    assert.equal(isNegativeCancel(text), false, text);
  }
});

test("mocked model reads the stock draft reply", async () => {
  const calls: string[] = [];
  const fake: FetchLike = async (_url, init) => {
    calls.push(init.body);
    return {
      ok: true,
      status: 200,
      json: async () => ({ content: [{ type: "tool_use", input: { action: "edit", name: "Bottles", unit: "bottle", sale_rate: 12, opening_qty: 2000 } }] }),
      text: async () => "",
    };
  };
  const settings = { apiKey: "test", mode: "live", model: "", timeoutMs: 5000 };
  const read = await readStockDraftReplyWithAi("bottoles hai per bottlers 12 rupes and i have 2000 bottols", "📦 Naya item (naam abhi nahi diya)", settings, fake);
  assert.deepEqual(read, { action: "edit", name: "Bottles", unit: "bottle", saleRate: 12, openingQty: 2000 });
  assert.equal(calls.length, 1);
  assert.match(calls[0]!, /read_stock_draft_reply/);

  const confirmFake: FetchLike = async () => ({
    ok: true,
    status: 200,
    json: async () => ({ content: [{ type: "tool_use", input: { action: "confirm" } }] }),
    text: async () => "",
  });
  assert.deepEqual(await readStockDraftReplyWithAi("okay add kar do", "draft", settings, confirmFake), { action: "confirm" });

  // Model off: null, so the rules answer.
  assert.equal(await readStockDraftReplyWithAi("bottols", "draft", { ...settings, mode: "mock" }, fake), null);
});
