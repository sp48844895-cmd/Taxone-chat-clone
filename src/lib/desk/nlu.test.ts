import { parseParty } from "./nlu";
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  applyDraftHsnReply,
  applyExtraction,
  confirmationText,
  emptyEntryDraft,
  gstSplit,
  nextQuestion,
  parseAmount,
  parseGstIncluded,
  parseGstRate,
  resolveDate,
  ruleExtract,
  totals,
  type EntryDraft,
  type NluContext,
} from "./nlu";
import { readToolInput, understandMessage, type AiSettings, type FetchLike } from "./nlu-ai";
import { readModeAnswer } from "./voucher-merge";
import { readHsnCode } from "@/lib/accounting/hsn-flow";

const NOW = new Date("2026-12-11T06:00:00Z");
const FIRST = "okay ayush enterprises se mujhe 1 lac aaya. hai plus 18 percent gst aur ye kal aaya tha mere pass";
const SECOND = "amount to 1 lac bola bhai";
const OFF: AiSettings = { apiKey: "", mode: "mock", model: "", timeoutMs: 1000 };
const LIVE: AiSettings = { apiKey: "test-key", mode: "live", model: "test-model", timeoutMs: 1000 };

function ctx(draft: EntryDraft | null = null): NluContext {
  return { draft, history: [], now: NOW };
}

/** Plays a conversation through the extractor and the question logic, as the customer flow does. */
async function converse(messages: string[], settings: AiSettings, fetchImpl?: FetchLike) {
  let draft: EntryDraft | null = null;
  const replies: string[] = [];
  for (const message of messages) {
    if (draft && (draft.asking === "hsn" || draft.asking === "hsnUnknown" || draft.asking === "hsnCategory" || draft.asking === "hsnConfirm")) {
      const hsnTurn = applyDraftHsnReply(draft, message);
      if (hsnTurn) {
        draft = hsnTurn.draft;
        const question = nextQuestion(draft);
        draft.asking = question?.field ?? "";
        replies.push(hsnTurn.reply + (question ? "\n" + question.text : "\n" + confirmationText(draft)));
        continue;
      }
    }
    const priorAmount: number | null = draft?.amount ?? null;
    const { extraction } = await understandMessage(message, ctx(draft), { settings, fetchImpl });
    draft = applyExtraction(draft ?? emptyEntryDraft(message), extraction, NOW);
    const said = readModeAnswer(message);
    if (said.gstRate !== null) {
      draft = { ...draft, gstRate: said.gstRate };
      if (priorAmount !== null && (draft.amount === null || (draft.amount < 1000 && priorAmount >= 1000))) {
        draft = { ...draft, amount: priorAmount };
      }
    }
    if (said.mode) {
      draft = { ...draft, mode: said.mode === "cash" ? "Cash" : said.mode === "bank" ? "Bank" : "Credit" };
    }
    const hsn = readHsnCode(message);
    if (hsn && (draft.kind === "sale" || draft.kind === "purchase")) {
      draft = { ...draft, hsn, hsnConfirmed: true };
    }
    const question = nextQuestion(draft);
    draft.asking = question?.field ?? "";
    replies.push(question ? question.text : confirmationText(draft));
  }
  return { draft: draft!, replies };
}

test("amounts in lakh, k, crore and words, ignoring percents, dates and phones", () => {
  assert.equal(parseAmount("ayush se 1 lac aaya plus 18 percent gst"), 100000);
  assert.equal(parseAmount("1.5 lakh"), 150000);
  assert.equal(parseAmount("50k diya"), 50000);
  assert.equal(parseAmount("dedh lakh ka maal"), 150000);
  assert.equal(parseAmount("2 crore"), 20000000);
  assert.equal(parseAmount("rs 11,800 on 12-12-2026 18%"), 11800);
  assert.equal(parseAmount("9876543210 ko 5000 diye"), 5000);
  assert.equal(parseAmount("inv 101 amount 2500"), 2500);
  assert.equal(parseAmount("18% gst"), null);
});

