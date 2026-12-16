import assert from "node:assert/strict";
import { test } from "node:test";

import { allCategories, matchCategory, MONEY_MODES, normalizeMode, suggestCategory } from "./categories";
import { applyEdits, moneyMode, readEdits, readMoneyCommand, readRange, type MoneyDraft } from "./parse";
import { draftText, reportText, series, summarize, type MoneyRow } from "./report";

// 15 Dec 2026, 12:00 IST
const now = new Date("2026-12-15T06:30:00Z");

function entry(text: string) {
  const command = readMoneyCommand(text, now);
  assert.ok(command && command.kind === "entry", text + " should be an entry, got " + JSON.stringify(command));
  return command.draft;
}

test("salary coming in is income for today", () => {
  const draft = entry("aaj 5000 salary aayi");
  assert.equal(draft.type, "INCOME");
  assert.equal(draft.amount, 5000);
  assert.equal(draft.category, "Salary");
  assert.equal(draft.date, "2026-12-15");
  assert.equal(draft.mode, "Cash");
});

test("petrol 500 is a fuel expense", () => {
  const draft = entry("petrol 500");
  assert.deepEqual([draft.type, draft.amount, draft.category], ["EXPENSE", 500, "Fuel"]);
});

test("rent paid in cash", () => {
  const draft = entry("rent paid 12000 cash");
  assert.deepEqual([draft.type, draft.amount, draft.category, draft.mode], ["EXPENSE", 12000, "Rent", "Cash"]);
});

test("staff salary paid to a person, yesterday, by UPI", () => {
  const draft = entry("kal staff salary 15000 Ramu ko di upi se");
  assert.deepEqual([draft.type, draft.amount, draft.category, draft.mode, draft.date, draft.party], ["EXPENSE", 15000, "Salary & Wages", "UPI", "2026-12-14", "Ramu"]);
});

test("explicit income word and a party", () => {
  const draft = entry("income 8000 sold goods to Ramesh");
  assert.deepEqual([draft.type, draft.amount, draft.category, draft.party], ["INCOME", 8000, "Sales", "Ramesh"]);
});

test("written dates and card payments, which are Bank", () => {
  const draft = entry("10 dec ko bijli bill 1800 card se bhara");
  assert.deepEqual([draft.type, draft.amount, draft.category, draft.mode, draft.date], ["EXPENSE", 1800, "Electricity & Utilities", "Bank", "2026-12-10"]);
  assert.equal(entry("chai 40 on 3-12-2026").date, "2026-12-03");
});

test("only three payment modes: Cash, UPI and Bank", () => {
  assert.deepEqual(MONEY_MODES, ["Cash", "UPI", "Bank"]);
  for (const text of ["phonepe se 200 bheja", "gpay se chai 30", "google pay se 500", "paytm 100", "qr se 250", "bhim upi 90"]) assert.equal(moneyMode(text), "UPI", text);
  for (const text of ["cheque se 5000 diya", "chq 5000", "neft se 2000", "rtgs 10000", "imps se 700", "account transfer 3000", "net banking se 800", "online transfer 400", "debit card se 300", "credit card 900", "swipe kiya 150", "bank se 1200"]) assert.equal(moneyMode(text), "Bank", text);
  for (const text of ["cash 500", "nakad 200", "nagad 300"]) assert.equal(moneyMode(text), "Cash", text);
  assert.equal(moneyMode("petrol 500"), "");
  assert.equal(entry("cheque se rent 12000 diya").mode, "Bank");
  assert.equal(entry("neft se 5000 bijli bill bhara").mode, "Bank");
  assert.equal(entry("phonepe se 200 kharcha").mode, "UPI");
  assert.deepEqual(readEdits("cheque", now, []), { mode: "Bank", bankType: "Cheque" });
  assert.deepEqual(readEdits("rtgs", now, []), { mode: "Bank", bankType: "RTGS" });
  assert.equal(normalizeMode("Card"), "Bank");
  assert.equal(normalizeMode("Cheque"), "Bank");
  assert.equal(normalizeMode("UPI"), "UPI");
  assert.equal(normalizeMode("Cash"), "Cash");
});

test("interest and refunds are income without a verb", () => {
  assert.equal(entry("interest 1200 bank").type, "INCOME");
  assert.equal(entry("interest 1200 bank").mode, "Bank");
  assert.equal(entry("refund 450 amazon").category, "Refund & Cashback");
});

test("unknown spend words fall back to Other Expense, kharcha marks the type", () => {
  const command = readMoneyCommand("kharcha 300 dukaan ka", now);
  assert.ok(command && command.kind === "entry");
  assert.equal(command.draft.type, "EXPENSE");
  assert.equal(command.draft.category, "Other Expense");
  assert.equal(command.categoryGuessed, true);
});

