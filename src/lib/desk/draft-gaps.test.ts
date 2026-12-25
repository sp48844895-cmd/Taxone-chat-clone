import assert from "node:assert/strict";
import test from "node:test";

import { bundledQuestion } from "./draft-gaps";
import { emptyEntryDraft } from "./nlu";

test("sale with party, item, qty and rate bundles GST and payment mode", () => {
  const draft = {
    ...emptyEntryDraft(),
    kind: "sale" as const,
    party: "Dream Furniture",
    amount: 17500,
    gstRate: null,
    mode: "" as const,
    items: [{ name: "Chair", qty: 50, unit: "pcs", rate: 350, gstRate: null, amount: 17500 }],
  };
  const q = bundledQuestion(draft, ["gstRate", "mode"]);
  assert.ok(q);
  assert.match(q!.text, /GST/i);
  assert.match(q!.text, /Cash|Credit/i);
  assert.match(q!.text, /Dream Furniture/i);
});

test("chair sale scenario reaches confirm when gst and mode are set without HSN", async () => {
  const { nextQuestion } = await import("./nlu");
  const draft = {
    ...emptyEntryDraft(),
    kind: "sale" as const,
    party: "Dream Furniture",
    amount: 17500,
    gstRate: 18,
    mode: "Credit" as const,
    items: [{ name: "Chair", qty: 50, unit: "pcs", rate: 350, gstRate: 18, amount: 17500 }],
  };
  assert.equal(nextQuestion(draft), null);
});