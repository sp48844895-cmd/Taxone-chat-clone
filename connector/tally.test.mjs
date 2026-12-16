import assert from "node:assert/strict";
import test from "node:test";

import { startMockTally } from "./mock-tally.mjs";
import { createLedgerXml, ensureCompany, ensureLedger, ensureStockItem, ensureUnit, ensureVoucherType, fetchCompanies, fetchLedgers, pushVoucher } from "./tally.mjs";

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
    const posted = () => tally.books.vouchers.filter((voucher) => voucher.number === "INV-104");
    assert.equal(posted().length, 1);
    assert.equal(posted()[0]?.party, "Mehta Traders");

    const again = await pushVoucher(tally.url, "Sharma & Associates Books", {
      kind: "SALES",
      date: "20261004",
      number: "INV-104",
      partyLedger: "Mehta Traders",
      accountLedger: "Sales Accounts",
      amount: "11800.00",
      narration: "retry",
    });
    assert.equal(again.created, 0);
    assert.equal(posted().length, 1);

    const company = await ensureCompany(tally.url, "BluePeak Books");
    assert.equal(company.created, 1);
    const unit = await ensureUnit(tally.url, "Sharma & Associates Books", "Box");
    assert.equal(unit.created, 1);
    const stock = await ensureStockItem(tally.url, "Sharma & Associates Books", { name: "HSN 6109", unit: "Box", hsn: "6109" });
    assert.equal(stock.created, 1);
    const voucherType = await ensureVoucherType(tally.url, "Sharma & Associates Books", "Sales");
    assert.equal(voucherType.created, 0);
    const gst = createLedgerXml("Sharma & Associates Books", "Mehta Traders", "Sundry Debtors", { gstin: "27AABCM1234R1ZV", state: "Maharashtra" });
    assert.match(gst, /27AABCM1234R1ZV/);
    assert.match(gst, /Maharashtra/);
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
