import test from "node:test";
import assert from "node:assert/strict";

import { buildInvoiceEntry } from "../accounting/engine";
import { placeOfSupply, validatePartyGstin } from "../accounting/states";
import { gstinChecksum } from "../identity";
import { groupFor, inferGroup } from "./chart";
import { deriveLines, deriveMoneyLines, isBalanced } from "./derive";
import { balanceSheet, profitAndLoss, trialBalance, type AccountBalance } from "./reports";

const row = (account: string, group: string, nature: AccountBalance["nature"], debitPaise: number, creditPaise: number, openingPaise = 0): AccountBalance => ({
  accountId: account,
  account,
  group,
  nature,
  openingPaise,
  debitPaise,
  creditPaise,
});

test("an invoice with several GST rates balances and totals tax per rate", () => {
  const entry = buildInvoiceEntry({
    kind: "SALES",
    party: "Asha Stores",
    intraState: true,
    lines: [
      { amount: 1000, gstRate: 5 },
      { amount: 333.33, gstRate: 18 },
      { amount: 250, gstRate: 18 },
      { amount: 99.99, gstRate: 0 },
    ],
  });
  assert.equal(entry.totalDebitPaise, entry.totalCreditPaise);
  assert.deepEqual(entry.rates.map((r) => [r.gstRate, r.taxablePaise, r.cgstPaise + r.sgstPaise]), [
    [0, 9999, 0],
    [5, 100000, 5000],
    [18, 58333, 10500],
  ]);
  assert.equal(entry.totalPaise, 9999 + 100000 + 5000 + 58333 + 10500);
  assert.equal(entry.roundOffPaise, 0);
});

test("round-off brings the total to a whole rupee and still balances", () => {
  const up = buildInvoiceEntry({ kind: "SALES", party: "A", intraState: false, roundToRupee: true, lines: [{ amount: 99.6, gstRate: 18 }] });
  assert.equal(up.totalPaise, 11800);
  assert.equal(up.roundOffPaise, 11800 - (9960 + 1793));
  assert.equal(up.totalDebitPaise, up.totalCreditPaise);
  const down = buildInvoiceEntry({ kind: "PURCHASE", party: "B", intraState: true, roundToRupee: true, lines: [{ amount: 100.2, gstRate: 5 }] });
  assert.equal(down.totalPaise, 10500);
  assert.equal(down.roundOffPaise < 0, true);
  assert.equal(down.totalDebitPaise, down.totalCreditPaise);
  const exact = buildInvoiceEntry({ kind: "SALES", party: "A", intraState: true, roundToRupee: true, lines: [{ amount: 100, gstRate: 18 }] });
  assert.equal(exact.entries.some((e) => e.ledger === "Round Off"), false);
});

test("place of supply comes from the GSTIN first, and is unknown rather than assumed", () => {
  assert.deepEqual(placeOfSupply("Maharashtra", "", "24ABCDE1234F1Z5"), { known: true, intraState: false, partyStateCode: "24" });
  assert.equal(placeOfSupply("Maharashtra", "Maharashtra").intraState, true);
  assert.equal(placeOfSupply("Maharashtra", "").known, false);
  assert.equal(placeOfSupply("", "Gujarat").known, false);
});

test("a GSTIN with a wrong check digit is refused", () => {
  const stem = "27ABCDE1234F1Z";
  const good = stem + gstinChecksum(stem);
  assert.equal(validatePartyGstin(good).ok, true);
  const bad = stem + (gstinChecksum(stem) === "5" ? "6" : "5");
  const result = validatePartyGstin(bad);
  assert.equal(result.ok, false);
  assert.match(!result.ok ? result.error : "", /check digit/);
});

test("header-only vouchers are rebuilt into balanced lines", () => {
  const sale = deriveLines({ kind: "SALES", amount: "1180.00", taxable: "1000.00", cgst: "90.00", sgst: "90.00", partyLedger: "Asha", accountLedger: "Sales Accounts" });
  assert.equal(sale.ok && isBalanced(sale.lines), true);
  assert.deepEqual(sale.ok && sale.lines.map((l) => [l.ledger, l.side, l.paise]), [
    ["Asha", "DR", 118000],
    ["Sales Accounts", "CR", 100000],
    ["Output CGST", "CR", 9000],
    ["Output SGST", "CR", 9000],
  ]);
  const asset = deriveLines({ kind: "PURCHASE", amount: "50000", partyLedger: "Dell", accountLedger: "Computer" });
  assert.deepEqual(asset.ok && asset.lines.map((l) => [l.ledger, l.group]), [["Dell", "Sundry Creditors"], ["Computer", "Fixed Assets"]]);
  const upi = deriveLines({ kind: "PAYMENT", amount: "250", partyLedger: "Ravi", accountLedger: "UPI" });
  assert.deepEqual(upi.ok && upi.lines[1], { ledger: "Bank Account", side: "CR", paise: 25000, group: "Bank Accounts" });
});

