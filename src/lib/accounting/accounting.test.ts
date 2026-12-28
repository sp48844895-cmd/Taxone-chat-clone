import assert from "node:assert/strict";
import test from "node:test";

import { allocateBillsFifo, assertBalanced, buildDoubleEntry, calculateGst } from "./engine";
import { extractBankName, matchExpenseHead, normalizePaymentMode, parseHinglishAmount, parseRelativeHinglishDate } from "./hinglish";
import { extractStateFromGstin, isIntraState, validatePartyGstin } from "./states";
import { gstinChecksum } from "../identity";

test("double-entry Receipt is balanced (Dr Cash/Bank, Cr Party)", () => {
  const res = buildDoubleEntry({ kind: "RECEIPT", party: "Ramesh Traders", amount: 5000, mode: "bank", bankName: "HDFC Bank" });
  assert.equal(res.totalDebit, 5000);
  assert.equal(res.totalCredit, 5000);
  assert.equal(res.entries[0].side, "DR");
  assert.equal(res.entries[0].ledger, "HDFC Bank");
  assert.equal(res.entries[1].side, "CR");
  assert.equal(res.entries[1].ledger, "Ramesh Traders");
});

test("double-entry Payment (supplier & expense) is balanced", () => {
  const sup = buildDoubleEntry({ kind: "PAYMENT", partyOrExpense: "ABC Suppliers", amount: 8000, mode: "bank", bankName: "HDFC Bank" });
  assert.equal(sup.totalDebit, 8000);
  assert.equal(sup.totalCredit, 8000);
  assert.equal(sup.entries[0].ledger, "ABC Suppliers");
  assert.equal(sup.entries[0].side, "DR");

  const exp = buildDoubleEntry({ kind: "PAYMENT", partyOrExpense: "Electricity Expense", isExpense: true, amount: 2400, mode: "cash" });
  assert.equal(exp.totalDebit, 2400);
  assert.equal(exp.totalCredit, 2400);
  assert.equal(exp.entries[0].ledger, "Electricity Expense");
  assert.equal(exp.entries[1].ledger, "Cash");
});

test("double-entry Contra enforces Cash/Bank only and balances", () => {
  const deposit = buildDoubleEntry({ kind: "CONTRA", fromAccount: "Cash", toAccount: "HDFC Bank", amount: 20000 });
  assert.equal(deposit.totalDebit, 20000);
  assert.equal(deposit.totalCredit, 20000);
  assert.equal(deposit.entries[0].ledger, "HDFC Bank");
  assert.equal(deposit.entries[0].side, "DR");
  assert.equal(deposit.entries[1].ledger, "Cash");
  assert.equal(deposit.entries[1].side, "CR");

  const withdraw = buildDoubleEntry({ kind: "CONTRA", fromAccount: "SBI Bank", toAccount: "Cash", amount: 10000 });
  assert.equal(withdraw.totalDebit, 10000);
  assert.equal(withdraw.totalCredit, 10000);

  assert.throws(() => buildDoubleEntry({ kind: "CONTRA", fromAccount: "Ramesh Traders", toAccount: "Cash", amount: 5000 }));
});

test("double-entry Sales intra-state splits CGST+SGST half-half and balances", () => {
  const res = buildDoubleEntry({
    kind: "SALES",
    party: "Ramesh Traders",
    amount: 10000,
    gstRate: 18,
    inclusive: false,
    mode: "credit",
    businessState: "22",
    partyState: "22",
  });
  assert.equal(res.totalDebit, 11800);
  assert.equal(res.totalCredit, 11800);
  assert.equal(res.gst?.cgst, 900);
  assert.equal(res.gst?.sgst, 900);
  assert.equal(res.gst?.igst, 0);
});

test("double-entry Sales inter-state applies IGST and balances", () => {
  const res = buildDoubleEntry({
    kind: "SALES",
    party: "Indore Mart",
    amount: 10000,
    gstRate: 18,
    inclusive: false,
    mode: "credit",
    businessState: "Chhattisgarh",
    partyState: "23ABCDE1234F1Z5",
  });
  assert.equal(res.totalDebit, 11800);
  assert.equal(res.totalCredit, 11800);
  assert.equal(res.gst?.igst, 1800);
  assert.equal(res.gst?.cgst, 0);
  assert.equal(res.gst?.sgst, 0);
});

test("double-entry Purchase intra-state & inter-state balance", () => {
  const intra = buildDoubleEntry({
    kind: "PURCHASE",
    party: "ABC Suppliers",
    amount: 10000,
    gstRate: 18,
    mode: "credit",
    businessState: "22",
    partyState: "22",
  });
  assert.equal(intra.totalDebit, 11800);
  assert.equal(intra.totalCredit, 11800);
  assert.ok(intra.entries.some((e) => e.ledger === "Input CGST" && e.side === "DR" && e.amount === 900));
  assert.ok(intra.entries.some((e) => e.ledger === "Input SGST" && e.side === "DR" && e.amount === 900));

  const inter = buildDoubleEntry({
    kind: "PURCHASE",
    party: "Mumbai Metals",
    amount: 11800,
    gstRate: 18,
    inclusive: true,
    mode: "credit",
    businessState: "22",
    partyState: "27",
  });
  assert.equal(inter.totalDebit, 11800);
  assert.equal(inter.totalCredit, 11800);
  assert.ok(inter.entries.some((e) => e.ledger === "Input IGST" && e.side === "DR" && e.amount === 1800));
});

