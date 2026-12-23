import { aiFetch, documentKind } from "@/lib/ai-usage/record";
import * as XLSX from "xlsx";

import { aiEnabled, type AiSettings, type FetchLike } from "@/lib/desk/nlu-ai";
import { emptyEntryDraft, indiaDate, type EntryDraft } from "@/lib/desk/nlu";

/** Entries read from a customer's photo, PDF or spreadsheet, before they are confirmed. */

export type DocKind = "sale" | "purchase" | "expense" | "payment" | "receipt";
export type DocPartyInfo = { name: string; gstin: string; address: string };
export type DocItem = { name: string; modelName?: string; hsn?: string; qty: number | null; unit: string; rate: number | null; gstRate: number | null; amount: number | null };
export type DocEntry = {
  kind: DocKind | "";
  date: string;
  party: string;
  gstin: string;
  soldBy?: DocPartyInfo | null;
  billTo?: DocPartyInfo | null;
  invoiceNo: string;
  items: DocItem[];
  taxable: number | null;
  gst: number | null;
  total: number | null;
  gstRate: number | null;
  mode: "" | "cash" | "bank" | "credit";
};

export const MAX_MEDIA_BYTES = 10 * 1024 * 1024;
export const MAX_SHEET_ROWS = 200;

const KINDS: DocKind[] = ["sale", "purchase", "expense", "payment", "receipt"];
const RATES = [0, 0.25, 3, 5, 12, 18, 28];

const round = (value: number) => Math.round(value * 100) / 100;

export function numberOf(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value !== "string") return null;
  const cleaned = value.replace(/[,₹\s]|rs\.?|inr/gi, "").replace(/%$/, "");
  if (!cleaned) return null;
  const negative = /^\(.*\)$/.test(cleaned);
  const parsed = Number(cleaned.replace(/[()]/g, ""));
  return Number.isFinite(parsed) ? (negative ? -parsed : parsed) : null;
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/** YYYY-MM-DD from 2026-12-10, 10-12-2026, 10/12/26, 10 Dec 2026 or an Excel serial number. Empty when unreadable. */
export function dateOf(value: unknown): string {
  if (value instanceof Date && !Number.isNaN(value.getTime())) return indiaDate(value);
  const text = String(value ?? "").trim();
  if (!text) return "";
  let m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/.exec(text);
  if (m) return build(Number(m[1]), Number(m[2]), Number(m[3]));
  m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})/.exec(text);
  if (m) {
    const year = Number(m[3]) < 100 ? 2000 + Number(m[3]) : Number(m[3]);
    return build(year, Number(m[2]), Number(m[1]));
  }
  m = /^(\d{1,2})[\s-]+([a-z]{3})[a-z]*[\s,-]+(\d{2,4})/i.exec(text);
  if (m) {
    const month = MONTHS.indexOf(m[2]!.toLowerCase()) + 1;
    const year = Number(m[3]) < 100 ? 2000 + Number(m[3]) : Number(m[3]);
    return month ? build(year, month, Number(m[1])) : "";
  }
  if (/^\d{5}(\.\d+)?$/.test(text)) {
    const serial = Number(text);
    if (serial > 30000 && serial < 80000) return new Date(Date.UTC(1899, 11, 30) + Math.floor(serial) * 86400000).toISOString().slice(0, 10);
  }
  return "";
}

function build(year: number, month: number, day: number): string {
  if (month < 1 || month > 12 || day < 1 || day > 31 || year < 2000 || year > 2100) return "";
  return String(year).padStart(4, "0") + "-" + String(month).padStart(2, "0") + "-" + String(day).padStart(2, "0");
}

function cleanText(value: unknown, max: number): string {
  return typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, max) : "";
}

