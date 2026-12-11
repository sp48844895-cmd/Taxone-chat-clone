import assert from "node:assert/strict";
import { test } from "node:test";

import { classifyCustomerText, parseLedgerEntry, parsePartyCommand, todayInIndia } from "./customer-commands";
import { parseEntry } from "./parse-entry";

const NOW = new Date("2026-12-11T06:00:00Z");

test("help, greeting and cancel are recognised", () => {
  assert.equal(classifyCustomerText("help").kind, "help");
  assert.equal(classifyCustomerText("Madad").kind, "help");
  assert.equal(classifyCustomerText("Hi").kind, "greeting");
  assert.equal(classifyCustomerText("namaste!").kind, "greeting");
  assert.equal(classifyCustomerText("cancel").kind, "cancel");
  assert.equal(classifyCustomerText("Hi, sale to Ramesh rs 500").kind, "other");
});

test("client add reads name, phone and GSTIN", () => {
  const party = parsePartyCommand("client add Ramesh Traders 9876543210 GSTIN 27AAPFU0939F1ZV");
  assert.deepEqual(party, { name: "Ramesh Traders", gstin: "27AAPFU0939F1ZV", phone: "919876543210", email: "" });
  assert.equal(parsePartyCommand("add party Sharma Steel, sharma@example.com")?.email, "sharma@example.com");
  assert.equal(parsePartyCommand("naya client Gupta Kirana")?.name, "Gupta Kirana");
  assert.equal(parsePartyCommand("client add")?.name, "");
  assert.equal(parsePartyCommand("sale to Ramesh rs 500"), null);
});

test("payment and receipt entries", () => {
  assert.deepEqual(parseLedgerEntry("payment 5000 to Sharma Steel cash", NOW), {
    kind: "PAYMENT", party: "Sharma Steel", amount: "5000.00", mode: "Cash", date: "2026-12-11",
  });
  assert.deepEqual(parseLedgerEntry("receipt rs 3,000 from Ramesh Traders upi 05-12-2026", NOW), {
    kind: "RECEIPT", party: "Ramesh Traders", amount: "3000.00", mode: "Bank", date: "2026-12-05",
  });
  assert.equal(parseLedgerEntry("payment to Sharma Steel", NOW)?.amount, "");
  assert.equal(parseLedgerEntry("payment 5000", NOW)?.party, "");
  assert.equal(parseLedgerEntry("sale to X rs 100", NOW), null);
});

test("help examples parse as complete sales and purchase entries", () => {
  const sale = parseEntry("sale to Ramesh Traders rs 11800 inv 101 18% 12-12-2026 cash").draft;
  assert.equal(sale.party, "Ramesh Traders");
  assert.equal(sale.amount, "11800.00");
  assert.equal(sale.invoiceNo, "101");
  assert.equal(sale.gstRate, "18");
  assert.equal(sale.kind, "SALES");
  assert.equal(sale.payment, "Cash");
  assert.equal(sale.date, "2026-12-12");
  const purchase = parseEntry("purchase from Sharma Steel rs 5900 inv P22 12% 12-12-2026 credit").draft;
  assert.equal(purchase.party, "Sharma Steel");
  assert.equal(purchase.kind, "PURCHASE");
  assert.equal(purchase.payment, "Credit");
});

test("India date is used for today", () => {
  assert.equal(todayInIndia(new Date("2026-12-10T20:00:00Z")), "2026-12-11");
});
