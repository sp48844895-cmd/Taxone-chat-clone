import test from "node:test";
import assert from "node:assert/strict";

import { buildGstr1, buildGstr3b, rateRows, setOff, type ReturnVoucher } from "./returns";

const v = (over: Partial<ReturnVoucher>): ReturnVoucher => ({
  kind: "SALES", number: "INV-1", date: "2026-11-05", party: "Asha", gstin: "", partyState: "", taxablePaise: 0, cgstPaise: 0, sgstPaise: 0, igstPaise: 0, totalPaise: 0, lines: [], ...over,
});
const line = (hsn: string, taxablePaise: number, gstRate: number, quantity = 1) => ({ hsn, description: hsn, quantity, unit: "pcs", taxablePaise, gstRate });

test("a voucher's tax is split by rate and the parts add back to the voucher exactly", () => {
  const mixed = v({ taxablePaise: 158333, cgstPaise: 7750, sgstPaise: 7750, totalPaise: 173833, lines: [line("1006", 100000, 5), line("9401", 58333, 18)] });
  const rows = rateRows(mixed);
  assert.deepEqual(rows.map((r) => r.gstRate), [5, 18]);
  assert.equal(rows.reduce((s, r) => s + r.cgstPaise, 0), 7750);
  assert.equal(rows.reduce((s, r) => s + r.sgstPaise, 0), 7750);
  assert.deepEqual(rows[0], { gstRate: 5, taxablePaise: 100000, cgstPaise: 2500, sgstPaise: 2500, igstPaise: 0 });
  // No lines: one row at the rate the totals imply.
  assert.deepEqual(rateRows(v({ taxablePaise: 100000, igstPaise: 18000, totalPaise: 118000 })), [{ gstRate: 18, taxablePaise: 100000, cgstPaise: 0, sgstPaise: 0, igstPaise: 18000 }]);
});

test("GSTR-1 sorts sales into B2B, B2C large and B2C small, and nets credit notes", () => {
  const vouchers = [
    v({ number: "INV-1", gstin: "24ABCDE1234F1Z5", party: "Gujarat Co", taxablePaise: 100000, igstPaise: 18000, totalPaise: 118000, lines: [line("9401", 100000, 18, 2)] }),
    v({ number: "INV-2", partyState: "27", taxablePaise: 50000, cgstPaise: 4500, sgstPaise: 4500, totalPaise: 59000, lines: [line("9401", 50000, 18, 1)] }),
    v({ number: "INV-3", partyState: "Karnataka", taxablePaise: 20000000, igstPaise: 3600000, totalPaise: 23600000, lines: [line("8471", 20000000, 18, 4)] }),
    v({ number: "INV-4", partyState: "Karnataka", taxablePaise: 30000, igstPaise: 1500, totalPaise: 31500, lines: [line("1006", 30000, 5, 10)] }),
    v({ kind: "CREDIT_NOTE", number: "CN-1", partyState: "27", taxablePaise: 10000, cgstPaise: 900, sgstPaise: 900, totalPaise: 11800, lines: [line("9401", 10000, 18, 1)] }),
    v({ kind: "PURCHASE", number: "P-1", gstin: "27AAAAA0000A1Z5", taxablePaise: 999900, cgstPaise: 1, sgstPaise: 1, totalPaise: 999902 }),
  ];
  const r = buildGstr1("2026-11", vouchers, "27");
  assert.deepEqual(r.b2b.map((row) => [row.number, row.placeOfSupply]), [["INV-1", "24"]]);
  assert.deepEqual(r.b2cl.map((row) => row.number), ["INV-3"]);
  assert.deepEqual(r.b2cs.map((row) => [row.placeOfSupply, row.gstRate, row.taxablePaise]), [["27", 18, 40000], ["29", 5, 30000]]);
  assert.equal(r.creditNotes.length, 1);
  assert.equal(r.totals.invoices, 4);
  assert.equal(r.totals.taxablePaise, 100000 + 50000 + 20000000 + 30000 - 10000);
  assert.deepEqual(r.documents, { from: "INV-1", to: "INV-4", count: 4 });
  // HSN summary: 9401 at 18% is INV-1 + INV-2 - CN-1.
  const chairs = r.hsn.find((row) => row.hsn === "9401");
  assert.deepEqual([chairs?.taxablePaise, chairs?.quantity, chairs?.igstPaise, chairs?.cgstPaise], [140000, 2, 18000, 3600]);
  assert.equal(r.hsn.reduce((s, row) => s + row.taxablePaise, 0), r.totals.taxablePaise, "HSN summary ties to the return total");
});

