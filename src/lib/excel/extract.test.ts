import assert from "node:assert/strict";
import test from "node:test";

import { extractWorkbook, mapHeaders, parseIndianNumber } from "./extract";
import { gstSheetWorkbook, partyListCsv, purchaseRegisterCsv, salesRegisterWithMergedTitle } from "./samples";

test("parses Indian amounts and a merged multi-sheet sales register", () => {
  assert.equal(parseIndianNumber("1,18,000.50"), "118000.50");
  assert.equal(parseIndianNumber("(450.00)"), "450.00");
  const extracted = extractWorkbook(salesRegisterWithMergedTitle(), "sales-register-oct-2026.xlsx");
  assert.equal(extracted.sheetName, "Sales");
  assert.equal(extracted.headerRow, 3);
  assert.equal(extracted.kind, "SALES");
  assert.equal(extracted.rows.length, 2);
  assert.equal(extracted.rows[0]?.invoiceNo, "INV-104");
  assert.equal(extracted.rows[0]?.invoiceDate, "2026-10-04");
  assert.equal(extracted.rows[0]?.taxable, "100000.00");
  assert.equal(extracted.rows[0]?.total, "118000.00");
  assert.equal(extracted.rows[0]?.gstin, "29AADCB3344H1Z6");
  assert.equal(extracted.rows[1]?.invoiceDate, "2026-10-18");
  const bill = extracted.mappings.find((mapping) => mapping.field === "invoiceNo");
  assert.equal(bill?.header, "Bill #");
  assert.equal(bill?.source, "MOCK_AI");
});

test("remembers a column mapping for the same header template", () => {
  const first = extractWorkbook(salesRegisterWithMergedTitle(), "sales.xlsx");
  const remembered = { "bill #": "party" as const };
  const mapped = mapHeaders(first.headers, remembered);
  assert.equal(mapped.find((item) => item.header === "Bill #")?.field, "party");
  assert.equal(mapped.find((item) => item.header === "Bill #")?.source, "LEARNED");
});

test("reads a purchase CSV, a GST sheet, and a party list", () => {
  const purchase = extractWorkbook(Buffer.from(purchaseRegisterCsv()), "purchase-register.csv");
  assert.equal(purchase.kind, "PURCHASE");
  assert.equal(purchase.rows[0]?.party, "Kapoor Textiles");
  assert.equal(purchase.rows[0]?.igst, "9000.00");
  assert.equal(purchase.rows[0]?.invoiceDate, "2026-10-09");

  const gst = extractWorkbook(gstSheetWorkbook(), "gstr1-b2b.xlsx");
  assert.equal(gst.sheetName, "B2B");
  assert.equal(gst.rows[0]?.invoiceNo, "G1");
  assert.equal(gst.rows[0]?.invoiceDate, "2026-10-02");
  assert.equal(gst.rows[0]?.igst, "1800.00");

  const parties = extractWorkbook(Buffer.from(partyListCsv()), "party-list.csv");
  assert.equal(parties.kind, "PARTY");
  assert.equal(parties.rows.length, 2);
  assert.equal(parties.rows[0]?.gstin, "09AAPCS2211L1Z8");
});

test("reads quantity and unit on an inventory bill", () => {
  const csv = Buffer.from("Invoice No,Date,Party,Taxable,Total,Qty,Unit,HSN\nB-1,04/10/2026,Mehta Traders,1000,1180,4,Box,6109\n");
  const extracted = extractWorkbook(csv, "sales-bills.csv");
  assert.equal(extracted.rows[0]?.quantity, "4.00");
  assert.equal(extracted.rows[0]?.unit, "Box");
  assert.equal(extracted.rows[0]?.hsn, "6109");
});
