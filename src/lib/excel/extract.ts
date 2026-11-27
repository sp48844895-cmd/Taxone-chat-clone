import * as XLSX from "xlsx";

export const FIELDS = [
  "invoiceNo",
  "date",
  "party",
  "gstin",
  "taxable",
  "cgst",
  "sgst",
  "igst",
  "total",
  "hsn",
  "quantity",
  "unit",
] as const;

export type Field = (typeof FIELDS)[number];
export type RegisterKind = "SALES" | "PURCHASE" | "PARTY";
export type MapSource = "LEARNED" | "KEYWORD" | "MOCK_AI";

export type ColumnMapping = {
  field: Field;
  header: string;
  source: MapSource;
};

export type RegisterRecord = {
  invoiceNo: string;
  invoiceDate: string;
  party: string;
  gstin: string;
  taxable: string;
  cgst: string;
  sgst: string;
  igst: string;
  total: string;
  hsn: string;
  quantity: string;
  unit: string;
};

export type WorkbookExtract = {
  sheetName: string;
  headerRow: number;
  kind: RegisterKind;
  fingerprint: string;
  headers: string[];
  mappings: ColumnMapping[];
  rows: RegisterRecord[];
  dataRows: string[][];
};

const KEYWORDS: Record<Field, string[]> = {
  invoiceNo: ["invoice number", "invoice no", "inv no", "bill no", "voucher no", "document no", "doc no"],
  date: ["invoice date", "bill date", "voucher date", "document date", "date"],
  party: ["party name", "customer name", "supplier name", "vendor name", "trade name", "legal name", "party", "customer", "supplier", "vendor"],
  gstin: ["gstin/uin of recipient", "gstin/uin", "gstin", "gst no", "gst number"],
  taxable: ["taxable value", "taxable amount", "taxable amt", "assessable value", "basic amount", "taxable"],
  cgst: ["cgst amount", "cgst amt", "cgst"],
  sgst: ["sgst amount", "sgst amt", "utgst amount", "utgst", "sgst"],
  igst: ["igst amount", "igst amt", "igst"],
  total: ["invoice value", "grand total", "net amount", "total amount", "total"],
  hsn: ["hsn/sac", "hsn code", "hsn", "sac"],
  quantity: ["billed qty", "quantity", "qty"],
  unit: ["uom", "uqc", "unit"],
};