/** Fills the gaps: total from taxable + gst, rate from gst / taxable, and so on. */
export function completeEntry(entry: DocEntry): DocEntry {
  const next = { ...entry };
  const itemsTotal = next.items.reduce((sum, item) => sum + (item.amount ?? 0), 0);
  if (next.total === null && next.taxable !== null && next.gst !== null) next.total = round(next.taxable + next.gst);
  if (next.taxable === null && next.total !== null && next.gst !== null) next.taxable = round(next.total - next.gst);
  if (next.gst === null && next.total !== null && next.taxable !== null) next.gst = round(next.total - next.taxable);
  if (next.total === null && next.taxable === null && itemsTotal > 0) next.taxable = round(itemsTotal);
  if (next.total === null && next.taxable !== null && next.gstRate !== null) {
    next.gst = round((next.taxable * next.gstRate) / 100);
    next.total = round(next.taxable + next.gst);
  }
  if (next.gstRate === null && next.taxable && next.gst !== null && next.taxable > 0) {
    const derived = (next.gst / next.taxable) * 100;
    const near = RATES.find((rate) => Math.abs(rate - derived) < 0.6);
    next.gstRate = near ?? round(derived);
  }
  if (next.gstRate === null) {
    const rates = [...new Set(next.items.map((item) => item.gstRate).filter((rate): rate is number => rate !== null))];
    if (rates.length === 1) next.gstRate = rates[0]!;
  }
  if (next.gstRate === null && next.gst === 0) next.gstRate = 0;
  return next;
}

export function blankEntry(): DocEntry {
  return { kind: "", date: "", party: "", gstin: "", invoiceNo: "", items: [], taxable: null, gst: null, total: null, gstRate: null, mode: "" };
}

/** A usable entry has a type, a party and an amount. */
export function entryProblem(entry: DocEntry): string {
  if (!entry.kind) return "type samajh nahi aaya";
  if (!entry.party) return "party ka naam nahi mila";
  if (!(entry.total && entry.total > 0)) return "amount nahi mila";
  return "";
}

// ---------- the model reads photos and PDFs ----------

const DOC_TOOL = {
  name: "record_documents",
  description: "Record every accounting entry found in the document.",
  input_schema: {
    type: "object",
    properties: {
      readable: { type: "boolean", description: "False when the file is not an invoice, bill, receipt or voucher, or is too blurry to read." },
      problem: { type: ["string", "null"], description: "Short reason in English when readable is false." },
      entries: {
        type: "array",
        items: {
          type: "object",
          properties: {
            kind: { type: "string", enum: KINDS },
            date: { type: ["string", "null"], description: "YYYY-MM-DD" },
            party: { type: ["string", "null"], description: "The other side: the buyer on a sale, the seller / shop on a purchase or expense, the payer or payee on a receipt or payment." },
            gstin: { type: ["string", "null"], description: "GSTIN of the party (not of the customer's own firm)." },
            invoice_no: { type: ["string", "null"] },
            sold_by: { type: ["object", "null"], description: "Seller / Supplier / Vendor / Sold By / From printed on the bill.", properties: { name: { type: ["string", "null"] }, gstin: { type: ["string", "null"] }, address: { type: ["string", "null"] } } },
            bill_to: { type: ["object", "null"], description: "Buyer / Customer / Bill To / Billed To / Ship To printed on the bill.", properties: { name: { type: ["string", "null"] }, gstin: { type: ["string", "null"] }, address: { type: ["string", "null"] } } },
            items: {
              type: "array",
              items: {
                type: "object",
                properties: {
                  name: { type: "string" },
                  model_name: { type: ["string", "null"], description: "Product model name / variant if printed." },
                  hsn: { type: ["string", "null"], description: "HSN/SAC code if printed." },
                  qty: { type: ["number", "null"] },
                  unit: { type: ["string", "null"] },
                  rate: { type: ["number", "null"] },
                  gst_rate: { type: ["number", "null"] },
                  amount: { type: ["number", "null"], description: "Line amount before GST." },
                },
                required: ["name"],
              },
            },
            taxable: { type: ["number", "null"], description: "Total before GST." },
            gst: { type: ["number", "null"], description: "Total GST (CGST + SGST or IGST)." },
            total: { type: ["number", "null"], description: "Grand total payable." },
            gst_rate: { type: ["number", "null"], description: "Overall GST percent when one rate applies." },
            payment_mode: { type: ["string", "null"], enum: ["cash", "bank", "credit", null] },
          },
          required: ["kind"],
        },
      },
    },
    required: ["readable", "entries"],
  },
} as const;

