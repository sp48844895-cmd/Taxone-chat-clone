import assert from "node:assert/strict";
import { test } from "node:test";

import { emptyEntryDraft } from "./nlu";
import { applyPartyMatchToDraft, parsePartyButton, partyChoiceButtons, partyMatchNeeded } from "./party-draft";
import type { PartyRecord } from "./party-match";

const party = (id: string, name: string): PartyRecord => ({ id, name, gstin: "", phone: "", email: "" });
const AYUSH_LEDGER = [
  party("e1", "Ayush Enterprises"),
  party("a1", "Ayush Agricare"),
  party("a0", "Ayush"),
];

test("applyPartyMatchToDraft: ambiguous Ayush asks to choose before other gaps", () => {
  const draft = { ...emptyEntryDraft(), kind: "sale" as const, party: "Ayush", amount: 100000, gstRate: 18 };
  assert.equal(partyMatchNeeded(draft), true);
  const out = applyPartyMatchToDraft(draft, AYUSH_LEDGER);
  assert.equal(out.needsChoice, true);
  assert.equal(out.draft.asking, "partyChoice");
  assert.deepEqual(new Set(out.draft.partyChoices.map((c) => c.name)), new Set(["Ayush", "Ayush Enterprises", "Ayush Agricare"]));
});

test("applyPartyMatchToDraft: exact single ledger name links without asking", () => {
  const draft = { ...emptyEntryDraft(), kind: "purchase" as const, party: "Ayush Enterprises", amount: 50000 };
  const out = applyPartyMatchToDraft(draft, AYUSH_LEDGER);
  assert.equal(out.needsChoice, false);
  assert.equal(out.draft.partyStatus, "existing");
  assert.equal(out.draft.partyId, "e1");
});

test("applyPartyMatchToDraft: no ledger hit marks new party", () => {
  const draft = { ...emptyEntryDraft(), kind: "sale" as const, party: "Ramesh Traders", amount: 1000 };
  const out = applyPartyMatchToDraft(draft, AYUSH_LEDGER);
  assert.equal(out.needsChoice, false);
  assert.equal(out.draft.partyStatus, "new");
});

test("party choice buttons and payloads", () => {
  const choices = [{ id: "e1", name: "Ayush Enterprises" }, { id: "a1", name: "Ayush Agricare" }];
  const buttons = partyChoiceButtons("intake_abc", choices);
  assert.equal(buttons.length, 3);
  assert.deepEqual(parsePartyButton(buttons[0]!.id), { kind: "pick", intakeId: "intake_abc", index: 0 });
  assert.deepEqual(parsePartyButton(buttons[2]!.id), { kind: "new", intakeId: "intake_abc" });
});