const MOCK_AI: { pattern: RegExp; field: Field }[] = [
  { pattern: /^bill\s*#?$/, field: "invoiceNo" },
  { pattern: /^inv\s*#$/, field: "invoiceNo" },
  { pattern: /^cust(omer)?$/, field: "party" },
  { pattern: /^buyer$/, field: "party" },
  { pattern: /^gstn$/, field: "gstin" },
  { pattern: /^value$/, field: "taxable" },
  { pattern: /tax amt$/, field: "taxable" },
  { pattern: /^amt$/, field: "total" },
  { pattern: /^qty$/, field: "quantity" },
];

export function extractWorkbook(
  bytes: Buffer,
  filename: string,
  remembered: Record<string, Field> = {},
): WorkbookExtract {
  const lower = filename.toLowerCase();
  const book = lower.endsWith(".csv")
    ? XLSX.read(bytes.toString("utf8"), { type: "string" })
    : XLSX.read(bytes, { type: "buffer" });
  let best: { sheetName: string; grid: string[][]; headerRow: number; score: number } | null = null;
  for (const sheetName of book.SheetNames) {
    const sheet = book.Sheets[sheetName];
    if (!sheet) {
      continue;
    }
    const grid = readGrid(sheet);
    const found = findHeader(grid);
    if (found && (!best || found.score > best.score)) {
      best = { sheetName, grid, headerRow: found.row, score: found.score };
    }
  }
  if (!best || best.score < 2) {
    throw new Error("No header row with invoice, party, date, or tax columns was found.");
  }
  const headers = best.grid[best.headerRow]?.map((cell) => cell.trim()) ?? [];
  const mappings = mapHeaders(headers, remembered);
  const dataRows = best.grid.slice(best.headerRow + 1);
  const rows = materialize(dataRows, headers, mappings);
  const kind = detectKind(filename, best.sheetName, mappings.map((item) => item.field));
  return {
    sheetName: best.sheetName,
    headerRow: best.headerRow + 1,
    kind,
    fingerprint: fingerprint(headers),
    headers,
    mappings,
    rows,
    dataRows,
  };
}

export function remapRows(
  headers: string[],
  rawRows: string[][],
  mappings: ColumnMapping[],
): RegisterRecord[] {
  return materialize(rawRows, headers, mappings);
}

export function fingerprint(headers: string[]): string {
  return headers.map((header) => header.trim().toLowerCase()).filter(Boolean).join("|");
}

export function mapHeaders(headers: string[], remembered: Record<string, Field>): ColumnMapping[] {
  const candidates: { field: Field; header: string; source: MapSource; score: number; index: number }[] = [];
  headers.forEach((header, index) => {
    const learned = remembered[header.trim().toLowerCase()];
    if (learned) {
      candidates.push({ field: learned, header, source: "LEARNED", score: 100, index });
      return;
    }
    const keyword = keywordMatch(header);
    if (keyword) {
      candidates.push({ field: keyword.field, header, source: "KEYWORD", score: keyword.score, index });
      return;
    }
    const mock = mockMatch(header);
    if (mock) {
      candidates.push({ field: mock, header, source: "MOCK_AI", score: 5, index });
    }
  });
  candidates.sort((a, b) => b.score - a.score || a.index - b.index);
  const used = new Set<Field>();
  const chosen: ColumnMapping[] = [];
  for (const candidate of candidates) {
    if (used.has(candidate.field)) {
      continue;
    }
    used.add(candidate.field);
    chosen.push({ field: candidate.field, header: candidate.header, source: candidate.source });
  }
  return chosen.sort((a, b) => FIELDS.indexOf(a.field) - FIELDS.indexOf(b.field));
}

export function parseIndianNumber(value: string): string {
  const trimmed = value.trim();
  if (!trimmed || trimmed === "-" || trimmed === "—") {
    return "";
  }
  const negative = /^\(.*\)$/.test(trimmed);
  const cleaned = trimmed.replace(/[₹,\s]/g, "").replace(/[()]/g, "");
  if (!/^\d+(\.\d+)?$/.test(cleaned)) {
    return "";
  }
  const amount = Number(cleaned);
  if (!Number.isFinite(amount) || amount === 0) {
    return "";
  }
  return (negative ? amount : amount).toFixed(2);
}

export function parseIndianDate(value: string | number): string {
  if (typeof value === "number" && value > 20000 && value < 80000) {
    return excelSerialToIso(value);
  }
  const text = String(value).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    return text;
  }
  if (/^\d+(\.\d+)?$/.test(text)) {
    const serial = Number(text);
    if (serial > 20000 && serial < 80000) {
      return excelSerialToIso(serial);
    }
  }
  const match = text.match(/^(\d{1,2})[/\-.](\d{1,2})[/\-.](\d{2,4})$/);
  if (!match) {
    return "";
  }
  let dayNum = Number(match[1]);
  let monthNum = Number(match[2]);
  if (monthNum > 12 && dayNum <= 12) {
    const swap = dayNum;
    dayNum = monthNum;
    monthNum = swap;
  }
  const day = String(dayNum).padStart(2, "0");
  const month = String(monthNum).padStart(2, "0");
  const rawYear = match[3] ?? "";
  const year = rawYear.length === 2 ? `20${rawYear}` : rawYear;
  return `${year}-${month}-${day}`;
}

export function looksLikeRegister(filename: string): boolean {
  const name = filename.toLowerCase();
  if (!/\.(xlsx|xls|csv)$/.test(name)) {
    return false;
  }
  return !/statement|passbook/.test(name);
}

function readGrid(sheet: XLSX.WorkSheet): string[][] {
  const ref = sheet["!ref"];
  if (!ref) {
    return [];
  }
  const range = XLSX.utils.decode_range(ref);
  const grid: string[][] = [];
  for (let rowIndex = range.s.r; rowIndex <= range.e.r; rowIndex += 1) {
    const row: string[] = [];
    for (let column = range.s.c; column <= range.e.c; column += 1) {
      const cell = sheet[XLSX.utils.encode_cell({ r: rowIndex, c: column })] as XLSX.CellObject | undefined;
      row.push(cell ? formatCell(cell) : "");
    }
    grid.push(row);
  }
  for (const merge of sheet["!merges"] ?? []) {
    const value = grid[merge.s.r - range.s.r]?.[merge.s.c - range.s.c] ?? "";
    for (let rowIndex = merge.s.r; rowIndex <= merge.e.r; rowIndex += 1) {
      for (let column = merge.s.c; column <= merge.e.c; column += 1) {
        const row = grid[rowIndex - range.s.r];
        if (row && !row[column - range.s.c]) {
          row[column - range.s.c] = value;
        }
      }
    }
  }
  return grid;
}

function formatCell(cell: XLSX.CellObject): string {
  if (cell.v instanceof Date) {
    const year = cell.v.getUTCFullYear();
    const month = String(cell.v.getUTCMonth() + 1).padStart(2, "0");
    const day = String(cell.v.getUTCDate()).padStart(2, "0");
    return `${year}-${month}-${day}`;
  }
  if (cell.t === "n" && typeof cell.v === "number" && looksLikeDateFormat(cell.z)) {
    return excelSerialToIso(cell.v);
  }
  if (cell.w) {
    return String(cell.w).trim();
  }
  return cell.v === undefined || cell.v === null ? "" : String(cell.v).trim();
}

function looksLikeDateFormat(format: XLSX.NumberFormat | undefined): boolean {
  if (typeof format !== "string") {
    return false;
  }
  if (!format) {
    return false;
  }
  return /[dy]/i.test(format) && !/^[#0,.]+$/.test(format);
}

function findHeader(grid: string[][]): { row: number; score: number } | null {
  let best: { row: number; score: number } | null = null;
  const limit = Math.min(grid.length, 30);
  for (let row = 0; row < limit; row += 1) {
    const score = (grid[row] ?? []).reduce((sum, cell) => sum + (keywordMatch(cell)?.score ?? 0), 0);
    if (!best || score > best.score) {
      best = { row, score };
    }
  }
  return best && best.score >= 2 ? best : null;
}

function keywordMatch(header: string): { field: Field; score: number } | null {
  const cell = header.trim().toLowerCase();
  if (!cell) {
    return null;
  }
  let best: { field: Field; score: number } | null = null;
  for (const field of FIELDS) {
    for (const alias of KEYWORDS[field]) {
      if (cell === alias || cell.includes(alias)) {
        const score = alias.length + (cell === alias ? 2 : 0);
        if (!best || score > best.score) {
          best = { field, score };
        }
      }
    }
  }
  return best;
}

function mockMatch(header: string): Field | null {
  const cell = header.trim().toLowerCase();
  return MOCK_AI.find((item) => item.pattern.test(cell))?.field ?? null;
}

function materialize(rows: string[][], headers: string[], mappings: ColumnMapping[]): RegisterRecord[] {
  const index = new Map(mappings.map((mapping) => [mapping.field, headers.indexOf(mapping.header)]));
  const records: RegisterRecord[] = [];
  for (const row of rows) {
    const read = (field: Field) => {
      const column = index.get(field) ?? -1;
      return column >= 0 ? (row[column] ?? "").trim() : "";
    };
    const party = read("party");
    const invoiceNo = read("invoiceNo");
    if (!party && !invoiceNo) {
      continue;
    }
    const invoiceDate = parseIndianDate(read("date"));
    records.push({
      invoiceNo,
      invoiceDate,
      party,
      gstin: read("gstin").toUpperCase(),
      taxable: parseIndianNumber(read("taxable")),
      cgst: parseIndianNumber(read("cgst")),
      sgst: parseIndianNumber(read("sgst")),
      igst: parseIndianNumber(read("igst")),
      total: parseIndianNumber(read("total")),
      hsn: read("hsn"),
      quantity: parseIndianNumber(read("quantity")) || read("quantity"),
      unit: read("unit"),
    });
  }
  return records;
}

function detectKind(filename: string, sheetName: string, fields: Field[]): RegisterKind {
  const hasAmount = fields.some((field) => field === "taxable" || field === "total" || field === "cgst" || field === "igst");
  if (!hasAmount) {
    return "PARTY";
  }
  const label = `${filename} ${sheetName}`.toLowerCase();
  return label.includes("purchase") ? "PURCHASE" : "SALES";
}

function excelSerialToIso(serial: number): string {
  const utc = new Date(Date.UTC(1899, 11, 30) + Math.round(serial) * 86400000);
  return utc.toISOString().slice(0, 10);
}