export function docSystemPrompt(info: { ownName: string; ownGstin: string; today: string; hint: string }): string {
  return [
    "You read photos and PDFs of Indian business documents (tax invoices, bills, receipts, payment slips, vouchers) for a small business that keeps its books by chatting with a WhatsApp bot.",
    "The business that sent the file is: " + (info.ownName || "unknown") + (info.ownGstin ? " (GSTIN " + info.ownGstin + ")" : "") + ". Today is " + info.today + " (India).",
    "Call record_documents exactly once.",
    "- ALWAYS extract BOTH sold_by (Seller / Supplier / Vendor / Sold By / From) AND bill_to (Buyer / Customer / Bill To / Billed To / Ship To) with their name, gstin, and address whenever visible on the invoice.",
    "- If the business is sold_by (the seller issuing the invoice), kind is sale and party is bill_to.name. If the business is bill_to (the buyer), kind is purchase and party is sold_by.name. Match using the name or GSTIN.",
    "- If you cannot tell which side the business is, treat a bill from a shop or supplier as a purchase and a bill issued by the business letterhead as a sale.",
    "- Fuel, rent, electricity, travel, repairs and similar bills paid by the business are expense (party = the shop or vendor).",
    "- A payment slip, UPI / bank transfer screenshot or cash receipt showing money paid out is payment, money received is receipt.",
    "- Dates are YYYY-MM-DD. Indian dates are day first (10/12/2026 is 10 December 2026).",
    "- Amounts in rupees as plain numbers, no commas. total is the final amount payable including GST.",
    "- Copy values exactly as printed. Never invent a party, number or amount: use null when it is not visible.",
    "- One document is normally one entry. Only return several entries when the file clearly contains several separate bills or vouchers.",
    "- If the file is not an accounting document or is unreadable, set readable=false with a short problem.",
    info.hint ? "The customer's caption: " + info.hint.slice(0, 300) : "",
  ].filter(Boolean).join("\n");
}

type ModelDoc = { type: "image" | "document"; media_type: string; data: string };

export function docMessageContent(doc: ModelDoc, textInstruction: string) {
  const block = doc.type === "image"
    ? { type: "image", source: { type: "base64", media_type: doc.media_type, data: doc.data } }
    : { type: "document", source: { type: "base64", media_type: doc.media_type, data: doc.data } };
  return [block, { type: "text", text: textInstruction }];
}

export type DocReading = { readable: boolean; problem: string; entries: DocEntry[] };