test("custom categories are matched", () => {
  const command = readMoneyCommand("gym 1500", now, [{ type: "EXPENSE", name: "Gym" }]);
  assert.ok(command && command.kind === "entry");
  assert.equal(command.draft.category, "Gym");
});

test("sales, purchases, receipts and payments stay with the books flow", () => {
  for (const text of [
    "sale to Ramesh Traders rs 11800 18% cash",
    "purchase from Sharma Steel rs 5900 inv P22 12%",
    "payment 5000 to Sharma Steel cash",
    "receipt 3000 from Ramesh Traders upi",
    "Ayush Enterprises se 1 lac aaya +18% GST kal",
    "Ramesh se 5000 aaya",
    "sales report nov",
    "outstanding",
    "maal kharida 20000 Gupta se",
    "haan",
    "help",
  ]) {
    assert.equal(readMoneyCommand(text, now), null, text);
  }
});

test("questions and their periods", () => {
  const month = readMoneyCommand("is mahine ka kharcha", now);
  assert.deepEqual(month, { kind: "query", view: "type", type: "EXPENSE", range: { from: "2026-12-01", to: "2026-12-31", label: "December 2026" } });
  const vs = readMoneyCommand("income vs expense march", now);
  assert.ok(vs && vs.kind === "query");
  assert.equal(vs.view, "vs");
  assert.deepEqual([vs.range.from, vs.range.to], ["2026-03-01", "2026-03-31"]);
  const summary = readMoneyCommand("summary", now);
  assert.ok(summary && summary.kind === "query" && summary.view === "summary");
  const today = readMoneyCommand("aaj ka hisab", now);
  assert.ok(today && today.kind === "query" && today.range.from === "2026-12-15" && today.range.to === "2026-12-15");
  const top = readMoneyCommand("top 5 expenses last month", now);
  assert.ok(top && top.kind === "query" && top.view === "top" && top.range.from === "2026-11-01" && top.range.to === "2026-11-30");
  const cat = readMoneyCommand("category wise kharcha is hafte", now);
  assert.ok(cat && cat.kind === "query" && cat.view === "categories" && cat.range.from === "2026-12-14");
  const custom = readMoneyCommand("1-12-2026 se 10-12-2026 tak ka kharcha", now);
  assert.ok(custom && custom.kind === "query" && custom.range.from === "2026-12-01" && custom.range.to === "2026-12-10");
  const profit = readMoneyCommand("profit kitna hua is saal", now);
  assert.ok(profit && profit.kind === "query" && profit.view === "vs" && profit.range.from === "2026-04-01");
});

test("a month name in the future means last year", () => {
  assert.deepEqual(readRange("kharcha january", new Date("2026-03-10T06:30:00Z")).from, "2026-01-01");
  assert.deepEqual(readRange("kharcha october", new Date("2026-03-10T06:30:00Z")).from, "2025-10-01");
});

test("undo, last entry, edits and categories", () => {
  assert.deepEqual(readMoneyCommand("undo", now), { kind: "undo" });
  assert.deepEqual(readMoneyCommand("last entry delete karo", now), { kind: "undo" });
  assert.deepEqual(readMoneyCommand("last entry", now), { kind: "last" });
  assert.deepEqual(readMoneyCommand("last entry amount 450", now), { kind: "edit_last", changes: { amount: 450 } });
  assert.deepEqual(readMoneyCommand("last entry category travel", now), { kind: "edit_last", changes: { category: "Travel" } });
  assert.deepEqual(readMoneyCommand("categories", now), { kind: "categories" });
  assert.deepEqual(readMoneyCommand("category add Gym", now), { kind: "add_category", type: "EXPENSE", name: "Gym" });
  assert.deepEqual(readMoneyCommand("income category add Freelance", now), { kind: "add_category", type: "INCOME", name: "Freelance" });
});

test("edits on a waiting entry", () => {
  const draft: MoneyDraft = { type: "EXPENSE", amount: 500, category: "Fuel", date: "2026-12-15", mode: "Cash", party: "", notes: "petrol 500" };
  const known = allCategories("EXPENSE", []);
  assert.deepEqual(readEdits("upi", now, known), { mode: "UPI" });
  assert.deepEqual(readEdits("kal", now, known), { date: "2026-12-14" });
  assert.deepEqual(readEdits("450", now, known), { amount: 450 });
  assert.deepEqual(readEdits("category food", now, known), { category: "Food & Tea" });
  assert.deepEqual(readEdits("party Sharma Petrol Pump", now, known), { party: "Sharma Petrol Pump" });
  const flipped = applyEdits({ ...draft, notes: "salary 5000", category: "Salary & Wages" }, { type: "INCOME" });
  assert.equal(flipped.category, "Salary");
});