test("figures that disagree, and empty vouchers, are refused with a reason", () => {
  assert.deepEqual(deriveLines({ kind: "SALES", amount: "0", partyLedger: "A", accountLedger: "" }), { ok: false, reason: "no amount" });
  assert.equal(deriveLines({ kind: "SALES", amount: "100", partyLedger: "", accountLedger: "" }).ok, false);
  assert.equal(deriveLines({ kind: "SALES", amount: "1000", taxable: "700", cgst: "50", sgst: "50", partyLedger: "A", accountLedger: "" }).ok, false);
  assert.equal(deriveLines({ kind: "JOURNAL", amount: "100", partyLedger: "", accountLedger: "" }).ok, false);
  assert.equal(deriveLines({ kind: "CONTRA", amount: "100", partyLedger: "Cash", accountLedger: "Cash" }).ok, false);
  // Saved lines that do not balance are ignored in favour of the header.
  const fallback = deriveLines({ kind: "RECEIPT", amount: "100", partyLedger: "A", accountLedger: "Cash", ledgerEntries: [{ ledger: "Cash", side: "DR", amount: 100 }, { ledger: "A", side: "CR", amount: 90 }] });
  assert.equal(fallback.ok && fallback.from, "header");
});

test("cash-book entries post to cash or bank by mode", () => {
  const expense = deriveMoneyLines({ type: "EXPENSE", amount: "150.50", category: "Rent", mode: "Cash" });
  assert.deepEqual(expense.ok && expense.lines.map((l) => [l.ledger, l.side, l.paise]), [["Rent", "DR", 15050], ["Cash", "CR", 15050]]);
  const income = deriveMoneyLines({ type: "INCOME", amount: 60, category: "Commission", mode: "UPI", bankName: "HDFC Bank" });
  assert.deepEqual(income.ok && income.lines[0], { ledger: "HDFC Bank", side: "DR", paise: 6000, group: "Bank Accounts" });
});

test("ledgers land in the expected groups", () => {
  assert.equal(inferGroup("Cash", "DR"), "Cash-in-Hand");
  assert.equal(inferGroup("HDFC Bank", "DR"), "Bank Accounts");
  assert.equal(inferGroup("Output CGST", "CR"), "Duties & Taxes");
  assert.equal(inferGroup("Ramesh Traders", "DR"), "Sundry Debtors");
  assert.equal(inferGroup("Ramesh Traders", "CR"), "Sundry Creditors");
  assert.equal(groupFor("Rent", "DR", "Indirect Expenses"), "Indirect Expenses");
  assert.equal(groupFor("Rent", "DR", "Not A Group"), "Sundry Debtors");
});

test("balance sheet ties to the trial balance without a plug, and shows a real difference", () => {
  const books = [
    row("Cash", "Cash-in-Hand", "ASSET", 70000, 15000),
    row("Asha", "Sundry Debtors", "ASSET", 118000, 70000),
    row("Bharat", "Sundry Creditors", "LIABILITY", 0, 59000),
    row("Sales Accounts", "Sales Accounts", "INCOME", 0, 100000),
    row("Output CGST", "Duties & Taxes", "LIABILITY", 0, 18000),
    row("Purchase Accounts", "Purchase Accounts", "EXPENSE", 50000, 0),
    row("Input IGST", "Duties & Taxes", "LIABILITY", 9000, 0),
    row("Rent", "Indirect Expenses", "EXPENSE", 15000, 0),
  ];
  assert.equal(trialBalance(books).differencePaise, 0);
  const stock = { openingPaise: 20000, closingPaise: 30000 };
  const pl = profitAndLoss(books, stock);
  assert.equal(pl.netProfitPaise, 100000 - 50000 - 15000 - 20000 + 30000);
  const sheet = balanceSheet(books, stock);
  assert.equal(sheet.differencePaise, 0);
  assert.equal(sheet.netProfitPaise, pl.netProfitPaise);
  assert.equal(sheet.receivablesPaise, 48000);
  assert.equal(sheet.payablesPaise, 59000);
  // A one-sided opening balance is a real difference and must surface.
  const lopsided = [...books, row("Furniture", "Fixed Assets", "ASSET", 0, 0, 5000)];
  assert.equal(trialBalance(lopsided).differencePaise, 5000);
  assert.equal(balanceSheet(lopsided, stock).differencePaise, 5000);
});

test("the confirm card says when the party's state is unknown instead of assuming silently", async () => {
  const { confirmationText, emptyEntryDraft } = await import("../desk/nlu");
  const draft = { ...emptyEntryDraft("x"), kind: "sale" as const, party: "Asha Stores", amount: 1000, gstRate: 18, gstIncluded: false, date: "2026-11-05" };
  assert.match(confirmationText(draft, { ownState: "Maharashtra" }), /state pata nahi/);
  assert.doesNotMatch(confirmationText({ ...draft, partyState: "Gujarat" }, { ownState: "Maharashtra" }), /state pata nahi/);
  assert.match(confirmationText({ ...draft, partyState: "Gujarat" }, { ownState: "Maharashtra" }), /IGST/);
  assert.doesNotMatch(confirmationText({ ...draft, gstin: "27ABCDE1234F1Z5" }, { ownState: "Maharashtra" }), /state pata nahi/);
  assert.doesNotMatch(confirmationText({ ...draft, gstRate: 0 }, { ownState: "Maharashtra" }), /state pata nahi/);
});
