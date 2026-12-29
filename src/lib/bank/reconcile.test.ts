import test from "node:test";
import assert from "node:assert/strict";

import { checkRunningBalance, matchStatementLines, type BookBankEntry } from "./reconcile";
import { readScannedStatement } from "./statement-ai";

const line = (postedOn: string, debit: string, credit: string, balance = "", narration = "x") => ({ postedOn, narration, debit, credit, balance });
const entry = (voucherId: string, date: string, rupees: number, moneyIn: boolean): BookBankEntry => ({ voucherId, date, paise: rupees * 100, moneyIn, number: "V-" + voucherId, party: "P" + voucherId });

test("a statement line pairs with a book entry of the same amount and direction within three days", () => {
  const lines = [line("2026-11-07", "", "5000.00"), line("2026-11-07", "1200.00", ""), line("2026-11-20", "", "5000.00")];
  const book = [entry("a", "2026-11-05", 5000, true), entry("b", "2026-11-07", 1200, false)];
  assert.deepEqual(matchStatementLines(lines, book).map((m) => [m.index, m.voucherId]), [[0, "a"], [1, "b"]]);
  // Direction and amount must both agree.
  assert.deepEqual(matchStatementLines([line("2026-11-07", "5000.00", "")], [entry("a", "2026-11-07", 5000, true)]), []);
  assert.deepEqual(matchStatementLines([line("2026-11-07", "", "5000.01")], [entry("a", "2026-11-07", 5000, true)]), []);
});

test("equal deposits pair off one for one, nearest date first", () => {
  const lines = [line("2026-11-05", "", "1000.00"), line("2026-11-06", "", "1000.00"), line("2026-11-07", "", "1000.00")];
  const book = [entry("late", "2026-11-07", 1000, true), entry("early", "2026-11-05", 1000, true)];
  assert.deepEqual(matchStatementLines(lines, book).map((m) => [m.index, m.voucherId]), [[0, "early"], [1, "late"]]);
});

test("the running balance check finds the misread line and only that one", () => {
  const good = [line("2026-11-01", "", "1000.00", "1000.00"), line("2026-11-02", "250.00", "", "750.00"), line("2026-11-03", "", "100.00", "850.00")];
  assert.deepEqual(checkRunningBalance(good), []);
  const misread = [good[0]!, line("2026-11-02", "280.00", "", "750.00"), good[2]!];
  assert.deepEqual(checkRunningBalance(misread), [{ index: 1, expected: "720.00", found: "750.00" }]);
  // Rows with no printed balance restart the chain instead of raising false alarms.
  assert.deepEqual(checkRunningBalance([good[0]!, line("2026-11-02", "250.00", "", ""), line("2026-11-03", "", "100.00", "850.00")]), []);
});

test("a scan is transcribed by the model, keeping only real transaction rows", async () => {
  const live = { apiKey: "k", mode: "live", model: "", timeoutMs: 1000 };
  let sent: { messages: { content: { type: string }[] }[] } | null = null;
  const fetchImpl = (async (_url: string, init: { body: string }) => {
    sent = JSON.parse(init.body);
    return {
      ok: true,
      status: 200,
      json: async () => ({
        content: [{ type: "tool_use", input: { bank: "HDFC Bank Ltd", readable: true, transactions: [
          { date: "2026-11-01", narration: "NEFT ASHA STORES", debit: null, credit: 5000, balance: 5000 },
          { date: "2026-11-02", narration: "ATM WDL", debit: 1200, credit: null, balance: 3800 },
          { date: "", narration: "Opening balance", debit: null, credit: null, balance: 0 },
          { date: "2026-11-03", narration: "both sides", debit: 10, credit: 10, balance: 3800 },
        ] } }],
        usage: { input_tokens: 1, output_tokens: 1 },
      }),
      text: async () => "",
    };
  }) as never;
  const result = await readScannedStatement(live, fetchImpl, { bytes: Buffer.from("%PDF-1.4 scan"), mime: "application/pdf" });
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.statement.bank, "HDFC");
    assert.equal(result.statement.scanned, true);
    assert.deepEqual(result.statement.transactions.map((t) => [t.postedOn, t.debit, t.credit]), [["2026-11-01", "", "5000.00"], ["2026-11-02", "1200.00", ""]]);
  }
  assert.equal(sent!.messages[0]!.content[0]!.type, "document");
  assert.deepEqual(await readScannedStatement({ ...live, mode: "mock" }, fetchImpl, { bytes: Buffer.from("x"), mime: "application/pdf" }), { ok: false, reason: "ai_off" });
});
