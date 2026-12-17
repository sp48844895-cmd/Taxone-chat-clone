import assert from "node:assert/strict";
import { test } from "node:test";

import { askedPartyName, entriesText, findParty, partyHisabText, partyRows } from "./books-answer";
import type { LedgerVoucher } from "./party-ledger";

const NAMES = ["XYZ Enterprises", "XYZ Traders", "Ayush Enterprises", "Ramesh Kumar"];

function voucher(id: string, kind: string, date: string, party: string, amount: number): LedgerVoucher {
  return { id, kind, voucherDate: date, voucherNumber: id, partyLedger: party, amount: String(amount), taxable: String(amount), cgst: "", sgst: "", igst: "", status: "DRAFT" };
}

const BOOKS = [
  voucher("SAL-1", "SALES", "2026-12-01", "XYZ Enterprises", 200000),
  voucher("RCT-1", "RECEIPT", "2026-12-01", "XYZ Enterprises", 100000),
  voucher("SAL-2", "SALES", "2026-12-11", "XYZ Traders", 5000),
  voucher("SAL-3", "SALES", "2026-12-16", "XYZ Enterprises", 10000),
  voucher("PUR-1", "PURCHASE", "2026-12-11", "Ayush Enterprises", 8000),
];

test("the asked party name in details questions", () => {
  assert.equal(askedPartyName("Details of XYZ Enterprises"), "XYZ Enterprises");
  assert.equal(askedPartyName("XYZ Enterprises ki details dikhao"), "XYZ Enterprises");
  assert.equal(askedPartyName("Ramesh Kumar ka hisab 1-15 dec"), "Ramesh Kumar");
  assert.equal(askedPartyName("11 dec ki entries"), "");
});

test("details of a party finds only that party", () => {
  assert.deepEqual(findParty("Details of XYZ Enterprises", NAMES, true), { kind: "one", name: "XYZ Enterprises" });
  assert.deepEqual(findParty("details of ayush", NAMES, true), { kind: "one", name: "Ayush Enterprises" });
  assert.equal(findParty("details of XYZ", NAMES, true).kind, "many");
  assert.equal(findParty("details of Mahesh", NAMES, true).kind, "none");
  // Without a details word a partial name is not enough.
  assert.equal(findParty("ayush 500", NAMES, false).kind, "none");
});

test("party rows never pull in a party with a longer name", () => {
  const rows = partyRows(BOOKS, "XYZ Enterprises");
  assert.deepEqual(rows.map((row) => row.id), ["SAL-1", "RCT-1", "SAL-3"]);
  const text = partyHisabText("XYZ Enterprises", rows, null);
  assert.match(text, /XYZ Enterprises ka hisab/);
  assert.doesNotMatch(text, /SAL-2/);
  assert.match(text, /Lena hai: ₹1,10,000\.00/);
});

test("party hisab for dates carries the opening balance", () => {
  const rows = partyRows(BOOKS, "XYZ Enterprises");
  const text = partyHisabText("XYZ Enterprises", rows, { from: "2026-12-16", to: "2026-12-31", label: "16 Dec 2026 se 31 Dec 2026" });
  assert.match(text, /Opening balance: ₹1,00,000\.00 Dr/);
  assert.match(text, /SAL-3/);
  assert.doesNotMatch(text, /SAL-1/);
});

test("entries of one day list only that day, with income and expense", () => {
  const text = entriesText(BOOKS, [{ type: "EXPENSE", amount: 500, category: "Fuel", entryDate: "2026-12-11", party: "", mode: "Cash" }], { from: "2026-12-11", to: "2026-12-11", label: "11 Dec 2026" });
  assert.match(text, /11 Dec 2026 ki entries/);
  assert.match(text, /SAL-2/);
  assert.match(text, /PUR-1/);
  assert.match(text, /Kharcha \(Fuel\)/);
  assert.doesNotMatch(text, /SAL-1|SAL-3/);
  assert.match(text, /Entries: 3/);
  assert.match(entriesText(BOOKS, [], { from: "2026-12-05", to: "2026-12-05", label: "05 Dec 2026" }), /koi entry nahi/);
});
