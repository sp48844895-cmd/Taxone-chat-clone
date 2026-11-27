import assert from "node:assert/strict";
import test from "node:test";

import { startMockTally } from "./mock-tally.mjs";
import { ensureLedger, fetchCompanies, fetchLedgers, pushVoucher } from "./tally.mjs";

test("mock Tally lists companies, creates a missing ledger, and posts a sales voucher", async () => {
  const tally = await startMockTally(0);
  try {
    const companies = await fetchCompanies(tally.url);
    assert.ok(companies.includes("Sharma & Associates Books"));

    const before = await fetchLedgers(tally.url, "Sharma & Associates Books");
    assert.equal(before.some((ledger) => ledger.name === "Oasis Foods"), false);
    await ensureLedger(tally.url, "Sharma & Associates Books", "Oasis Foods", "Sundry Debtors");
    const after = await fetchLedgers(tally.url, "Sharma & Associates Books");
    assert.ok(after.some((ledger) => ledger.name === "Oasis Foods" && ledger.parent === "Sundry Debtors"));

    await ensureLedger(tally.url, "Sharma & Associates Books", "Mehta Traders", "Sundry Debtors");
    const pushed = await pushVoucher(tally.url, "Sharma & Associates Books", {
      kind: "SALES",
      date: "20261004",
      number: "INV-104",
      partyLedger: "Mehta Traders",
      accountLedger: "Sales Accounts",
      amount: "11800.00",
      narration: "Practiq test",
    });
    assert.ok(pushed.voucherId);
    assert.equal(tally.books.vouchers.length, 1);
    assert.equal(tally.books.vouchers[0]?.party, "Mehta Traders");
  } finally {
    await new Promise((resolve, reject) => {
      tally.server.close((error) => (error ? reject(error) : resolve()));
    });
  }
});

test("mock Tally rejects a voucher when the party ledger is missing", async () => {
  const tally = await startMockTally(0);
  try {
    await assert.rejects(
      () => pushVoucher(tally.url, "Oasis Foods Books", {
        kind: "PURCHASE",
        date: "20261009",
        number: "PINV-1",
        partyLedger: "Unknown Vendor",
        accountLedger: "Purchase Accounts",
        amount: "100.00",
        narration: "",
      }),
      /does not exist/,
    );
  } finally {
    await new Promise((resolve, reject) => {
      tally.server.close((error) => (error ? reject(error) : resolve()));
    });
  }
});
