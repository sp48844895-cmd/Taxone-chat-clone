import * as XLSX from "xlsx";

import { BANK_SAMPLES, type IndianBank } from "@/lib/bank/samples";

export type ParsedTransaction = {
  postedOn: string;
  narration: string;
  debit: string;
  credit: string;
  balance: string;
};

export type ParsedStatement = {
  bank: IndianBank | "UNKNOWN";
  scanned: boolean;
  transactions: ParsedTransaction[];
};

type Columns = {
  date: number;
  narration: number;
  debit: number;
  credit: number;
  balance: number;
  amount: number;
  drcr: number;
};

const HEADER_ALIASES: Record<Exclude<keyof Columns, never>, string[]> = {
  date: ["txn date", "tran date", "transaction date", "date", "value date"],
  narration: ["transaction remarks", "narration", "description", "particulars", "remarks"],
  debit: ["withdrawal amt.", "withdrawal amount (inr)", "withdrawal", "debit", "dr"],
  credit: ["deposit amt.", "deposit amount (inr)", "deposit", "credit", "cr"],
  balance: ["closing balance", "balance (inr)", "balance", "bal"],
  amount: ["amount"],
  drcr: ["dr / cr", "dr/cr"],
};

export function looksLikeStatement(filename: string, mime?: string | null): boolean {
  const name = filename.toLowerCase();
  const mimeOk = !mime || /pdf|csv|sheet|excel|spreadsheet/.test(mime);
  return mimeOk && /statement|passbook|hdfc|icici|axis|kotak|sbi|bank/.test(name);
}

export function bankFromFilename(filename: string): IndianBank | null {
  const name = filename.toLowerCase();
  if (name.includes("hdfc")) return "HDFC";
  if (name.includes("icici")) return "ICICI";
  if (name.includes("axis")) return "AXIS";
  if (name.includes("kotak")) return "KOTAK";
  if (/(^|[^a-z])sbi([^a-z]|$)|state bank/.test(name)) return "SBI";
  return null;
}

export function parseStatementText(text: string, filename = ""): ParsedStatement {
  const table = parseTable(text);
  const bank = detectBank(text, filename) ?? (table ? "UNKNOWN" : bankFromFilename(filename) ?? "UNKNOWN");
  if (!table || table.rows.length === 0) {
    throw new Error("No transactions were found in that statement.");
  }
  return { bank, scanned: false, transactions: table.rows };
}

export function parseStatementFile(input: {
  filename: string;
  mime?: string | null;
  bytes: Buffer;
}): ParsedStatement {
  const filename = input.filename;
  const lower = filename.toLowerCase();
  if (lower.endsWith(".csv") || (input.mime ?? "").includes("csv")) {
    return parseStatementText(input.bytes.toString("utf8"), filename);
  }
  if (lower.endsWith(".xlsx") || lower.endsWith(".xls") || /sheet|excel/.test(input.mime ?? "")) {
    return parseStatementText(excelToText(input.bytes), filename);
  }
  const text = extractPdfText(input.bytes);
  const scanned = text.trim().length < 40;
  if (scanned) {
    const bank = bankFromFilename(filename);
    if (!bank) {
      throw new Error("This PDF looks scanned. Name the file with the bank (hdfc, sbi, icici, axis, or kotak) so mock OCR can read the sample layout, or upload a digital PDF, Excel, or CSV.");
    }
    const parsed = parseStatementText(BANK_SAMPLES[bank], filename);
    return { ...parsed, bank, scanned: true };
  }
  return parseStatementText(text, filename);
}

export function extractPdfText(bytes: Buffer): string {
  const raw = bytes.toString("latin1");
  const parts: string[] = [];
  const pattern = /\((?:\\\)|\\.|[^\\)])*\)/g;
  for (const match of raw.matchAll(pattern)) {
    parts.push(unescapePdf(match[0].slice(1, -1)));
  }
  return parts.join("\n");
}

export function textPdf(lines: string[]): Buffer {
  const content = lines
    .map((line, index) => `BT /F1 9 Tf 36 ${760 - index * 12} Td (${escapePdf(line)}) Tj ET`)
    .join("\n");
  const objects = [
    "1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj",
    "2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj",
    "3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >> endobj",
    `4 0 obj << /Length ${content.length} >> stream\n${content}\nendstream endobj`,
    "5 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Courier >> endobj",
  ];
  let body = "%PDF-1.4\n";
  const offsets = [0];
  for (const object of objects) {
    offsets.push(body.length);
    body += `${object}\n`;
  }
  const xref = body.length;
  body += `xref\n0 ${objects.length + 1}\n`;
  body += "0000000000 65535 f \n";
  for (let index = 1; index < offsets.length; index += 1) {
    body += `${String(offsets[index]).padStart(10, "0")} 00000 n \n`;
  }
  body += `trailer << /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return Buffer.from(body, "latin1");
}

export function scannedPdf(): Buffer {
  const content = "0.95 g 36 700 540 40 re f";
  const objects = [
    "1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj",
    "2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj",
    "3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R >> endobj",
    `4 0 obj << /Length ${content.length} >> stream\n${content}\nendstream endobj`,
  ];
  let body = "%PDF-1.4\n% scanned image\n";
  const offsets = [0];
  for (const object of objects) {
    offsets.push(body.length);
    body += `${object}\n`;
  }
  const xref = body.length;
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let index = 1; index < offsets.length; index += 1) {
    body += `${String(offsets[index]).padStart(10, "0")} 00000 n \n`;
  }
  body += `trailer << /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return Buffer.from(body, "latin1");
}