test("double-entry Credit Note (Sales Return) and Debit Note (Purchase Return) balance", () => {
  const cn = buildDoubleEntry({
    kind: "CREDIT_NOTE",
    party: "Ramesh Traders",
    amount: 2000,
    gstRate: 18,
    inclusive: false,
    businessState: "22",
    partyState: "22",
  });
  assert.equal(cn.totalDebit, 2360);
  assert.equal(cn.totalCredit, 2360);
  assert.ok(cn.entries.some((e) => e.ledger === "Sales Return" && e.side === "DR" && e.amount === 2000));
  assert.ok(cn.entries.some((e) => e.ledger === "Ramesh Traders" && e.side === "CR" && e.amount === 2360));

  const dn = buildDoubleEntry({
    kind: "DEBIT_NOTE",
    party: "ABC Suppliers",
    amount: 1000,
    gstRate: 12,
    inclusive: false,
    businessState: "22",
    partyState: "27",
  });
  assert.equal(dn.totalDebit, 1120);
  assert.equal(dn.totalCredit, 1120);
  assert.ok(dn.entries.some((e) => e.ledger === "ABC Suppliers" && e.side === "DR" && e.amount === 1120));
  assert.ok(dn.entries.some((e) => e.ledger === "Input IGST" && e.side === "CR" && e.amount === 120));
});

test("double-entry Journal balances and rejects unbalanced entries", () => {
  const ok = buildDoubleEntry({
    kind: "JOURNAL",
    lines: [
      { ledger: "Depreciation Expense", side: "DR", amount: 5000 },
      { ledger: "Furniture & Fixtures", side: "CR", amount: 5000 },
    ],
  });
  assert.equal(ok.totalDebit, 5000);
  assert.equal(ok.totalCredit, 5000);

  assert.throws(() =>
    assertBalanced([
      { ledger: "Depreciation Expense", side: "DR", amount: 5000 },
      { ledger: "Furniture & Fixtures", side: "CR", amount: 4500 },
    ]),
  );
});

test("bill-wise FIFO allocation adjusts oldest first and treats excess as Advance", () => {
  const bills = [
    { voucherNumber: "INV-14", voucherDate: "2026-12-10", pendingAmount: 4000 },
    { voucherNumber: "INV-12", voucherDate: "2026-12-01", pendingAmount: 3000 },
  ];
  const res = allocateBillsFifo(5000, bills);
  assert.deepEqual(res.allocations, [
    { id: undefined, voucherNumber: "INV-12", amount: 3000 },
    { id: undefined, voucherNumber: "INV-14", amount: 2000 },
  ]);
  assert.equal(res.advance, 0);

  const excess = allocateBillsFifo(9000, bills);
  assert.equal(excess.advance, 2000);
  assert.match(excess.summaryText, /Advance Rs 2,000/);

  const preferred = allocateBillsFifo(3500, bills, "INV-14");
  assert.equal(preferred.allocations[0].voucherNumber, "INV-14");
  assert.equal(preferred.allocations[0].amount, 3500);
});

test("GSTIN validation and state extraction", () => {
  // Real GSTINs end in a check digit, so the samples are built with one.
  const withCheck = (stem: string) => stem + gstinChecksum(stem);
  const mp = withCheck("23ABCDE1234F1Z");
  const valid = validatePartyGstin(mp, "Madhya Pradesh");
  assert.equal(valid.ok, true);
  if (valid.ok) {
    assert.equal(valid.stateCode, "23");
    assert.equal(valid.stateName, "Madhya Pradesh");
  }
  const mismatch = validatePartyGstin(mp, "Maharashtra");
  assert.equal(mismatch.ok, false);
  assert.equal(isIntraState("22", "22ABCDE1234F1Z5"), true);
  assert.equal(isIntraState("22", "27ABCDE1234F1Z5"), false);
  assert.deepEqual(extractStateFromGstin("22ABCDE1234F1Z5"), { code: "22", name: "Chhattisgarh" });
});

test("Hinglish amount, relative date, payment mode, and expense head parsing", () => {
  assert.equal(parseHinglishAmount("Ramesh ne 5k UPI se diye"), 5000);
  assert.equal(parseHinglishAmount("5 hazar cash"), 5000);
  assert.equal(parseHinglishAmount("1.5 lakh udhaar"), 150000);
  assert.equal(parseHinglishAmount("paanch sau rupaye"), 500);
  assert.equal(parseHinglishAmount("do hazar paanch sau"), 2500);
  assert.equal(parseHinglishAmount("dedh lakh"), 150000);

  const sat = new Date("2026-12-19T06:00:00Z");
  assert.equal(parseRelativeHinglishDate("aaj ka bill", sat), "2026-12-19");
  assert.equal(parseRelativeHinglishDate("kal diya tha", sat), "2026-12-18");
  assert.equal(parseRelativeHinglishDate("parso mila", sat), "2026-12-17");
  assert.equal(parseRelativeHinglishDate("pichle somvar ko", sat), "2026-12-14");

  assert.equal(normalizePaymentMode("nagad"), "cash");
  assert.equal(normalizePaymentMode("GPay se bheja"), "bank");
  assert.equal(normalizePaymentMode("udhaar"), "credit");
  assert.equal(matchExpenseHead("Bijli bill 2400 cash"), "Electricity Expense");
  assert.equal(matchExpenseHead("Dukaan ka kiraya 15000"), "Rent Expense");
  assert.equal(extractBankName("HDFC se SBI me 50000 bheje"), "HDFC Bank");
});

test("GST rounding invariant holds on awkward inclusive totals", () => {
  const gst = calculateGst({ amount: 999, gstRate: 18, intraState: true, inclusive: true });
  assert.equal(Math.round((gst.taxable + gst.cgst + gst.sgst) * 100) / 100, 999);
});
