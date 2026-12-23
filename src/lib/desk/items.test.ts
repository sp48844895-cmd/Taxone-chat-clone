import assert from "node:assert/strict";
import { test } from "node:test";

import { applyDraftHsnReply, applyExtraction, confirmationText, emptyEntryDraft, nextQuestion, type EntryDraft } from "./nlu";
import { understandMessage, type AiSettings, type FetchLike } from "./nlu-ai";
import {
  applyPendingEdit,
  isNewTransactionMessage,
  isReportMessage,
  isSkipCommand,
  isStockAddMessage,
  parseItemLines,
  parseUnitRate,
  readPendingEdit,
} from "./items";
import { readStockCommand } from "@/lib/stock/parse";

const NOW = new Date("2026-12-19T06:00:00Z");
const OFF: AiSettings = { apiKey: "", mode: "mock", model: "", timeoutMs: 1000 };
const LIVE: AiSettings = { apiKey: "test-key", mode: "live", model: "test-model", timeoutMs: 1000 };

function fakeAnthropic(inputs: Array<Record<string, unknown>>) {
  const fetchImpl: FetchLike = async () => {
    const next = inputs.shift() ?? { intent: "unknown" };
    return { ok: true, status: 200, json: async () => ({ content: [{ type: "tool_use", name: "record_message", input: next }] }), text: async () => "" };
  };
  return fetchImpl;
}

/** Same steps as the customer flow: understand, merge, ask the next question or show the summary. */
async function converse(messages: string[], settings: AiSettings = OFF, fetchImpl?: FetchLike) {
  let draft: EntryDraft | null = null;
  const replies: string[] = [];
  for (const message of messages) {
    if (draft && (draft.asking === "hsn" || draft.asking === "hsnUnknown" || draft.asking === "hsnCategory" || draft.asking === "hsnConfirm")) {
      const hsnTurn = applyDraftHsnReply(draft, message);
      if (hsnTurn) {
        draft = hsnTurn.draft;
        const question = nextQuestion(draft);
        draft.asking = question?.field ?? "";
        if (question?.field === "partyMode" || question?.field === "party") draft.partyAsked = true;
        replies.push(question ? question.text : confirmationText(draft));
        continue;
      }
    }
    const { extraction } = await understandMessage(message, { draft, history: [], now: NOW }, { settings, fetchImpl });
    draft = applyExtraction(draft ?? emptyEntryDraft(message), extraction, NOW);
    const question = nextQuestion(draft);
    draft.asking = question?.field ?? "";
    if (question?.field === "partyMode" || question?.field === "party") draft.partyAsked = true;
    replies.push(question ? question.text : confirmationText(draft));
  }
  return { draft: draft!, replies };
}

test("items: a noun next to quantity + unit is a stock item", () => {
  assert.deepEqual(parseItemLines("mai 5000kg cement kharida hu").map((i) => [i.name, i.qty, i.unit]), [["Cement", 5000, "kg"]]);
  assert.deepEqual(parseItemLines("10 bag chawal becha").map((i) => [i.name, i.qty, i.unit]), [["Chawal", 10, "bag"]]);
  assert.deepEqual(parseItemLines("500 pcs mobile cover kharida").map((i) => [i.name, i.qty, i.unit]), [["Mobile Cover", 500, "pcs"]]);
  assert.deepEqual(parseItemLines("cement 500 kg kharida").map((i) => [i.name, i.qty, i.unit]), [["Cement", 500, "kg"]]);
  assert.deepEqual(parseItemLines("Ramesh se 1 lac aaya"), []);
  assert.deepEqual(parseUnitRate("per kg 50 rupees."), { rate: 50, unit: "kg" });
  assert.deepEqual(parseUnitRate("50 rs per kg"), { rate: 50, unit: "kg" });
  assert.deepEqual(parseUnitRate("@ 50/kg"), { rate: 50, unit: "kg" });
});

