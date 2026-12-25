import assert from "node:assert/strict";
import { test } from "node:test";

import { applyHsnTurn, emptyHsnFields, nextHsnQuestion, readHsnTurn } from "./hsn-flow";
import { nextQuestion, emptyEntryDraft } from "@/lib/desk/nlu";
import { resolveItemHsnAndGst } from "./hsn";

test("HSN is never guessed from the product name; gaps ask GST/mode not HSN first", () => {
  assert.equal(resolveItemHsnAndGst({ name: "Tea Table" }).hsn, "");
  const draft = { ...emptyEntryDraft(), kind: "purchase" as const, party: "Sharma", amount: 100, gstRate: null, mode: "" as const, purchasePurpose: "resale" as const, items: [{ name: "Tea Table", qty: 400, unit: "pcs", rate: 0.25, gstRate: null, amount: 100 }] };
  const question = nextQuestion(draft);
  assert.notEqual(question?.field, "hsn");
  assert.ok(question?.text.includes("GST") || question?.field === "gstRate");
});

test("unknown HSN offers manual, category suggestion, and skip; suggestion stays unconfirmed", () => {
  let fields = emptyHsnFields();
  const unknown = readHsnTurn("pata nahi", { ...fields, hsnPhase: "ask" });
  assert.equal(unknown?.kind, "unknown");
  fields = applyHsnTurn(fields, unknown!);
  assert.equal(nextHsnQuestion(fields, "Tea Table")?.field, "hsnUnknown");

  const categoryAsk = readHsnTurn("hsn_category", fields);
  assert.equal(categoryAsk?.kind, "category_ask");
  fields = applyHsnTurn(fields, categoryAsk!);

  const suggest = readHsnTurn("furniture", fields);
  assert.equal(suggest?.kind, "suggest");
  fields = applyHsnTurn(fields, suggest!);
  assert.equal(fields.hsnConfirmed, false);
  assert.ok(fields.hsnSuggested);
  assert.equal(nextHsnQuestion(fields, "Tea Table")?.field, "hsnConfirm");

  const approved = readHsnTurn("haan", fields);
  assert.equal(approved?.kind, "confirm");
  fields = applyHsnTurn(fields, approved!);
  assert.equal(fields.hsnConfirmed, true);
});
