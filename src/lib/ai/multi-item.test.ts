import assert from "node:assert/strict";
import test from "node:test";

import { understandLiveTurn } from "./live-turn";

function reply(input: Record<string, unknown>) {
  return (async () => ({
    ok: true,
    status: 200,
    json: async () => ({ content: [{ type: "tool_use", input }] }),
    text: async () => "",
  })) as never;
}

async function turnFrom(input: Record<string, unknown>) {
  const prev = { mode: process.env.AI_MODE, key: process.env.ANTHROPIC_API_KEY };
  process.env.AI_MODE = "live";
  process.env.ANTHROPIC_API_KEY = "test-key";
  try {
    const res = await understandLiveTurn(
      { message: "test", draft: null, draftKind: null, history: [], businessContext: "" },
      { fetchImpl: reply(input) },
    );
    assert.equal(res.ok, true);
    return res.ok ? res.turn : null;
  } finally {
    process.env.AI_MODE = prev.mode;
    process.env.ANTHROPIC_API_KEY = prev.key;
  }
}

test("a message naming several products returns every one of them", async () => {
  const turn = await turnFrom({
    action: "update_draft",
    intent: "sale",
    party: "Ramesh",
    items: [
      { name: "Dairy", qty: 50, unit: "pcs", unit_rate: null },
      { name: "Glass", qty: 20, unit: "box", unit_rate: null },
    ],
  });
  assert.equal(turn?.items?.length, 2);
  assert.deepEqual(
    turn?.items?.map((l) => [l.name, l.qty, l.unit]),
    [
      ["Dairy", 50, "pcs"],
      ["Glass", 20, "box"],
    ],
  );
  assert.equal(turn?.party, "Ramesh");
});

test("a per-product rate stays on its own product", async () => {
  const turn = await turnFrom({
    action: "update_draft",
    intent: "purchase",
    items: [
      { name: "Cement", qty: 10, unit: "bag", unit_rate: 350 },
      { name: "Rod", qty: 5, unit: "pcs", unit_rate: 200 },
    ],
  });
  assert.deepEqual(
    turn?.items?.map((l) => [l.name, l.unitRate]),
    [
      ["Cement", 350],
      ["Rod", 200],
    ],
  );
});

test("many products in one message all survive", async () => {
  const names = ["Chair", "Table", "Sofa", "Bed", "Lamp", "Rug", "Desk"];
  const turn = await turnFrom({
    action: "update_draft",
    intent: "sale",
    items: names.map((name, i) => ({ name, qty: i + 1, unit: "pcs", unit_rate: null })),
  });
  assert.equal(turn?.items?.length, names.length);
  assert.deepEqual(turn?.items?.map((l) => l.name), names);
});

test("a single product still uses the plain fields and leaves items null", async () => {
  const turn = await turnFrom({ action: "update_draft", intent: "sale", item_name: "Chair", qty: 10, unit: "pcs" });
  assert.equal(turn?.items, null);
  assert.equal(turn?.itemName, "Chair");
  assert.equal(turn?.qty, 10);
});

test("filler item names are dropped from the list, not carried into the bill", async () => {
  const turn = await turnFrom({
    action: "update_draft",
    intent: "sale",
    items: [{ name: "Dairy", qty: 50, unit: "pcs" }, { name: "hai", qty: 2, unit: null }],
  });
  assert.deepEqual(turn?.items?.map((l) => l.name), ["Dairy"]);
});
