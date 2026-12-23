import assert from "node:assert/strict";
import test from "node:test";
import * as XLSX from "xlsx";

import { batchPreview, dateOf, entryProblem, entryToDraft, parseSheet, readDocTool, readDocumentWithAi, singleFacts } from "./doc-extract";
import { confirmationText, totals } from "./nlu";
import type { AiSettings, FetchLike } from "./nlu-ai";

const NOW = new Date("2026-12-11T10:00:00+05:30");

function sheetBytes(rows: unknown[][]): Uint8Array {
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), "Sheet1");
  return XLSX.write(wb, { type: "buffer", bookType: "xlsx" }) as Uint8Array;
}

test("dates in Indian and ISO styles", () => {
  assert.equal(dateOf("10/12/2026"), "2026-12-10");
  assert.equal(dateOf("10-12-26"), "2026-12-10");
  assert.equal(dateOf("2026-12-10"), "2026-12-10");
  assert.equal(dateOf("10 Dec 2026"), "2026-12-10");
  assert.equal(dateOf("46366"), "2026-12-10");
  assert.equal(dateOf("hello"), "");
});

test("sheet with a Type column becomes one entry per row", () => {
  const bytes = sheetBytes([
    ["Date", "Type", "Party Name", "Invoice No", "Taxable Value", "GST %", "Total"],
    ["10/12/2026", "Sale", "Ayush Enterprises", "A-1", 10000, 18, 11800],
    ["11/12/2026", "Purchase", "Sharma Steel", "P-7", 5000, 12, 5600],
    ["11/12/2026", "Receipt", "Ramesh Traders", "", "", "", 3000],
    ["12/12/2026", "Sale", "", "A-2", 100, 18, 118],
    ["", "", "", "", "", "", ""],
    ["Total", "", "", "", "", "", 20518],
  ]);
  const read = parseSheet(bytes, "entries.xlsx", "");
  assert.equal(read.recognized, true);
  assert.equal(read.entries.length, 3);
  assert.equal(read.skipped.length, 1);
  assert.equal(read.skipped[0]!.reason, "party ka naam nahi mila");
  const [sale, purchase, receipt] = read.entries;
  assert.equal(sale!.kind, "sale");
  assert.equal(sale!.total, 11800);
  assert.equal(sale!.gstRate, 18);
  assert.equal(sale!.date, "2026-12-10");
  assert.equal(purchase!.kind, "purchase");
  assert.equal(receipt!.kind, "receipt");
  assert.equal(receipt!.total, 3000);
  const preview = batchPreview(read.entries, read.skipped, "Excel");
  assert.match(preview, /3 entries mili, 1 row skip/);
  assert.match(preview, /haan likhiye/);
});

test("no Type column: the caption says sale, otherwise the type is asked for", () => {
  const rows = [["Date", "Customer", "Amount"], ["10/12/2026", "Gupta Kirana", 2360], ["10/12/2026", "Verma", 1180]];
  const noHint = parseSheet(sheetBytes(rows), "book1.xlsx", "");
  assert.equal(noHint.needsKind, true);
  assert.equal(noHint.entries.length, 0);
  const withCaption = parseSheet(sheetBytes(rows), "book1.xlsx", "ye sab sale hain");
  assert.equal(withCaption.entries.length, 2);
  assert.equal(withCaption.entries[0]!.kind, "sale");
  assert.equal(withCaption.entries[0]!.total, 2360);
});

test("csv works and item rows of one invoice merge", () => {
  const csv = "Invoice No,Date,Party,Item,Qty,Rate,GST,Type\nINV-9,2026-12-09,Test Party,Pipe,10,100,18,Sale\nINV-9,2026-12-09,Test Party,Elbow,5,40,18,Sale\n";
  const read = parseSheet(new TextEncoder().encode(csv), "items.csv", "");
  assert.equal(read.entries.length, 1);
  const entry = read.entries[0]!;
  assert.equal(entry.items.length, 2);
  assert.equal(entry.taxable, 1200);
  assert.equal(entry.gstRate, 18);
  assert.equal(entry.total, 1416);
});

test("unrecognised sheet is reported as such", () => {
  const read = parseSheet(sheetBytes([["foo", "bar"], [1, 2]]), "x.xlsx", "");
  assert.equal(read.recognized, false);
  assert.equal(read.entries.length, 0);
});