function excelToText(bytes: Buffer): string {
  const book = XLSX.read(bytes, { type: "buffer" });
  const sheetName = book.SheetNames[0];
  if (!sheetName) {
    return "";
  }
  const sheet = book.Sheets[sheetName];
  if (!sheet) {
    return "";
  }
  return XLSX.utils.sheet_to_csv(sheet);
}

function parseTable(text: string): { rows: ParsedTransaction[] } | null {
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  const headerIndex = lines.findIndex((line) => detectColumns(splitRow(line)));
  if (headerIndex === -1) {
    return null;
  }
  const columns = detectColumns(splitRow(lines[headerIndex] ?? ""));
  if (!columns) {
    return null;
  }
  const rows: ParsedTransaction[] = [];
  for (const line of lines.slice(headerIndex + 1)) {
    const cells = splitRow(line);
    const postedOn = normalizeDate(cells[columns.date] ?? "");
    const narration = (cells[columns.narration] ?? "").trim();
    if (!postedOn || !narration || /opening balance/i.test(narration)) {
      continue;
    }
    const sides = amountsFrom(cells, columns);
    if (!sides) {
      continue;
    }
    rows.push({
      postedOn,
      narration,
      debit: sides.debit,
      credit: sides.credit,
      balance: money(cells[columns.balance] ?? ""),
    });
  }
  return { rows };
}

function detectColumns(cells: string[]): Columns | null {
  const normalized = cells.map((cell) => cell.trim().toLowerCase());
  const find = (key: keyof Columns) => {
    const aliases = HEADER_ALIASES[key];
    return normalized.findIndex((cell) => aliases.some((alias) => headerMatch(cell, alias)));
  };
  const date = find("date");
  const narration = find("narration");
  const balance = find("balance");
  if (date < 0 || narration < 0) {
    return null;
  }
  return {
    date,
    narration,
    debit: find("debit"),
    credit: find("credit"),
    balance,
    amount: find("amount"),
    drcr: find("drcr"),
  };
}

function amountsFrom(cells: string[], columns: Columns): { debit: string; credit: string } | null {
  if (columns.amount >= 0 && columns.drcr >= 0) {
    const amount = money(cells[columns.amount] ?? "");
    const side = (cells[columns.drcr] ?? "").trim().toUpperCase();
    if (!amount) {
      return null;
    }
    if (side.startsWith("CR")) {
      return { debit: "", credit: amount };
    }
    return { debit: amount, credit: "" };
  }
  const debit = columns.debit >= 0 ? money(cells[columns.debit] ?? "") : "";
  const credit = columns.credit >= 0 ? money(cells[columns.credit] ?? "") : "";
  if (!debit && !credit) {
    return null;
  }
  return { debit, credit };
}

function headerMatch(cell: string, alias: string): boolean {
  if (alias.length <= 3) {
    return cell === alias;
  }
  return cell === alias || cell.includes(alias);
}

function detectBank(text: string, filename: string): IndianBank | null {
  const fromName = bankFromFilename(filename);
  if (fromName) {
    return fromName;
  }
  const head = text.slice(0, 500).toLowerCase();
  if (head.includes("withdrawal amt") || head.includes("hdfc")) return "HDFC";
  if (head.includes("txn date") || head.includes("state bank")) return "SBI";
  if (head.includes("transaction remarks") || head.includes("icici")) return "ICICI";
  if (head.includes("particulars") || head.includes("axis")) return "AXIS";
  if (head.includes("dr / cr") || head.includes("kotak")) return "KOTAK";
  return null;
}

function splitRow(line: string): string[] {
  const cells: string[] = [];
  let current = "";
  let quoted = false;
  for (const char of line) {
    if (char === '"') {
      quoted = !quoted;
      continue;
    }
    if (char === "," && !quoted) {
      cells.push(current.trim());
      current = "";
      continue;
    }
    current += char;
  }
  cells.push(current.trim());
  return cells;
}

function normalizeDate(value: string): string | null {
  const match = value.trim().match(/^(\d{1,2})[/\-.](\d{1,2})[/\-.](\d{2,4})$/);
  if (!match) {
    return null;
  }
  const day = match[1]?.padStart(2, "0") ?? "";
  const month = match[2]?.padStart(2, "0") ?? "";
  const rawYear = match[3] ?? "";
  const year = rawYear.length === 2 ? `20${rawYear}` : rawYear;
  return `${year}-${month}-${day}`;
}

function money(value: string): string {
  const cleaned = value.replace(/[,₹\s]/g, "");
  if (!cleaned || cleaned === "-" || cleaned === "0" || cleaned === "0.00") {
    return "";
  }
  if (!/^\d+(\.\d{1,2})?$/.test(cleaned)) {
    return "";
  }
  return Number(cleaned).toFixed(2);
}

function escapePdf(value: string): string {
  return value.replaceAll("\\", "\\\\").replaceAll("(", "\\(").replaceAll(")", "\\)");
}

function unescapePdf(value: string): string {
  return value.replaceAll("\\(", "(").replaceAll("\\)", ")").replaceAll("\\\\", "\\");
}