/** Reads the record_documents tool call out of a Messages API response. */
export function readDocTool(payload: unknown): DocReading | null {
  const content = (payload as { content?: unknown })?.content;
  if (!Array.isArray(content)) return null;
  const block = content.find((item) => item && typeof item === "object" && (item as { type?: string }).type === "tool_use") as { input?: Record<string, unknown> } | undefined;
  if (!block?.input) return null;
  const input = block.input;
  const list = Array.isArray(input.entries) ? input.entries : [];
  const entries: DocEntry[] = [];
  for (const raw of list.slice(0, 20)) {
    if (!raw || typeof raw !== "object") continue;
    const row = raw as Record<string, unknown>;
    const kind = KINDS.includes(row.kind as DocKind) ? (row.kind as DocKind) : "";
    const items: DocItem[] = (Array.isArray(row.items) ? row.items : []).slice(0, 40).flatMap((item) => {
      if (!item || typeof item !== "object") return [];
      const i = item as Record<string, unknown>;
      const name = cleanText(i.name, 80);
      const modelName = cleanText(i.model_name, 80) || undefined;
      const hsn = cleanText(i.hsn, 12).replace(/\D/g, "") || undefined;
      return name ? [{ name, ...(modelName ? { modelName } : {}), ...(hsn ? { hsn } : {}), qty: numberOf(i.qty), unit: cleanText(i.unit, 10), rate: numberOf(i.rate), gstRate: numberOf(i.gst_rate), amount: numberOf(i.amount) }] : [];
    });
    const mode = row.payment_mode === "cash" || row.payment_mode === "bank" || row.payment_mode === "credit" ? row.payment_mode : "";
    const parsePartyObj = (obj: unknown): DocPartyInfo | null => {
      if (!obj || typeof obj !== "object") return null;
      const o = obj as Record<string, unknown>;
      const name = cleanText(o.name, 80);
      const gstin = cleanText(o.gstin, 15).toUpperCase().replace(/[^0-9A-Z]/g, "");
      const address = cleanText(o.address, 160);
      return name || gstin ? { name, gstin, address } : null;
    };
    const soldBy = parsePartyObj(row.sold_by);
    const billTo = parsePartyObj(row.bill_to);
    entries.push(
      completeEntry({
        kind,
        date: dateOf(row.date),
        party: cleanText(row.party, 80) || (kind === "sale" ? (billTo?.name || soldBy?.name || "") : (soldBy?.name || billTo?.name || "")),
        gstin: cleanText(row.gstin, 15).toUpperCase().replace(/[^0-9A-Z]/g, "") || (kind === "sale" ? (billTo?.gstin || "") : (soldBy?.gstin || "")),
        soldBy,
        billTo,
        invoiceNo: cleanText(row.invoice_no, 24).toUpperCase(),
        items,
        taxable: numberOf(row.taxable),
        gst: numberOf(row.gst),
        total: numberOf(row.total),
        gstRate: numberOf(row.gst_rate),
        mode,
      }),
    );
  }
  return { readable: input.readable !== false && entries.length > 0, problem: cleanText(input.problem, 200), entries };
}

const MODELS = ["claude-sonnet-4-6", "claude-haiku-4-5"];

export async function readDocumentWithAi(
  settings: AiSettings,
  fetchImpl: FetchLike,
  input: { doc?: ModelDoc; sheetText?: string; ownName: string; ownGstin: string; hint: string; now: Date },
): Promise<DocReading & { error?: string }> {
  if (!aiEnabled(settings)) return { readable: false, problem: "ai_off", entries: [] };
  const system = docSystemPrompt({ ownName: input.ownName, ownGstin: input.ownGstin, today: indiaDate(input.now), hint: input.hint });
  const content = input.doc
    ? docMessageContent(input.doc, "Read this document and call record_documents.")
    : "Rows from the customer's spreadsheet (CSV). Turn each real transaction row into an entry and call record_documents.\n\n" + (input.sheetText ?? "").slice(0, 30000);
  const models = [settings.model, ...MODELS].filter((item, index, all) => item && all.indexOf(item) === index);
  let lastError = "";
  for (const model of models) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Math.max(settings.timeoutMs, 45000));
    try {
      const response = await aiFetch(documentKind(input), "document-read", fetchImpl, (process.env.ANTHROPIC_BASE_URL?.trim() || "https://api.anthropic.com") + "/v1/messages", {
        method: "POST",
        headers: { "content-type": "application/json", "x-api-key": settings.apiKey, "anthropic-version": "2023-06-01" },
        body: JSON.stringify({
          model,
          max_tokens: 4000,
          temperature: 0,
          system,
          tools: [DOC_TOOL],
          tool_choice: { type: "tool", name: DOC_TOOL.name },
          messages: [{ role: "user", content }],
        }),
        signal: controller.signal,
      });
      if (!response.ok) {
        lastError = model + ": HTTP " + response.status + " " + (await response.text()).slice(0, 200);
        if (response.status === 401 || response.status === 403) break;
        continue;
      }
      const reading = readDocTool(await response.json());
      if (!reading) {
        lastError = model + ": no usable tool output";
        continue;
      }
      return reading;
    } catch (error) {
      lastError = model + ": " + (error instanceof Error ? error.message : String(error));
    } finally {
      clearTimeout(timer);
    }
  }
  return { readable: false, problem: "ai_failed", entries: [], error: lastError };
}

