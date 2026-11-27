import assert from "node:assert/strict";
import test from "node:test";

import * as XLSX from "xlsx";

import { AXIS_CSV, HDFC_CSV, ICICI_CSV, KOTAK_CSV, SBI_CSV } from "./samples";
import { parseStatementFile, parseStatementText, scannedPdf, textPdf } from "./parse";
import { memoryToken, suggestLedger } from "./suggest";

test("reads HDFC, SBI, ICICI, Axis, and Kotak statement exports", () => {
  const hdfc = parseStatementText(HDFC_CSV, "hdfc.csv");
  assert.equal(hdfc.bank, "HDFC");
  assert.equal(hdfc.transactions.length, 4);
  assert.equal(hdfc.transactions[0]?.postedOn, "2026-10-01");
  assert.equal(hdfc.transactions[0]?.debit, "450.00");
  assert.equal(hdfc.transactions[1]?.credit, "11800.00");
  assert.equal(hdfc.transactions[1]?.balance, "136800.50");

  const sbi = parseStatementText(SBI_CSV, "sbi-statement.csv");
  assert.equal(sbi.bank, "SBI");
  assert.equal(sbi.transactions[0]?.credit, "15000.00");
  assert.equal(sbi.transactions[1]?.debit, "8500.00");

  const icici = parseStatementText(ICICI_CSV);
  assert.equal(icici.bank, "ICICI");
  assert.equal(icici.transactions[2]?.credit, "18000.00");

  const axis = parseStatementText(AXIS_CSV, "axis.csv");
  assert.equal(axis.bank, "AXIS");
  assert.equal(axis.transactions[0]?.debit, "17.70");

  const kotak = parseStatementText(KOTAK_CSV, "kotak.csv");
  assert.equal(kotak.bank, "KOTAK");
  assert.equal(kotak.transactions[0]?.credit, "75000.00");
  assert.equal(kotak.transactions[1]?.debit, "3200.00");
});

test("reads an Excel workbook and a text PDF, and mock-reads a scanned PDF", () => {
  const rows = HDFC_CSV.trim().split(/\n/).map((line) => line.split(","));
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(rows), "Statement");
  const xlsx = parseStatementFile({
    filename: "hdfc-october.xlsx",
    bytes: XLSX.write(book, { type: "buffer", bookType: "xlsx" }) as Buffer,
  });
  assert.equal(xlsx.transactions.length, 4);
  assert.equal(xlsx.scanned, false);

  const pdf = parseStatementFile({
    filename: "sbi-statement.pdf",
    bytes: textPdf(SBI_CSV.split(/\n/)),
  });
  assert.equal(pdf.bank, "SBI");
  assert.equal(pdf.transactions.length, 3);
  assert.equal(pdf.scanned, false);

  const scan = parseStatementFile({
    filename: "hdfc-scanned.pdf",
    bytes: scannedPdf(),
  });
  assert.equal(scan.scanned, true);
  assert.equal(scan.bank, "HDFC");
  assert.equal(scan.transactions[0]?.narration.includes("SWIGGY"), true);
});

test("mock AI suggests ledgers and then prefers a confirmed mapping", () => {
  const swiggy = suggestLedger("UPI-SWIGGY-BANGALORE", []);
  assert.equal(swiggy.source, "MOCK_AI");
  assert.equal(swiggy.ledger, "Staff Welfare");
  assert.equal(swiggy.voucherKind, "PAYMENT");

  const learned = suggestLedger("UPI-SWIGGY-MUMBAI", [{ token: "SWIGGY", ledger: "Drawing" }]);
  assert.equal(learned.source, "LEARNED");
  assert.equal(learned.ledger, "Drawing");
  assert.equal(memoryToken("UPI-SWIGGY-BANGALORE"), "SWIGGY");

  const atm = suggestLedger("ATM WDL HDFC ATM ANDHERI", []);
  assert.equal(atm.voucherKind, "CONTRA");
  assert.equal(atm.ledger, "Cash");
});