test("gst rate and whether the amount includes it", () => {
  assert.equal(parseGstRate("plus 18 percent gst"), 18);
  assert.equal(parseGstRate("gst 12"), 12);
  assert.equal(parseGstRate("bina gst"), 0);
  assert.equal(parseGstIncluded("1 lac plus 18% gst"), false);
  assert.equal(parseGstIncluded("1 lac +18% gst"), false);
  assert.equal(parseGstIncluded("gst milake 1 lac"), true);
  assert.equal(parseGstIncluded("pehle"), false);
  assert.equal(parseGstIncluded("1 lac"), null);
});

test("aaj, kal and parso resolve in India time, kal is yesterday for past entries", () => {
  assert.equal(resolveDate("aaj aaya", NOW), "2026-12-11");
  assert.equal(resolveDate("kal aaya tha", NOW), "2026-12-10");
  assert.equal(resolveDate("kal payment aayega", NOW), "2026-12-12");
  assert.equal(resolveDate("parso diya", NOW), "2026-12-09");
  assert.equal(resolveDate("on 05-12-2026", NOW), "2026-12-05");
});

test("rules: the message that failed before becomes a sale to Ayush Enterprises", () => {
  const extraction = ruleExtract(FIRST, ctx());
  assert.equal(extraction.intent, "sale");
  assert.equal(extraction.kind_certain, true);
  assert.equal(extraction.party, "ayush enterprises");
  assert.equal(extraction.amount, 100000);
  assert.equal(extraction.gst_rate, 18);
  assert.equal(extraction.amount_includes_gst, false);
  assert.equal(extraction.date, "2026-12-10");
});

test("rules: se ... aaya and ko ... diya patterns", () => {
  const out = ruleExtract("Sharma Steel ko 50k diya cash", ctx());
  assert.equal(out.intent, "payment");
  assert.equal(out.kind_certain, false);
  assert.equal(out.party, "Sharma Steel");
  assert.equal(out.amount, 50000);
  assert.equal(out.payment_mode, "cash");
  const paid = ruleExtract("Ayush Ent. ko 20k diya payment", ctx());
  assert.equal(paid.intent, "payment");
  assert.equal(paid.kind_certain, true);
  const sale = ruleExtract("sale to Ramesh Traders rs 11800 inv 101 18% cash", ctx());
  assert.equal(sale.intent, "sale");
  assert.equal(sale.kind_certain, true);
  assert.equal(sale.party, "Ramesh Traders");
  assert.equal(sale.invoice_no, "101");
});

test("rules: casual gst talk in an entry is not a report, but a report request is", () => {
  assert.notEqual(ruleExtract(FIRST, ctx()).intent, "report");
  assert.equal(ruleExtract("gst report bhejo", ctx()).intent, "report");
  assert.equal(ruleExtract("is mahine ka sales hisab", ctx()).report_kind, "sales");
});