// ---------- spreadsheets ----------

type Column = "type" | "date" | "party" | "invoiceNo" | "gstin" | "item" | "qty" | "rate" | "gstRate" | "taxable" | "gst" | "total" | "mode";

const HEADERS: [Column, RegExp][] = [
  ["gstRate", /^((gst|tax|igst)\s*(%|rate|percent)|(gst|tax)\s*%|gst\s*rate)$/],
  ["type", /^(voucher\s*type|vch\s*type|entry\s*type|txn\s*type|transaction\s*type|type|kind|dr\s*\/\s*cr)$/],
  ["date", /^(invoice\s*date|bill\s*date|voucher\s*date|txn\s*date|transaction\s*date|date|dt|tarikh)$/],
  ["invoiceNo", /^(invoice\s*(no|number|#)\.?|bill\s*(no|number)\.?|inv\.?\s*(no|number)\.?|voucher\s*(no|number)\.?|vch\s*no\.?|ref(erence)?\s*(no|number)?\.?|number|no\.?)$/],
  ["gstin", /^(party\s*)?(gstin|gst\s*(no|number)|gstin\/uin)$/],
  ["party", /^(party(\s*name)?|customer(\s*name)?|supplier(\s*name)?|vendor(\s*name)?|client(\s*name)?|ledger|name|particulars|account|party\s*ledger)$/],
  ["item", /^(item(\s*name)?|description|product(\s*name)?|goods|details|narration|particular)$/],
  ["qty", /^(qty|quantity|nos|units)$/],
  ["rate", /^(rate|price|unit\s*price|unit\s*rate|rate\s*\/\s*unit)$/],
  ["taxable", /^(taxable(\s*(value|amount|amt))?|amount\s*before\s*(tax|gst)|basic(\s*amount)?|sub\s*total|net\s*amount\s*before\s*tax)$/],
  ["gst", /^(gst(\s*(amount|amt))?|tax(\s*(amount|amt))?|total\s*(gst|tax)|igst(\s*amount)?)$/],
  ["total", /^(total(\s*(amount|amt|value))?|grand\s*total|invoice\s*(value|amount|total)|bill\s*(value|amount)|net\s*(amount|total)|amount|amt|value|payable)$/],
  ["mode", /^(payment\s*mode|mode(\s*of\s*payment)?|mode|pay\s*mode)$/],
];

function columnOf(header: unknown): Column | null {
  const text = String(header ?? "").toLowerCase().replace(/[_.]/g, " ").replace(/\s+/g, " ").trim();
  if (!text) return null;
  for (const [column, pattern] of HEADERS) if (pattern.test(text)) return column;
  return null;
}

export function kindFromText(value: unknown): DocKind | "" {
  const text = String(value ?? "").toLowerCase().trim();
  if (!text) return "";
  if (/(^|\b)(credit\s*note|debit\s*note)\b/.test(text)) return "";
  if (/sale|sales|bikri|becha|^s$|outward|income/.test(text)) return "sale";
  if (/purchase|purch|^pur$|kharid|buy|^p$|inward/.test(text)) return "purchase";
  if (/expense|exp\b|kharch|kharcha|spend/.test(text)) return "expense";
  if (/payment|paid|pay\b|^pmt$|diya|^pay$|debit/.test(text)) return "payment";
  if (/receipt|received|rcpt|^rct$|mila|aaya|credit/.test(text)) return "receipt";
  return "";
}

export type SheetReading = {
  entries: DocEntry[];
  skipped: { row: number; reason: string }[];
  needsKind: boolean;
  recognized: boolean;
  csv: string;
};

export function parseSheet(bytes: Uint8Array, filename: string, hint: string): SheetReading {
  const empty: SheetReading = { entries: [], skipped: [], needsKind: false, recognized: false, csv: "" };
  let workbook: XLSX.WorkBook;
  try {
    workbook = XLSX.read(bytes, { type: "buffer", cellDates: false, raw: false, dateNF: "yyyy-mm-dd" });
  } catch {
    return empty;
  }
  const sheetName = workbook.SheetNames.find((name) => {
    const ref = workbook.Sheets[name]?.["!ref"];
    return Boolean(ref) && XLSX.utils.sheet_to_json(workbook.Sheets[name]!, { header: 1 }).length > 0;
  });
  if (!sheetName) return empty;
  const sheet = workbook.Sheets[sheetName]!;
  const grid = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, raw: false, dateNF: "yyyy-mm-dd", blankrows: false, defval: "" });
  const csv = XLSX.utils.sheet_to_csv(sheet, { dateNF: "yyyy-mm-dd" });
  let headerAt = -1;
  let columns: Column[] = [];
  for (let r = 0; r < Math.min(grid.length, 15); r++) {
    const found = (grid[r] ?? []).map(columnOf);
    const distinct = new Set(found.filter(Boolean));
    if (distinct.size >= 2 && (distinct.has("party") || distinct.has("total") || distinct.has("taxable"))) {
      headerAt = r;
      const seen = new Set<Column>();
      columns = found.map((column) => {
        if (!column || seen.has(column)) return null as never;
        seen.add(column);
        return column;
      });
      break;
    }
  }
  if (headerAt < 0) return { ...empty, csv };
  // A bare "GST" column holding small numbers is the rate, not the tax amount.
  if (columns.includes("gst") && !columns.includes("gstRate")) {
    const at = columns.indexOf("gst");
    const values = grid.slice(headerAt + 1, headerAt + 1 + MAX_SHEET_ROWS).map((cells) => numberOf(cells[at])).filter((value): value is number => value !== null);
    if (values.length && Math.max(...values) <= 28) columns[at] = "gstRate";
  }
  const has = (column: Column) => columns.includes(column);
  const hintKind = kindFromText((filename + " " + hint).replace(/\.(xlsx|xls|csv)$/i, ""));
  const needsKind = !has("type") && !hintKind;
  const canRead = has("party") && (has("total") || has("taxable") || (has("qty") && has("rate")));
  if (!canRead) return { ...empty, recognized: false, csv };

  const entries: DocEntry[] = [];
  const skipped: { row: number; reason: string }[] = [];
  const byInvoice = new Map<string, DocEntry>();
  const rows = grid.slice(headerAt + 1, headerAt + 1 + MAX_SHEET_ROWS);
  rows.forEach((cells, index) => {
    const at = (column: Column) => {
      const i = columns.indexOf(column);
      return i >= 0 ? cells[i] : "";
    };
    if (cells.every((cell) => String(cell ?? "").trim() === "")) return;
    const label = String(cells[0] ?? "") + " " + String(at("party") ?? "");
    if (/^\s*(grand\s*)?total\b/i.test(label) && !String(at("party") ?? "").trim()) return;
    const qty = numberOf(at("qty"));
    const rate = numberOf(at("rate"));
    const rowRate = numberOf(at("gstRate"));
    let taxable = numberOf(at("taxable"));
    const total = numberOf(at("total"));
    const gst = numberOf(at("gst"));
    if (taxable === null && total === null && qty !== null && rate !== null) taxable = round(qty * rate);
    const itemName = cleanText(at("item"), 80);
    const entry = completeEntry({
      kind: has("type") ? kindFromText(at("type")) || hintKind : hintKind,
      date: dateOf(at("date")),
      party: cleanText(at("party"), 80),
      gstin: cleanText(at("gstin"), 15).toUpperCase().replace(/[^0-9A-Z]/g, ""),
      invoiceNo: cleanText(at("invoiceNo"), 24).toUpperCase(),
      items: itemName || qty !== null ? [{ name: itemName || "Item", qty, unit: "", rate, gstRate: rowRate, amount: taxable }] : [],
      taxable,
      gst,
      total,
      gstRate: rowRate,
      mode: ((): DocEntry["mode"] => {
        const mode = String(at("mode") ?? "").toLowerCase();
        return /cash/.test(mode) ? "cash" : /bank|upi|neft|rtgs|imps|cheque|online|gpay|phonepe|paytm/.test(mode) ? "bank" : /credit|udhaar|udhar/.test(mode) ? "credit" : "";
      })(),
    });
    const problem = entryProblem(entry);
    if (problem) {
      skipped.push({ row: headerAt + 2 + index, reason: problem });
      return;
    }
    const key = entry.invoiceNo ? [entry.kind, entry.invoiceNo, entry.party.toLowerCase()].join("|") : "";
    const same = key ? byInvoice.get(key) : undefined;
    if (same && entry.items.length) {
      // Several item rows of one invoice become one entry.
      same.items.push(...entry.items);
      same.taxable = round((same.taxable ?? 0) + (entry.taxable ?? 0));
      same.gst = round((same.gst ?? 0) + (entry.gst ?? 0));
      same.total = round((same.total ?? 0) + (entry.total ?? 0));
      return;
    }
    entries.push(entry);
    if (key) byInvoice.set(key, entry);
  });
  for (const entry of entries) if (entry.items.length > 1 && entry.gstRate === null) completeEntry(entry);
  return { entries, skipped, needsKind, recognized: true, csv };
}

// ---------- into the existing entry flow ----------

const normCompany = (v: string) => v.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

function matchesOwnBusiness(party: DocPartyInfo | null | undefined, ownName: string, ownGstin: string): boolean {
  if (!party) return false;
  const og = ownGstin.toUpperCase().replace(/[^0-9A-Z]/g, "");
  const pg = (party.gstin || "").toUpperCase().replace(/[^0-9A-Z]/g, "");
  if (og.length === 15 && pg.length === 15 && og === pg) return true;
  const on = normCompany(ownName);
  const pn = normCompany(party.name);
  if (on.length >= 3 && pn.length >= 3 && (on === pn || on.includes(pn) || pn.includes(on))) return true;
  return false;
}

export function classifyBillParties(entry: DocEntry, ownName: string, ownGstin: string): DocEntry {
  const soldBy = entry.soldBy ?? null;
  const billTo = entry.billTo ?? null;
  if (!soldBy && !billTo) return entry;
  const isSeller = matchesOwnBusiness(soldBy, ownName, ownGstin);
  const isBuyer = matchesOwnBusiness(billTo, ownName, ownGstin);
  if (isSeller && !isBuyer && billTo?.name) {
    return { ...entry, kind: "sale", party: billTo.name, gstin: billTo.gstin || entry.gstin };
  }
  if (isBuyer && !isSeller && soldBy?.name) {
    return { ...entry, kind: entry.kind === "expense" ? "expense" : "purchase", party: soldBy.name, gstin: soldBy.gstin || entry.gstin };
  }
  if (!entry.party) {
    const fallback = entry.kind === "sale" ? (billTo?.name || soldBy?.name || "") : (soldBy?.name || billTo?.name || "");
    const fallbackGstin = entry.kind === "sale" ? (billTo?.gstin || "") : (soldBy?.gstin || "");
    return { ...entry, party: fallback, gstin: entry.gstin || fallbackGstin };
  }
  return entry;
}

export function entryToDraft(entry: DocEntry, raw: string, now: Date): EntryDraft {
  const draft = emptyEntryDraft(raw);
  const kind = entry.kind === "expense" ? "purchase" : entry.kind;
  draft.kind = kind;
  draft.party = entry.party;
  draft.date = entry.date || indiaDate(now);
  draft.invoiceNo = entry.invoiceNo;
  draft.gstin = entry.gstin;
  draft.mode = entry.mode === "cash" ? "Cash" : entry.mode === "bank" ? "Bank" : entry.mode === "credit" ? "Credit" : "";
  if (entry.items.length && (kind === "sale" || kind === "purchase")) {
    draft.items = entry.items;
    const printed = entry.items.find((item) => item.hsn)?.hsn || "";
    if (printed) {
      draft.hsn = printed;
      draft.hsnConfirmed = true;
    }
  }
  if (kind === "payment" || kind === "receipt") {
    draft.amount = entry.total;
    draft.gstRate = 0;
    draft.gstIncluded = false;
    return draft;
  }
  if (entry.total !== null) {
    draft.amount = entry.total;
    draft.gstIncluded = true;
    draft.gstRate = entry.gstRate ?? (entry.gst === 0 ? 0 : null);
  } else {
    draft.amount = entry.taxable;
    draft.gstIncluded = false;
    draft.gstRate = entry.gstRate;
  }
  if (entry.soldBy) draft.soldBy = entry.soldBy;
  if (entry.billTo) draft.billTo = entry.billTo;
  return draft;
}

// ---------- preview texts ----------

const KIND_NAME: Record<DocKind, string> = { sale: "Sale", purchase: "Purchase", expense: "Expense (kharcha)", payment: "Payment diya", receipt: "Payment mila (receipt)" };
const inr = (value: number | null) => "₹" + (value ?? 0).toLocaleString("en-IN", { maximumFractionDigits: 2 });
const dmy = (iso: string) => (iso ? iso.split("-").reverse().join("-") : "date nahi mili");

export function itemsText(entry: DocEntry): string {
  if (!entry.items.length) return "";
  const lines = entry.items.slice(0, 8).map((item) => {
    const qty = item.qty !== null ? item.qty + (item.unit ? " " + item.unit : "") + " x " : "";
    const rate = item.rate !== null ? inr(item.rate) : "";
    const amount = item.amount !== null ? " = " + inr(item.amount) : "";
    return "• " + item.name + (qty || rate ? " (" + qty + rate + ")" : "") + amount;
  });
  if (entry.items.length > 8) lines.push("• ... aur " + (entry.items.length - 8) + " items");
  return "Items:\n" + lines.join("\n");
}

export function singleFacts(entry: DocEntry, source: string): string {
  const parts = [source + " padh li." + (entry.invoiceNo ? " Invoice " + entry.invoiceNo + "." : "")];
  if (entry.soldBy?.name) parts.push("Sold By: " + entry.soldBy.name + (entry.soldBy.gstin ? " (" + entry.soldBy.gstin + ")" : ""));
  if (entry.billTo?.name) parts.push("Bill To: " + entry.billTo.name + (entry.billTo.gstin ? " (" + entry.billTo.gstin + ")" : ""));
  const items = itemsText(entry);
  if (items) parts.push(items);
  return parts.join("\n");
}

export function batchPreview(entries: DocEntry[], skipped: { row: number; reason: string }[], source: string): string {
  const lines = [source + " padh li: " + entries.length + " entries mili" + (skipped.length ? ", " + skipped.length + " row skip." : ".")];
  const sums = new Map<string, { count: number; total: number }>();
  for (const entry of entries) {
    const key = entry.kind || "?";
    const sum = sums.get(key) ?? { count: 0, total: 0 };
    sum.count += 1;
    sum.total += entry.total ?? 0;
    sums.set(key, sum);
  }
  lines.push("");
  for (const [key, sum] of sums) lines.push("• " + (KIND_NAME[key as DocKind] ?? key) + ": " + sum.count + (sum.count === 1 ? " entry, " : " entries, ") + inr(round(sum.total)));
  lines.push("");
  entries.slice(0, 10).forEach((entry, index) => {
    lines.push(index + 1 + ". " + dmy(entry.date) + " " + (entry.kind === "expense" ? "Expense" : (KIND_NAME[entry.kind as DocKind] ?? "").split(" ")[0]) + " · " + entry.party + " · " + inr(entry.total) + (entry.invoiceNo ? " (" + entry.invoiceNo + ")" : ""));
  });
  if (entries.length > 10) lines.push("... aur " + (entries.length - 10) + " entries");
  if (skipped.length) {
    lines.push("", "Skip hui rows:");
    for (const item of skipped.slice(0, 3)) lines.push("• Row " + item.row + ": " + item.reason);
    if (skipped.length > 3) lines.push("• ... aur " + (skipped.length - 3));
  }
  lines.push("", "Sab " + entries.length + " entries save karne ke liye haan likhiye. Kuch save nahi karna to cancel likhiye.");
  return lines.join("\n");
}