test("repro 1 (rules): cement is the item, not the party; rate answer gives qty x rate; party/mode is asked", async () => {
  const { draft, replies } = await converse(["mai 5000kg cement kharida hu", "per kg 50 rupees.", "2523"]);
  assert.equal(draft.kind, "purchase");
  assert.equal(draft.party, "");
  assert.equal(draft.amount, 250000);
  assert.deepEqual(draft.items?.map((i) => [i.name, i.qty, i.unit, i.rate, i.amount]), [["Cement", 5000, "kg", 50, 250000]]);
  assert.match(replies[0]!, /Cement ka rate kitna hai/);
  assert.match(replies[1]!, /What is the HSN code for this product/);
  assert.match(replies[2]!, /Kisse kharida \(supplier \/ party ka naam\) aur payment kaise hua — Cash, UPI\/Bank ya Credit\?/);
  assert.doesNotMatch(replies.join("\n"), /Party: Cement/);
});

test("repro 1 (AI mocked like production): the model calling Cement the party is corrected", async () => {
  const fake = fakeAnthropic([
    { intent: "purchase", kind_certain: true, party: "Cement", amount: null },
    { intent: "clarify_reply", amount: 50 },
    { intent: "clarify_reply" },
  ]);
  const { draft, replies } = await converse(["mai 5000kg cement kharida hu", "per kg 50 rupees.", "2523"], LIVE, fake);
  assert.equal(draft.party, "");
  assert.equal(draft.amount, 250000);
  assert.equal(draft.items?.[0]?.name, "Cement");
  assert.equal(draft.items?.[0]?.rate, 50);
  assert.match(replies[2]!, /Kisse kharida/);
});

test("party / mode answers: cash without a party saves as Cash; credit needs a party; a name works", async () => {
  const base = ["mai 5000kg cement kharida hu", "per kg 50 rupees.", "2523"];
  const cash = await converse([...base, "cash"]);
  assert.equal(cash.draft.party, "Cash");
  assert.equal(cash.draft.mode, "Cash");
  const summary = cash.replies[3]!;
  assert.match(summary, /Party: Cash \(cash purchase\)/);
  assert.match(summary, /Item: Cement — 5,000 kg × ₹50\/kg/);
  assert.match(summary, /Total: ₹3,20,000/);
  assert.match(summary, /Mode: Cash/);
  assert.doesNotMatch(summary, /new party/);

  const upi = await converse([...base, "upi"]);
  assert.equal(upi.draft.party, "Cash");
  assert.equal(upi.draft.mode, "Bank");

  const credit = await converse([...base, "credit"]);
  assert.equal(credit.draft.party, "");
  assert.match(credit.replies[3]!, /Credit \(udhaar\) entry ke liye supplier \/ party ka naam chahiye/);
  const named = await converse([...base, "credit", "Sharma Cement Traders"]);
  assert.equal(named.draft.party, "Sharma Cement Traders");
  assert.equal(named.draft.mode, "Credit");
  assert.match(named.replies[4]!, /Party: Sharma Cement Traders/);

  const party = await converse([...base, "Ramesh Traders"]);
  assert.equal(party.draft.party, "Ramesh Traders");
  // Mode was not stated, so the bot asks it before the summary.
  assert.match(party.replies[3]!, /Payment kaise hua/);
  const partyMode = await converse([...base, "Ramesh Traders", "credit"]);
  assert.equal(partyMode.draft.mode, "Credit");
  assert.match(partyMode.replies[4]!, /Item: Cement — 5,000 kg × ₹50\/kg/);
  const both = await converse([...base, "Ramesh Traders cash"]);
  assert.equal(both.draft.party, "Ramesh Traders");
  assert.equal(both.draft.mode, "Cash");
});

test("sale with an item asks who it was sold to", async () => {
  const { replies } = await converse(["10 bag chawal becha", "per bag 1500", "1006", "5"]);
  assert.match(replies[1]!, /What is the HSN code for this product/);
  assert.match(replies[3]!, /Kisko becha \(customer \/ party ka naam\)/);
});