test("GSTR-1 warns about what must be fixed before filing", () => {
  const r = buildGstr1("2026-11", [
    v({ number: "INV-7", taxablePaise: 10000, cgstPaise: 900, sgstPaise: 900, totalPaise: 11800, lines: [line("", 10000, 18)] }),
    v({ number: "INV-7", gstin: "27AAAAA0000A1Z5", taxablePaise: 10000, cgstPaise: 900, sgstPaise: 900, totalPaise: 11800 }),
  ], "27");
  assert.match(r.warnings.join(" | "), /INV-7: party state not recorded/);
  assert.match(r.warnings.join(" | "), /2 invoice\(s\) have a line without an HSN/);
  assert.match(r.warnings.join(" | "), /used more than once: INV-7/);
});

test("input credit is set off in the statutory order and never CGST against SGST", () => {
  // IGST credit clears IGST, then CGST, then SGST.
  assert.deepEqual(setOff({ c: 500, s: 500, i: 300 }, { c: 0, s: 0, i: 1000 }), { due: { c: 0, s: 300, i: 0 }, left: { c: 0, s: 0, i: 0 } });
  // CGST credit cannot pay SGST: it carries forward while SGST is paid in cash.
  assert.deepEqual(setOff({ c: 100, s: 900, i: 0 }, { c: 1000, s: 0, i: 0 }), { due: { c: 0, s: 900, i: 0 }, left: { c: 900, s: 0, i: 0 } });
  // CGST and SGST credit left over can pay IGST.
  assert.deepEqual(setOff({ c: 0, s: 0, i: 500 }, { c: 300, s: 300, i: 0 }), { due: { c: 0, s: 0, i: 0 }, left: { c: 0, s: 100, i: 0 } });
});

test("GSTR-3B nets notes, sets credit off and flags credit that cannot be claimed yet", () => {
  const r = buildGstr3b("2026-11", [
    v({ taxablePaise: 100000, cgstPaise: 9000, sgstPaise: 9000, totalPaise: 118000 }),
    v({ kind: "CREDIT_NOTE", taxablePaise: 10000, cgstPaise: 900, sgstPaise: 900, totalPaise: 11800 }),
    v({ kind: "PURCHASE", gstin: "24ABCDE1234F1Z5", taxablePaise: 50000, igstPaise: 9000, totalPaise: 59000 }),
    v({ kind: "PURCHASE", taxablePaise: 10000, cgstPaise: 900, sgstPaise: 900, totalPaise: 11800 }),
    v({ kind: "DEBIT_NOTE", gstin: "24ABCDE1234F1Z5", taxablePaise: 5000, igstPaise: 900, totalPaise: 5900 }),
  ]);
  assert.deepEqual(r.outward, { taxablePaise: 90000, cgstPaise: 8100, sgstPaise: 8100, igstPaise: 0 });
  assert.deepEqual(r.itc, { taxablePaise: 55000, cgstPaise: 900, sgstPaise: 900, igstPaise: 8100 });
  // IGST credit 8100 clears CGST 8100; CGST credit 900 has nothing left to pay; SGST credit 900 pays SGST.
  assert.deepEqual(r.payable, { cgstPaise: 0, sgstPaise: 7200, igstPaise: 0, totalPaise: 7200 });
  assert.deepEqual(r.carryForward, { cgstPaise: 900, sgstPaise: 0, igstPaise: 0 });
  assert.match(r.warnings.join(" | "), /without the supplier's GSTIN carry Rs 18.00/);
});
