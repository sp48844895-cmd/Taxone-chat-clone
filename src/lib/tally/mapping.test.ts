import assert from "node:assert/strict";
import test from "node:test";

import { UNREGISTERED_REPLY } from "../isolation";
import {
  findForeignIdentifiers,
  matchLedger,
  missingLedgers,
  parseVoucherCsv,
  tallyDate,
} from "./mapping";

test("parses voucher rows and skips a header", () => {
  const rows = parseVoucherCsv(`date,number,party,ledger,amount,type
2026-10-04,INV-104,Mehta Traders,Sales Accounts,11800,sales
2026-10-09,PINV-9,Kapoor Textiles,Purchase Accounts,"5,600.5",purchase`);
  assert.equal(rows.length, 2);
  assert.equal(rows[0]?.amount, "11800.00");
  assert.equal(rows[0]?.kind, "SALES");
  assert.equal(rows[1]?.kind, "PURCHASE");
  assert.equal(rows[1]?.amount, "5600.50");
  assert.equal(tallyDate("2026-10-04"), "20261004");
});

test("suggests an existing ledger and otherwise the right Tally group", () => {
  const ledgers = [
    { name: "Mehta Traders", parent: "Sundry Debtors" },
    { name: "Sales Accounts", parent: "Sales Accounts" },
  ];
  const known = matchLedger("mehta traders", ledgers, "Sundry Debtors");
  assert.equal(known.create, false);
  assert.equal(known.name, "Mehta Traders");
  const created = matchLedger("Oasis Foods", ledgers, "Sundry Creditors");
  assert.equal(created.create, true);
  assert.equal(created.parent, "Sundry Creditors");
  const missing = missingLedgers(
    [{ partyLedger: "Oasis Foods", accountLedger: "Sales Accounts", kind: "SALES" }],
    ledgers,
  );
  assert.deepEqual(
    missing.map((ledger) => ledger.name),
    ["Oasis Foods"],
  );
});

test("blocks another client's GSTIN or phone inside an outbound message", () => {
  assert.equal(
    findForeignIdentifiers("GSTIN 24AABCK7781Q1Z9 is attached", [
      { phone: "919833445566", gstin: "24AABCK7781Q1Z9" },
    ]),
    "gstin",
  );
  assert.equal(
    findForeignIdentifiers("call 919833445566", [{ phone: "919833445566", gstin: null }]),
    "phone",
  );
  assert.equal(findForeignIdentifiers("Your own return is ready", [{ phone: "919833445566", gstin: "24AABCK7781Q1Z9" }]), null);
});

test("the unregistered reply contains no client identifiers", () => {
  assert.equal(UNREGISTERED_REPLY.includes("Mehta"), false);
  assert.equal(UNREGISTERED_REPLY.includes("27AABCM1234R1ZV"), false);
  assert.equal(UNREGISTERED_REPLY.includes("919820011223"), false);
  assert.match(UNREGISTERED_REPLY, /not registered/i);
});