test("GSTIN wording: GST charged without GSTIN is not called unregistered; 0% GST still says unregistered", async () => {
  const withGst = await converse(["mai 5000kg cement kharida hu", "per kg 50 rupees.", "2523", "cash"]);
  assert.match(withGst.replies[3]!, /GSTIN: nahi diya \(GST bill par ho to likh dijiye; ITC ke liye zaroori hai\)/);
  assert.doesNotMatch(withGst.replies[3]!, /unregistered/);
  const noGst = await converse(["mai 5000kg cement kharida hu", "per kg 50 rupees.", "skip", "0", "cash"]);
  assert.match(noGst.replies[4]!, /GSTIN: nahi diya, unregistered maana/);
  const said = applyPendingEdit(withGst.draft, { unregistered: true });
  assert.match(confirmationText(said), /unregistered supplier GST nahi laga sakta/);
  const given = applyPendingEdit(withGst.draft, { gstin: "22AAAAA0000A1Z5" });
  assert.match(confirmationText(given), /GSTIN: 22AAAAA0000A1Z5/);
});

test("pending edits: party / supplier / item / mode labelled corrections", () => {
  assert.deepEqual(readPendingEdit("party Ramesh Traders"), { party: "Ramesh Traders" });
  assert.deepEqual(readPendingEdit("supplier Sharma Steel"), { party: "Sharma Steel" });
  assert.deepEqual(readPendingEdit("item cement"), { item: "Cement" });
  assert.deepEqual(readPendingEdit("mode upi"), { mode: "Bank" });
  assert.deepEqual(readPendingEdit("gstin 22AAAAA0000A1Z5"), { gstin: "22AAAAA0000A1Z5" });
  assert.equal(readPendingEdit("add stock cement"), null);
  const wrong: EntryDraft = { ...emptyEntryDraft(), kind: "purchase", party: "Cement", partyStatus: "new", amount: 250000, gstRate: 12, items: [{ name: "Cement", qty: 5000, unit: "kg", rate: 50, gstRate: null, amount: 250000 }] };
  const fixed = applyPendingEdit(wrong, { party: "Ramesh Traders" });
  assert.equal(fixed.party, "Ramesh Traders");
  const item = applyPendingEdit({ ...wrong, items: [] }, { item: "Cement" });
  assert.equal(item.party, "");
  assert.equal(item.partyStatus, "");
  assert.equal(item.items?.[0]?.name, "Cement");
});

test("skip commands and topic detection", () => {
  for (const word of ["skip", "Skip", "chhodo", "chhod do", "baad me", "leave it"]) assert.equal(isSkipCommand(word), true, word);
  assert.equal(isSkipCommand("skip cement"), false);
  assert.equal(isStockAddMessage("add stock cement"), true);
  assert.equal(isStockAddMessage("stock add karo"), true);
  assert.equal(isStockAddMessage("naya item add karo"), true);
  assert.equal(isReportMessage("cash balance"), true);
  assert.equal(isReportMessage("day book"), true);
  assert.equal(isReportMessage("gst summary"), true);
  assert.equal(isNewTransactionMessage("Ramesh se 5000 mila"), true);
  assert.equal(isNewTransactionMessage("10000 ka sale hua"), true);
  assert.equal(isNewTransactionMessage("purchase hai"), false);
  assert.equal(isNewTransactionMessage("per kg 50 rupees."), false);
});

test("add stock commands are read as new stock items", () => {
  for (const text of ["add stock cement", "stock add karo cement", "add stock cement kg", "add stock cement 500 kg @ 50", "stock add karo", "naya item add karo"]) {
    assert.equal(readStockCommand(text, [], NOW)?.kind, "add_item", text);
  }
  const full = readStockCommand("add stock cement 500 kg @ 50", [], NOW);
  assert.equal(full?.kind === "add_item" ? full.spec.name : "", "cement");
  assert.equal(full?.kind === "add_item" ? full.spec.opening : null, 500);
  assert.equal(readStockCommand("stock add Maggi 50", [], NOW)?.kind, "move");
});