test("rules fallback: the Ayush Enterprises message goes straight to a sale summary for yesterday", async () => {
  const { replies: asked } = await converse([FIRST], OFF);
  assert.match(asked[0]!, /Payment kaise hua/);
  const settled = await converse([FIRST, "cash"], OFF);
  const replies = settled.replies.slice(1);
  assert.equal(settled.draft.kind, "sale");
  assert.equal(settled.draft.party, "ayush enterprises");
  assert.equal(settled.draft.date, "2026-12-10");
  assert.deepEqual(totals(settled.draft), { taxable: 100000, gst: 18000, total: 118000 });
  assert.deepEqual(gstSplit(settled.draft), { cgst: 9000, sgst: 9000, igst: 0 });
  const summary = confirmationText({ ...settled.draft, partyStatus: "new" });
  assert.match(summary, /Type: Sale/);
  assert.match(summary, /Party: ayush enterprises \(new party/);
  assert.match(confirmationText({ ...settled.draft, partyStatus: "existing" }), /Party: ayush enterprises \(existing party\)/);
  assert.match(summary, /Date: 10-12-2026/);
  assert.match(summary, /Taxable: ₹1,00,000/);
  assert.match(summary, /GST 18%: ₹18,000 \(CGST ₹9,000 \+ SGST ₹9,000\)/);
  assert.match(summary, /Total: ₹1,18,000/);
  assert.match(summary, /GSTIN: nahi diya \(GST bill par ho to likh dijiye; ITC ke liye zaroori hai\)/);
  assert.doesNotMatch(summary, /unregistered/);
  assert.match(summary, /haan/);
  assert.match(replies[0]!, /Total: ₹1,18,000/);
});

test("rules fallback: other-state GSTIN gives IGST", () => {
  const draft: EntryDraft = { ...emptyEntryDraft(), kind: "sale", party: "X", amount: 100000, gstRate: 18, gstin: "27AAPFU0939F1ZV", hsn: "9403", hsnConfirmed: true };
  assert.deepEqual(gstSplit(draft, "22AAAAA0000A1Z5"), { cgst: 0, sgst: 0, igst: 18000 });
  assert.match(confirmationText(draft, { ownGstin: "22AAAAA0000A1Z5" }), /GST 18%: ₹18,000 \(IGST\)/);
});

test("rules fallback: 'receipt hai' or 'purchase hai' switches the type", async () => {
  const receipt = await converse([FIRST, "receipt hai", "cash"], OFF);
  assert.equal(receipt.draft.kind, "receipt");
  assert.match(receipt.replies[1]!, /Cash mein aaya/);
  assert.match(receipt.replies[2]!, /Payment mila/);
  assert.match(receipt.replies[2]!, /Amount: ₹1,18,000/);
  const purchase = await converse([FIRST, "purchase hai", "credit", "bechne ke liye"], OFF);
  assert.equal(purchase.draft.kind, "purchase");
  assert.match(purchase.replies[3]!, /Type: Purchase/);
});

test("rules fallback: without GST, 'se ... aaya' still asks sale or payment", async () => {
  const { draft, replies } = await converse(["ayush enterprises se 1 lac aaya kal", "payment"], OFF);
  assert.match(replies[0]!, /sale bill hai ya payment mila/);
  assert.equal(draft.kind, "receipt");
});

test("rules fallback: 'amount to 1 lac bola bhai' fills the amount the bot asked for", async () => {
  const draft: EntryDraft = { ...emptyEntryDraft(), kind: "sale", party: "Ayush Enterprises", gstRate: 18, gstIncluded: false, date: "2026-12-10", asking: "amount", hsn: "9403", hsnConfirmed: true };
  const extraction = ruleExtract(SECOND, ctx(draft));
  assert.equal(extraction.intent, "clarify_reply");
  assert.equal(extraction.amount, 100000);
  const next = applyExtraction({ ...draft, mode: "Cash" }, extraction, NOW);
  assert.equal(next.amount, 100000);
  assert.equal(nextQuestion(next), null);
});

test("rules fallback: amount is before GST by default, 'milake' switches it", async () => {
  const { draft, replies } = await converse(["sale to Ramesh Traders 1 lac 18% gst", "cash", "milake"], OFF);
  assert.match(replies[2]!, /Taxable: ₹84,745.76/);
  assert.match(replies[2]!, /Total: ₹1,00,000/);
  assert.equal(draft.gstIncluded, true);
  assert.deepEqual(totals(draft), { taxable: 84745.76, gst: 15254.24, total: 100000 });
});

test("rules: haan confirms only when an entry is pending", () => {
  const draft = { ...emptyEntryDraft(), kind: "sale" as const };
  assert.equal(ruleExtract("haan", ctx(draft)).intent, "confirm");
  assert.equal(ruleExtract("haan", ctx()).intent, "greeting");
  assert.equal(ruleExtract("cancel", ctx(draft)).intent, "cancel");
});

function fakeAnthropic(inputs: Array<Record<string, unknown> | number>) {
  const calls: Array<{ model: string; body: Record<string, unknown> }> = [];
  const fetchImpl: FetchLike = async (_url, init) => {
    const body = JSON.parse(init.body) as Record<string, unknown>;
    calls.push({ model: String(body.model), body });
    const next = inputs.shift();
    if (typeof next === "number") {
      return { ok: false, status: next, json: async () => ({}), text: async () => "error" };
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({ content: [{ type: "tool_use", name: "record_message", input: next }] }),
      text: async () => "",
    };
  };
  return { fetchImpl, calls };
}

test("ai: reads the tool call and sends context with the pending draft", async () => {
  const fake = fakeAnthropic([
    { intent: "receipt", kind_certain: false, party: "Ayush Enterprises", amount: 100000, gst_rate: 18, amount_includes_gst: false, date: "2026-12-10" },
    { intent: "clarify_reply", amount: "1,00,000" },
  ]);
  const first = await understandMessage(FIRST, ctx(), { settings: LIVE, fetchImpl: fake.fetchImpl });
  assert.equal(first.source, "ai");
  assert.equal(first.extraction.amount, 100000);
  const draft = { ...applyExtraction(emptyEntryDraft(), first.extraction, NOW), amount: null, asking: "amount" as const };
  const second = await understandMessage(SECOND, { draft, history: [{ from: "bot", text: "Amount kitna hai?" }], now: NOW }, { settings: LIVE, fetchImpl: fake.fetchImpl });
  assert.equal(second.extraction.amount, 100000);
  const sent = fake.calls[1]!.body;
  assert.match(String(sent.system), /Pending entry: type=sale, party=ayush enterprises/);
  assert.match(JSON.stringify(sent.messages), /Amount kitna hai/);
  assert.deepEqual(sent.tool_choice, { type: "tool", name: "record_message" });
  assert.equal(fake.calls[0]!.model, "test-model");
});

test("ai: a confident 'sale' for 'se ... aaya' without GST is still asked about", async () => {
  const fake = fakeAnthropic([{ intent: "sale", kind_certain: true, party: "Ayush Enterprises", amount: 100000 }]);
  const { extraction } = await understandMessage("ayush enterprises se 1 lac aaya", ctx(), { settings: LIVE, fetchImpl: fake.fetchImpl });
  assert.equal(extraction.kind_certain, false);
  const draft = applyExtraction(emptyEntryDraft(), extraction, NOW);
  assert.equal(nextQuestion(draft)?.field, "kind");
});

test("ai: an answer the model calls clarify_reply still sets the type the customer named", async () => {
  const draft: EntryDraft = { ...emptyEntryDraft(), kind: "in", party: "Ayush Enterprises", amount: 100000, gstRate: 18, gstIncluded: false, date: "2026-12-10", asking: "kind" };
  const fake = fakeAnthropic([{ intent: "clarify_reply", kind_certain: true }]);
  const { extraction } = await understandMessage("sale hai", ctx(draft), { settings: LIVE, fetchImpl: fake.fetchImpl });
  assert.equal(extraction.intent, "sale");
  assert.equal(applyExtraction(draft, extraction, NOW).kind, "sale");
});

test("ai: an explicit sale from the model is kept", async () => {
  const fake = fakeAnthropic([{ intent: "sale", party: "Ramesh Traders", amount: 50000, gst_rate: 5, amount_includes_gst: true }]);
  const { extraction } = await understandMessage("Ramesh Traders ko 50k ka maal becha 5% milake", ctx(), { settings: LIVE, fetchImpl: fake.fetchImpl });
  assert.equal(extraction.intent, "sale");
  assert.equal(extraction.kind_certain, true);
});

test("ai: tries the next model on errors, then falls back to rules", async () => {
  const retry = fakeAnthropic([529, { intent: "help" }]);
  const helped = await understandMessage("kya kar sakte ho", ctx(), { settings: LIVE, fetchImpl: retry.fetchImpl });
  assert.equal(helped.source, "ai");
  assert.equal(helped.extraction.intent, "help");
  assert.deepEqual(retry.calls.map((call) => call.model), ["test-model", "claude-sonnet-4-6"]);

  const down = fakeAnthropic([500, 500, 500]);
  const fallback = await understandMessage(FIRST, ctx(), { settings: LIVE, fetchImpl: down.fetchImpl });
  assert.equal(fallback.source, "rules");
  assert.equal(fallback.extraction.amount, 100000);
  assert.match(fallback.error ?? "", /HTTP 500/);

  const unauthorized = fakeAnthropic([401]);
  const denied = await understandMessage(FIRST, ctx(), { settings: LIVE, fetchImpl: unauthorized.fetchImpl });
  assert.equal(denied.source, "rules");
  assert.equal(unauthorized.calls.length, 1);

  const thrown: FetchLike = async () => {
    throw new Error("network down");
  };
  assert.equal((await understandMessage(FIRST, ctx(), { settings: LIVE, fetchImpl: thrown })).source, "rules");
});

test("ai: off without a key or in mock mode, and bad tool output is rejected", async () => {
  const fake = fakeAnthropic([{ intent: "help" }]);
  const result = await understandMessage(FIRST, ctx(), { settings: { ...LIVE, apiKey: "" }, fetchImpl: fake.fetchImpl });
  assert.equal(result.source, "rules");
  assert.equal((await understandMessage(FIRST, ctx(), { settings: { ...LIVE, mode: "mock" }, fetchImpl: fake.fetchImpl })).source, "rules");
  assert.equal(fake.calls.length, 0);
  assert.equal(readToolInput({ content: [{ type: "tool_use", input: { intent: "buy_shoes" } }] }), null);
  assert.equal(readToolInput({ content: [{ type: "text", text: "hi" }] }), null);
});

test("ai: full conversation with the model mocked ends in a summary", async () => {
  const fake = fakeAnthropic([
    { intent: "receipt", kind_certain: false, party: "Ayush Enterprises", amount: 100000, gst_rate: 18, amount_includes_gst: false, date: "2026-12-10" },
    { intent: "sale", kind_certain: true },
  ]);
  const { draft, replies } = await converse([FIRST, "bill tha, sale"], LIVE, fake.fetchImpl);
  assert.match(replies[0]!, /Payment kaise hua|GST/i);
  const ready = { ...draft, hsn: "9403", hsnConfirmed: true };
  assert.match(confirmationText(ready), /Type: Sale/);
  assert.match(confirmationText(ready), /Total: ₹1,18,000/);
  assert.equal(draft.kind, "sale");
});

test("multi-word party names keep a trailing Party, Customer or Supplier", () => {
  assert.equal(parseParty("sale to Test Party rs 1180 18%"), "Test Party");
  assert.equal(parseParty("purchase from Sharma Steel Party rs 500"), "Sharma Steel Party");
  assert.equal(parseParty("payment 500 to Gupta Kirana Customer cash"), "Gupta Kirana Customer");
  assert.equal(parseParty("sale to Krishna Agricare Supplier rs 10"), "Krishna Agricare Supplier");
  assert.equal(parseParty("Test Party se 1 lac aaya + 18% gst"), "Test Party");
  assert.equal(parseParty("Ramesh Traders party se 5000 aaya"), "Ramesh Traders party");
  assert.equal(parseParty("sale to party Ramesh Traders rs 100"), "Ramesh Traders");
  assert.equal(parseParty("okay ayush enterprises se mujhe 1 lac aaya. hai plus 18 percent gst"), "ayush enterprises");
});

test("ai: a party name ending in Party is kept in the entry summary", async () => {
  const rules = await converse(["sale to Test Party rs 1180 18%"], OFF);
  assert.equal(rules.draft.party, "Test Party");
  const fake = fakeAnthropic([{ intent: "sale", kind_certain: true, party: "Test", amount: 1180, gst_rate: 18 }]);
  const ai = await converse(["sale to Test Party rs 1180 18%"], LIVE, fake.fetchImpl);
  assert.equal(ai.draft.party, "Test Party");
  assert.match(confirmationText(ai.draft), /Party: Test Party/);
});