test("model output becomes a checked entry and a normal confirmation", () => {
  const payload = {
    content: [
      {
        type: "tool_use",
        input: {
          readable: true,
          entries: [
            {
              kind: "purchase",
              date: "2026-12-05",
              party: "Sharma Steel Traders",
              gstin: "27aapfu0939f1zv",
              invoice_no: "st/221",
              items: [{ name: "MS Pipe", hsn: "7306", qty: 10, unit: "pcs", rate: 500, gst_rate: 18, amount: 5000 }],
              taxable: 5000,
              gst: 900,
              total: 5900,
              payment_mode: "credit",
            },
          ],
        },
      },
    ],
  };
  const read = readDocTool(payload)!;
  assert.equal(read.readable, true);
  const entry = read.entries[0]!;
  assert.equal(entry.gstRate, 18);
  assert.equal(entry.invoiceNo, "ST/221");
  assert.equal(entryProblem(entry), "");
  const draft = entryToDraft(entry, "Photo", NOW);
  assert.equal(draft.kind, "purchase");
  assert.equal(totals(draft).gst, 900);
  assert.equal(totals(draft).total, 5900);
  assert.match(singleFacts(entry, "Photo"), /MS Pipe \(10 pcs x ₹500\) = ₹5,000/);
  assert.match(confirmationText(draft), /haan likhiye/);
});

test("expense is saved as a purchase and unreadable output is not readable", () => {
  const expense = readDocTool({ content: [{ type: "tool_use", input: { readable: true, entries: [{ kind: "expense", party: "Indian Oil", date: "2026-12-01", total: 2000, gst: 0 }] } }] })!;
  assert.equal(entryToDraft(expense.entries[0]!, "Photo", NOW).kind, "purchase");
  assert.equal(entryToDraft(expense.entries[0]!, "Photo", NOW).gstRate, 0);
  const bad = readDocTool({ content: [{ type: "tool_use", input: { readable: false, problem: "blurry", entries: [] } }] })!;
  assert.equal(bad.readable, false);
  assert.equal(readDocTool({ content: [] }), null);
});

test("photo request carries the image and the business, and bad replies fail politely", async () => {
  const settings: AiSettings = { apiKey: "test-key", mode: "live", model: "", timeoutMs: 1000 };
  let sent: { body?: string } = {};
  const ok: FetchLike = async (_url, init) => {
    sent = init;
    return { ok: true, status: 200, text: async () => "", json: async () => ({ content: [{ type: "tool_use", input: { readable: true, entries: [{ kind: "sale", party: "Ayush", total: 118, gst: 18, date: "2026-12-10" }] } }] }) };
  };
  const result = await readDocumentWithAi(settings, ok, { doc: { type: "image", media_type: "image/jpeg", data: "QUJD" }, ownName: "Suraj Traders", ownGstin: "", hint: "", now: NOW });
  assert.equal(result.readable, true);
  const body = JSON.parse(sent.body ?? "{}");
  assert.equal(body.messages[0].content[0].type, "image");
  assert.equal(body.messages[0].content[0].source.media_type, "image/jpeg");
  assert.match(body.system, /Suraj Traders/);
  assert.equal(body.tool_choice.name, "record_documents");
  const pdf = await readDocumentWithAi(settings, ok, { doc: { type: "document", media_type: "application/pdf", data: "QUJD" }, ownName: "X", ownGstin: "", hint: "", now: NOW });
  assert.equal(JSON.parse(sent.body ?? "{}").messages[0].content[0].type, "document");
  assert.equal(pdf.readable, true);
  const down: FetchLike = async () => ({ ok: false, status: 500, text: async () => "boom", json: async () => ({}) });
  const failed = await readDocumentWithAi(settings, down, { doc: { type: "image", media_type: "image/png", data: "QUJD" }, ownName: "X", ownGstin: "", hint: "", now: NOW });
  assert.equal(failed.readable, false);
  assert.equal(failed.problem, "ai_failed");
  const off = await readDocumentWithAi({ ...settings, mode: "mock" }, ok, { doc: { type: "image", media_type: "image/png", data: "QUJD" }, ownName: "X", ownGstin: "", hint: "", now: NOW });
  assert.equal(off.problem, "ai_off");
});
