import assert from "node:assert/strict";
import { test } from "node:test";

import { balanceLabel, buildLedger, summarizeParties } from "./party-ledger";

const v = (id: string, kind: string, date: string, party: string, amount: string) => ({ id, kind, voucherDate: date, voucherNumber: id, partyLedger: party, amount, taxable: amount, cgst: "", sgst: "", igst: "", status: "QUEUED" });

test("party summary groups vouchers per party with net balance", () => {
  const rows = summarizeParties(
    [{ id: "p1", name: "Ayush Enterprises", gstin: "", phone: "", email: "" }],
    [v("1", "SALES", "2026-12-10", "ayush enterprises", "118000"), v("2", "RECEIPT", "2026-12-11", "Ayush Enterprises", "18000"), v("3", "PURCHASE", "2026-12-11", "Akash Trader", "11200")],
  );
  const ayush = rows.find((row) => row.name === "Ayush Enterprises")!;
  assert.equal(ayush.sales, 118000);
  assert.equal(ayush.receipts, 18000);
  assert.equal(ayush.net, 100000);
  assert.equal(ayush.entries, 2);
  assert.equal(ayush.lastDate, "2026-12-11");
  const akash = rows.find((row) => row.name === "Akash Trader")!;
  assert.equal(akash.id, "");
  assert.equal(akash.net, -11200);
  assert.equal(balanceLabel(akash.net), "Dena hai");
});

test("ledger runs a balance in date order", () => {
  const { rows, closing } = buildLedger([v("2", "PAYMENT", "2026-12-12", "X", "5000"), v("1", "PURCHASE", "2026-12-11", "X", "11200"), v("3", "SALES", "2026-12-13", "X", "2000")]);
  assert.deepEqual(rows.map((row) => row.id), ["1", "2", "3"]);
  assert.equal(rows[0]!.balance, -11200);
  assert.equal(rows[1]!.balance, -6200);
  assert.equal(closing, -4200);
});