test("category helpers", () => {
  assert.equal(matchCategory("fuel", allCategories("EXPENSE", [])), "Fuel");
  assert.equal(matchCategory("food", allCategories("EXPENSE", [])), "Food & Tea");
  assert.equal(matchCategory("Gym", allCategories("EXPENSE", [])), "");
  assert.equal(suggestCategory("zomato order 350", "EXPENSE").name, "Food & Tea");
  assert.equal(allCategories("EXPENSE", [{ type: "EXPENSE", name: "Gym" }]).at(-1), "Other Expense");
  assert.ok(allCategories("EXPENSE", [{ type: "EXPENSE", name: "Gym" }]).includes("Gym"));
});

const rows: MoneyRow[] = [
  { type: "INCOME", amount: 50000, category: "Salary", date: "2026-12-01", mode: "Bank", party: "", notes: "" },
  { type: "EXPENSE", amount: 12000, category: "Rent", date: "2026-12-02", mode: "Cash", party: "Landlord", notes: "" },
  { type: "EXPENSE", amount: 500, category: "Fuel", date: "2026-12-05", mode: "UPI", party: "", notes: "" },
  { type: "EXPENSE", amount: 700, category: "Fuel", date: "2026-12-09", mode: "UPI", party: "", notes: "" },
];

test("summary totals, categories and top entries", () => {
  const s = summarize(rows);
  assert.deepEqual([s.income, s.expense, s.net, s.incomeCount, s.expenseCount], [50000, 13200, 36800, 1, 3]);
  assert.deepEqual(s.byCategory.EXPENSE.map((item) => [item.name, item.amount]), [["Rent", 12000], ["Fuel", 1200]]);
  assert.equal(s.top.EXPENSE[0]!.category, "Rent");
});

test("chart series by day and by month", () => {
  const daily = series(rows, "2026-12-01", "2026-12-10");
  assert.equal(daily.length, 10);
  assert.deepEqual(daily[1], { key: "2026-12-02", label: "02 Dec", income: 0, expense: 12000 });
  const monthly = series(rows, "2026-04-01", "2026-12-31");
  assert.deepEqual(monthly, [{ key: "2026-12", label: "Dec 26", income: 50000, expense: 13200 }]);
});

test("WhatsApp report text", () => {
  const range = { from: "2026-12-01", to: "2026-12-31", label: "December 2026" };
  const summary = reportText("summary", null, range, rows, { sales: 25000, purchases: 0 });
  assert.match(summary, /Income: ₹50,000/);
  assert.match(summary, /Expense: ₹13,200/);
  assert.match(summary, /Net bachat \/ profit: ₹36,800/);
  assert.match(summary, /Sales invoices ₹25,000/);
  const expense = reportText("type", "EXPENSE", range, rows);
  assert.match(expense, /Total kharcha: ₹13,200 \(3 entries\)/);
  assert.match(expense, /Rent: ₹12,000 \(91%\)/);
  assert.match(reportText("summary", null, range, []), /koi income\/expense entry nahi/);
});

test("AI refinement keeps the typed amount and maps categories", async () => {
  const { mergeAi, refineMoneyDraft } = await import("./ai");
  const draft: MoneyDraft = { type: "EXPENSE", amount: 300, category: "Other Expense", date: "2026-12-15", mode: "Cash", party: "", notes: "kharcha 300 dukaan safai" };
  const cats = { EXPENSE: allCategories("EXPENSE", []), INCOME: allCategories("INCOME", []) };
  const merged = mergeAi(draft, { type: "EXPENSE", amount: 999, category: "repairs & maintenance", party: "Raju", mode: "UPI" }, cats);
  assert.deepEqual([merged.amount, merged.category, merged.party, merged.mode], [300, "Repairs & Maintenance", "Raju", "UPI"]);
  const off = await refineMoneyDraft("x", draft, cats, { apiKey: "", mode: "mock", model: "", timeoutMs: 1000 }, async () => { throw new Error("no call"); }, now);
  assert.ok("error" in off);
  const fake = async () => ({ ok: true, status: 200, text: async () => "", json: async () => ({ content: [{ type: "tool_use", input: { type: "EXPENSE", category: "Cleaning" } }] }) });
  const live = await refineMoneyDraft("kharcha 300 dukaan safai", draft, cats, { apiKey: "k", mode: "live", model: "", timeoutMs: 1000 }, fake, now);
  assert.ok("draft" in live && live.draft.category === "Cleaning");
});

