import assert from "node:assert/strict";
import { test } from "node:test";

import { categoryOf, drCr, findLedgers, outstandingText, readTallyQuestion, type BookLedger } from "./books";

const groups = [
  { name: "Sundry Debtors", parent: "Current Assets" },
  { name: "Raipur Parties", parent: "Sundry Debtors" },
  { name: "Current Assets", parent: "Primary" },
  { name: "Misc", parent: "" },
];

test("category walks up to the nearest key group", () => {
  assert.equal(categoryOf("Raipur Parties", groups), "Sundry Debtors");
  assert.equal(categoryOf("Sundry Debtors", groups), "Sundry Debtors");
  assert.equal(categoryOf("Misc", groups), "Misc");
});

test("Dr and Cr follow Tally signs", () => {
  assert.equal(drCr(-125000), "₹1,25,000 Dr");
  assert.equal(drCr(500.5), "₹500.5 Cr");
  assert.equal(drCr(0), "₹0");
});

test("WhatsApp questions only when the message says tally", () => {
  assert.equal(readTallyQuestion("Ramesh ka balance"), null);
  assert.deepEqual(readTallyQuestion("tally"), { kind: "help" });
  assert.deepEqual(readTallyQuestion("Tally me Ramesh Traders ka balance kitna hai"), { kind: "balance", name: "ramesh traders" });
  assert.deepEqual(readTallyQuestion("tally outstanding"), { kind: "outstanding", side: "both" });
  assert.deepEqual(readTallyQuestion("tally se kitna lena hai"), { kind: "outstanding", side: "receivable" });
  assert.deepEqual(readTallyQuestion("tally dena baki"), { kind: "outstanding", side: "payable" });
  assert.deepEqual(readTallyQuestion("tally cash"), { kind: "cash" });
  assert.deepEqual(readTallyQuestion("tally bank balance"), { kind: "bank" });
  assert.deepEqual(readTallyQuestion("tally stock bat"), { kind: "stock", name: "bat" });
});

test("ledger search and outstanding text", () => {
  const ledgers: BookLedger[] = [
    { name: "Ramesh Traders", parent: "Sundry Debtors", category: "Sundry Debtors", closing: -5000 },
    { name: "Ramesh Kumar", parent: "Sundry Debtors", category: "Sundry Debtors", closing: -200 },
    { name: "Kapoor Textiles", parent: "Sundry Creditors", category: "Sundry Creditors", closing: 12000 },
    { name: "Cash", parent: "Cash-in-Hand", category: "Cash-in-Hand", closing: -800 },
  ];
  assert.deepEqual(findLedgers("ramesh traders", ledgers).map((l) => l.name), ["Ramesh Traders"]);
  assert.deepEqual(findLedgers("ramesh", ledgers).map((l) => l.name).sort(), ["Ramesh Kumar", "Ramesh Traders"]);
  assert.deepEqual(findLedgers("kap tex", ledgers).map((l) => l.name), ["Kapoor Textiles"]);
  const text = outstandingText(ledgers, "both");
  assert.match(text, /Lena hai \(Debtors\): ₹5,200/);
  assert.match(text, /Dena hai \(Creditors\): ₹12,000/);
});
