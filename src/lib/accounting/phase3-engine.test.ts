import test from "node:test";
import assert from "node:assert/strict";
import {
  buildDoubleEntry,
  buildReversalEntries,
  calculateGst,
  currentIndianFinancialYear,
  explainVoucherInPlainHindi,
  fromPaise,
  toPaise,
  validateFinancialYearDate,
  validateVoucherInvariants,
} from "./engine";

test("integer paise arithmetic eliminates JS float drift", () => {
  assert.equal(toPaise(0.1) + toPaise(0.2), 30);
  assert.equal(fromPaise(toPaise(0.1) + toPaise(0.2)), 0.3);
  assert.equal(toPaise("1,25,000.55"), 12500055);
  const gst = calculateGst({ amount: 333.33, gstRate: 18, intraState: true });
  assert.equal(gst.taxablePaise + gst.cgstPaise + gst.sgstPaise, gst.totalPaise);
  assert.equal(gst.igstPaise, 0);
  const inter = calculateGst({ amount: 999.99, gstRate: 5, intraState: false, inclusive: true });
  assert.equal(inter.taxablePaise + inter.igstPaise, inter.totalPaise);
});

test("all 7 voucher types produce exact balanced integer paise journal lines", () => {
  const cases = [
    buildDoubleEntry({ kind: "RECEIPT", party: "Ramesh Traders", amount: 5000, mode: "bank", bankName: "HDFC Bank" }),
    buildDoubleEntry({ kind: "PAYMENT", partyOrExpense: "Sharma Suppliers", amount: 12000, mode: "cash" }),
    buildDoubleEntry({ kind: "CONTRA", fromAccount: "Cash", toAccount: "HDFC Bank", amount: 25000 }),
    buildDoubleEntry({ kind: "SALES", party: "Ramesh Traders", amount: 10000, gstRate: 18, mode: "credit", businessState: "22", partyState: "22" }),
    buildDoubleEntry({ kind: "PURCHASE", party: "Delhi Wholesalers", amount: 20000, gstRate: 12, mode: "credit", businessState: "22", partyState: "07" }),
    buildDoubleEntry({ kind: "CREDIT_NOTE", party: "Ramesh Traders", amount: 1000, gstRate: 18, businessState: "22", partyState: "22" }),
    buildDoubleEntry({ kind: "DEBIT_NOTE", party: "Delhi Wholesalers", amount: 2000, gstRate: 12, businessState: "22", partyState: "07" }),
  ];
  for (const res of cases) {
    assert.equal(res.totalDebitPaise, res.totalCreditPaise);
    assert.ok(res.totalDebitPaise > 0);
  }
  assert.ok(cases[3].entries.some((e) => e.ledger === "Output CGST"));
  assert.ok(cases[3].entries.some((e) => e.ledger === "Output SGST"));
  assert.ok(cases[4].entries.some((e) => e.ledger === "Input IGST"));
});

test("IST Indian Financial Year validation and period lock", () => {
  const ref = new Date("2026-12-20T06:00:00Z"); // 20 Dec 2026 IST -> FY 2026-27
  const fy = currentIndianFinancialYear(ref);
  assert.equal(fy.start, "2026-04-01");
  assert.equal(fy.end, "2027-03-31");
  assert.equal(fy.label, "FY 2026-27");

  assert.equal(validateFinancialYearDate("2026-12-20", ref).inCurrentFy, true);
  assert.equal(validateFinancialYearDate("2025-12-20", ref).inCurrentFy, false);
  assert.equal(validateFinancialYearDate("2027-01-05", ref).isFuture, true);
  assert.equal(validateFinancialYearDate("2026-02-30", ref).validFormat, false);

  const receipt = buildDoubleEntry({ kind: "RECEIPT", party: "Ramesh", amount: 5000, mode: "cash" });
  const locked = validateVoucherInvariants({
    result: receipt,
    party: "Ramesh",
    voucherDate: "2026-10-15",
    now: ref,
    lockedThroughDate: "2026-10-31",
  });
  assert.equal(locked.ok, false);
  assert.ok(locked.errors.some((e) => e.code === "PERIOD_LOCKED"));
});

test("invariants detect duplicate, 10x anomaly, negative cash, negative stock, and high-value threshold", () => {
  const ref = new Date("2026-12-20T06:00:00Z");
  const payment = buildDoubleEntry({ kind: "PAYMENT", partyOrExpense: "Suresh", amount: 60000, mode: "cash" });
  const report = validateVoucherInvariants({
    result: payment,
    party: "Suresh",
    voucherDate: "2026-12-20",
    now: ref,
    sameDayEntries: [{ kind: "PAYMENT", party: "suresh", amountPaise: 6000000, date: "2026-12-20" }],
    partyAvgAmountPaise: 500000, // avg ₹5,000 -> ₹60,000 is 12x
    cashBalancePaise: 2000000,   // ₹20,000 cash -> goes negative
    stockChecks: [{ itemName: "Cement", requestedQty: 50, availableQty: 10, unit: "bag" }],
  });
  assert.equal(report.ok, true);
  assert.equal(report.requiresExtraConfirm, true);
  const codes = new Set(report.warnings.map((w) => w.code));
  assert.ok(codes.has("POSSIBLE_DUPLICATE"));
  assert.ok(codes.has("ANOMALY_10X"));
  assert.ok(codes.has("NEGATIVE_CASH"));
  assert.ok(codes.has("NEGATIVE_STOCK"));
  assert.ok(codes.has("HIGH_VALUE"));
});

test("buildReversalEntries flips DR/CR symmetrically and stays balanced", () => {
  const orig = buildDoubleEntry({ kind: "RECEIPT", party: "Ramesh", amount: 5000, mode: "bank", bankName: "HDFC Bank" });
  const rev = buildReversalEntries(orig.entries);
  assert.equal(rev.totalDebitPaise, orig.totalDebitPaise);
  assert.equal(rev.totalCreditPaise, orig.totalCreditPaise);
  assert.equal(rev.entries[0].ledger, "HDFC Bank");
  assert.equal(rev.entries[0].side, "CR");
  assert.equal(rev.entries[1].ledger, "Ramesh");
  assert.equal(rev.entries[1].side, "DR");
});

test("explainVoucherInPlainHindi produces clear Hinglish explanations for confirm card Kyun? button", () => {
  const rec = buildDoubleEntry({ kind: "RECEIPT", party: "Ramesh", amount: 5000, mode: "bank", bankName: "HDFC Bank" });
  const expRec = explainVoucherInPlainHindi({ result: rec, party: "Ramesh", mode: "bank", bankName: "HDFC Bank" });
  assert.match(expRec, /Ramesh/);
  assert.match(expRec, /HDFC Bank/);
  assert.match(expRec, /5,000/);

  const sale = buildDoubleEntry({ kind: "SALES", party: "Mohan", amount: 10000, gstRate: 18, mode: "credit", businessState: "22", partyState: "22" });
  const expSale = explainVoucherInPlainHindi({ result: sale, party: "Mohan", mode: "credit" });
  assert.match(expSale, /CGST/);
  assert.match(expSale, /SGST/);
  assert.match(expSale, /Mohan/);
});