test("casual Hinglish income and expense in any word order", () => {
  const cases: [string, "INCOME" | "EXPENSE", number, string, string][] = [
    ["chai pe 50 gaye", "EXPENSE", 50, "Food & Tea", ""],
    ["50 ki chai", "EXPENSE", 50, "Food & Tea", ""],
    ["bijli ka bill 1500 bhara", "EXPENSE", 1500, "Electricity & Utilities", ""],
    ["dukaan ka kiraya diya 8000", "EXPENSE", 8000, "Rent", ""],
    ["aaj 2000 ka maal becha", "INCOME", 2000, "Sales", ""],
    ["maal becha 2000", "INCOME", 2000, "Sales", ""],
    ["galle me 3000 aaye", "INCOME", 3000, "Other Income", ""],
    ["Ramesh ne 500 diye", "INCOME", 500, "Other Income", "Ramesh"],
    ["5000 mile Ramesh se", "INCOME", 5000, "Other Income", "Ramesh"],
    ["500 mile", "INCOME", 500, "Other Income", ""],
    ["kharcha 200 auto", "EXPENSE", 200, "Travel", ""],
    ["income 1000", "INCOME", 1000, "Other Income", ""],
  ];
  for (const [text, type, amount, category, party] of cases) {
    const command = readMoneyCommand(text, now);
    assert.ok(command?.kind === "entry", text + " should be an entry, got " + JSON.stringify(command));
    assert.deepEqual([command.draft.type, command.draft.amount, command.draft.category, command.draft.party], [type, amount, category, party], text);
  }
  for (const text of ["sale to Ramesh Traders rs 11800 18% cash", "Ramesh ko 5000 sale", "purchase from Sharma 5900", "Ramesh se 5000 aaya"]) {
    assert.equal(readMoneyCommand(text, now), null, text + " stays with the invoice flow");
  }
});

test("casual corrections to a waiting income / expense draft", () => {
  assert.deepEqual(readEdits("nahi 60 tha", now), { amount: 60 });
  assert.deepEqual(readEdits("amount 60", now), { amount: 60 });
  assert.deepEqual(readEdits("ye income hai", now), { type: "INCOME" });
  assert.deepEqual(readEdits("category chai nashta", now), { category: "Chai Nashta" });
  assert.deepEqual(readEdits("party Ramesh nahi Suresh", now), { party: "Suresh" });
  assert.deepEqual(readEdits("kal ka hai", now), { date: "2026-12-14" });
});

test("payment details: UTR, cheque no., NEFT ref and bank name from casual messages", () => {
  const entry = (text: string) => {
    const command = readMoneyCommand(text, now);
    assert.ok(command?.kind === "entry", text + " should be an entry, got " + JSON.stringify(command));
    return command.draft;
  };
  const pick = (d: MoneyDraft) => [d.mode, d.reference ?? "", d.bankType ?? "", d.bankName ?? ""];
  const upi = entry("5000 rent upi utr 412345678901");
  assert.equal(upi.amount, 5000);
  assert.deepEqual(pick(upi), ["UPI", "412345678901", "", ""]);
  const cheque = entry("Ramesh se 20000 aaye cheque no 004512 SBI");
  assert.deepEqual([cheque.type, cheque.amount, cheque.party], ["INCOME", 20000, "Ramesh"]);
  assert.deepEqual(pick(cheque), ["Bank", "004512", "Cheque", "SBI"]);
  const neft = entry("salary 15000 neft ref N123456 HDFC");
  assert.equal(neft.amount, 15000);
  assert.deepEqual(pick(neft), ["Bank", "N123456", "NEFT", "HDFC Bank"]);
  const txn = entry("kharcha 500 upi txn id 123456789012");
  assert.equal(txn.amount, 500);
  assert.deepEqual(pick(txn), ["UPI", "123456789012", "", ""]);
  for (const text of ["petrol 500", "chai 50"]) {
    assert.deepEqual(pick(entry(text)), ["Cash", "", "", ""], text);
  }
  // Without a cheque / ref, "X se ... aaya" still belongs to the books flow.
  assert.equal(readMoneyCommand("Ramesh se 5000 aaya", now), null);
});

test("payment details can be added by replying to the draft", () => {
  assert.deepEqual(readEdits("utr 1234", now), { reference: "1234", mode: "UPI" });
  assert.deepEqual(readEdits("cheque 4512", now), { reference: "4512", mode: "Bank", bankType: "Cheque" });
  assert.deepEqual(readEdits("bank SBI", now), { mode: "Bank", bankName: "SBI" });
  const base: MoneyDraft = { type: "EXPENSE", amount: 5000, category: "Rent", date: "2026-12-15", mode: "UPI", party: "", notes: "", reference: "1234" };
  assert.equal(applyEdits(base, { mode: "Cash" }).reference ?? "", "");
  const bank = applyEdits(base, { mode: "Bank", bankName: "SBI" });
  assert.deepEqual([bank.mode, bank.reference, bank.bankName], ["Bank", "", "SBI"]);
  assert.match(draftText({ ...base, reference: "412345678901" }, {}), /Mode: UPI \(UTR 412345678901\)/);
  assert.doesNotMatch(draftText({ ...base, mode: "Cash", reference: "" }, {}), /UTR/);
});
