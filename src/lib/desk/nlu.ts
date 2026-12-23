import { z } from "zod";

import { flowImpactLines, PURPOSE_QUESTION } from "@/lib/accounting/transaction-flow";
import { applyHsnTurn, billNeedsHsn, hsnSettled, hsnTurnReply, nextHsnQuestion, readHsnCode, readHsnTurn, type HsnPhase } from "@/lib/accounting/hsn-flow";
import { normalizeHsn } from "@/lib/accounting/hsn";

import { parseIndianDate } from "@/lib/excel/extract";
import { normalizePhone } from "@/lib/phone";

import { extractBankName, matchExpenseHead, parseHinglishAmount, parseRelativeHinglishDate } from "@/lib/accounting/hinglish";
import { isIntraState } from "@/lib/accounting/states";
import { movesStockKind, needsPartyKind, ruleFor } from "./voucher-rules";
import { parsePartyCommand } from "./customer-commands";
import { parseItemLines, parseUnitRate, partyIsItem, settleItems, type DraftItem } from "./items";
import { alignedBlock, clip } from "./table";
import type { SelfServiceKind } from "./self-service";

/** What a customer's WhatsApp message means, from the AI extractor or the rule parser. */
export const INTENTS = [
  "sale",
  "purchase",
  "payment",
  "receipt",
  "add_client",
  "report",
  "help",
  "greeting",
  "cancel",
  "confirm",
  "deny",
  "clarify_reply",
  "income",
  "expense",
  "contra",
  "credit_note",
  "debit_note",
  "journal",
  "cancel_last_entry",
  "send_reminder",
  "daily_summary",
  "advice",
  "unknown",
] as const;

export type Intent = (typeof INTENTS)[number];

const nullableString = z.string().trim().max(120).nullish();

export const extractionSchema = z.object({
  intent: z.enum(INTENTS),
  /** False when the type is a guess, e.g. "X se 1 lac aaya" could be a sale or a payment received. */
  kind_certain: z.boolean().nullish(),
  party: nullableString,
  amount: z.number().positive().max(1e12).nullish(),
  gst_rate: z.number().min(0).max(40).nullish(),
  amount_includes_gst: z.boolean().nullish(),
  invoice_no: nullableString,
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullish(),
  payment_mode: z.enum(["cash", "bank", "credit"]).nullish(),
  gstin: nullableString,
  phone: nullableString,
  email: nullableString,
  report_kind: z.enum(["sales", "purchases", "outstanding", "bank", "gst", "daybook", "cash_balance", "bank_balance", "party_ledger", "receivables", "payables", "stock", "profit_loss", "balance_sheet", "gst_summary"]).nullish(),
  /** Income / expense category, e.g. Fuel, Rent, Salary. */
  category: nullableString,
  /** Sale / purchase bill only: money taken from (sale) or paid to (purchase) the party at bill time, e.g. an advance or part payment. */
  received_amount: z.number().min(0).max(1e12).nullish(),
  /** Sale / purchase bill only: the whole bill was paid at bill time. */
  received_full: z.boolean().nullish(),
  from_account: nullableString,
  to_account: nullableString,
  bank_name: nullableString,
  expense_head: nullableString,
  reference: nullableString,
  narration: z.string().trim().max(240).nullish(),
  state: nullableString,
  advice_reply: z.string().trim().max(600).nullish(),
  /** Stock items named in the message, e.g. "5000kg cement". */
  items: z.array(z.object({ name: z.string().trim().min(1).max(120), qty: z.number().nullish(), unit: z.string().trim().max(20).nullish(), rate: z.number().nullish(), amount: z.number().nullish() })).nullish(),
  journal_lines: z.array(z.object({ ledger: z.string().trim().min(1), side: z.enum(["DR", "CR"]), amount: z.number().positive() })).nullish(),
});

export type Extraction = z.infer<typeof extractionSchema>;

/** "in" = money came from the party (sale or receipt), "out" = money went to the party (purchase or payment). */
export type EntryKind = "sale" | "purchase" | "payment" | "receipt" | "contra" | "credit_note" | "debit_note" | "journal" | "in" | "out" | "";
export type AskField = "kind" | "party" | "amount" | "gstRate" | "gstIncluded" | "partyChoice" | "received" | "partyMode" | "mode" | "purchasePurpose" | "hsn" | "hsnUnknown" | "hsnCategory" | "hsnConfirm" | "purchaseSummary" | "purchaseStock" | "purchasePayment" | "purchaseGstin" | "purchaseEdit" | "purchaseQty" | "purchaseMode" | "purchaseGstinEnter" | "";

export type EntryDraft = {
  v: 2;
  kind: EntryKind;
  party: string;
  amount: number | null;
  gstRate: number | null;
  gstIncluded: boolean | null;
  invoiceNo: string;
  date: string;
  mode: "Cash" | "Bank" | "Credit" | "";
  gstin: string;
  phone: string;
  asking: AskField;
  raw: string;
  /** The customer's existing party this entry goes to, or "" for a new one. */
  partyId: string;
  partyStatus: "" | "existing" | "new";
  /** Name|GSTIN|phone the party lookup was done for; a change means look again. */
  partyFor: string;
  partyChoices: { id: string; name: string }[];
  /** Sale / purchase only: advance or part payment taken at bill time (received for a sale, paid for a purchase). */
  received: number | null;
  /** Sale / purchase only: the whole bill was paid at bill time. */
  receivedFull: boolean;
  /** Item lines read from a bill photo / PDF, used to move stock when the invoice is saved. */
  items?: DraftItem[];
  /** Sale / purchase without a party: the bot asked for the party or the payment mode. */
  partyAsked?: boolean;
  /** The customer said the party is unregistered. */
  unregistered?: boolean;
  fromAccount?: string;
  toAccount?: string;
  bankName?: string;
  reference?: string;
  narration?: string;
  partyState?: string;
  journalLines?: { ledger: string; side: "DR" | "CR"; amount: number }[];
  /** Purchase only: goods bought to resell (stock) or for business use (fixed asset). "" = not decided yet, the bot asks. */
  purchasePurpose?: "resale" | "fixed_asset" | "";
  soldBy?: { name: string; gstin?: string; address?: string } | null;
  billTo?: { name: string; gstin?: string; address?: string } | null;
  /** Confirmed HSN for this sale / purchase. Suggested codes stay in hsnSuggested until approved. */
  hsn?: string;
  hsnConfirmed?: boolean;
  hsnSkipped?: boolean;
  hsnSuggested?: string;
  hsnPhase?: HsnPhase;
  purchaseConfirm?: { summary: boolean; stock: "" | "yes" | "no"; payment: "" | "yes" | "skip"; gstin: "" | "entered" | "skip" | "none"; stage: "" | "summary" | "stock" | "payment" | "gstin" | "edit" | "qty" | "mode" | "gstinEnter" | "ready" };
  skipStockUpdate?: boolean;
  skipPaymentEntry?: boolean;
};

export type NluContext = {
  draft: EntryDraft | null;
  history: { from: "customer" | "bot"; text: string }[];
  now: Date;
  userRole?: "owner" | "staff" | "accountant";
  businessState?: string;
  knownParties?: string[];
  knownItems?: string[];
  knownItemDetails?: { name: string; unit?: string; packUnit?: string | null; packSize?: number | null; aliases?: string[] }[];
  knownUnits?: string[];
  ragSnippets?: string[];
};

export function emptyEntryDraft(raw = ""): EntryDraft {
  return { v: 2, kind: "", party: "", amount: null, gstRate: null, gstIncluded: null, invoiceNo: "", date: "", mode: "", gstin: "", phone: "", asking: "", raw, partyId: "", partyStatus: "", partyFor: "", partyChoices: [], received: null, receivedFull: false, hsn: "", hsnConfirmed: false, hsnSkipped: false, hsnSuggested: "", hsnPhase: "" };
}

export function readEntryDraft(value: unknown): EntryDraft | null {
  if (!value || typeof value !== "object" || (value as { v?: unknown }).v !== 2) {
    return null;
  }
  return { ...emptyEntryDraft(), ...(value as Partial<EntryDraft>), v: 2 };
}

// ---------- dates and numbers ----------

export function indiaDate(now: Date, offsetDays = 0): string {
  return new Date(now.getTime() + 330 * 60 * 1000 + offsetDays * 86400000).toISOString().slice(0, 10);
}

const FUTURE = /\b(aayega|aaega|ayega|milega|dena|denge|dunga|karna|karenge|hoga|jayega|tomorrow)\b/i;

export function resolveDate(text: string, now: Date): string {
  const explicit = text.match(/\b(\d{1,2}[\/\-.]\d{1,2}[\/\-.]\d{2,4})\b/);
  if (explicit?.[1]) {
    const parsed = parseIndianDate(explicit[1]);
    if (parsed) {
      return parsed;
    }
  }
  const lower = text.toLowerCase();
  if (/\b(aaj|today|abhi)\b/.test(lower)) {
    return indiaDate(now);
  }
  if (/\b(parso|parson|parsoon)\b/.test(lower)) {
    return indiaDate(now, FUTURE.test(lower) ? 2 : -2);
  }
  if (/\btomorrow\b/.test(lower)) {
    return indiaDate(now, 1);
  }
  if (/\b(kal|kl|yesterday)\b/.test(lower)) {
    return indiaDate(now, FUTURE.test(lower) ? 1 : -1);
  }
  const rel = parseRelativeHinglishDate(text, now);
  if (rel) return rel;
  return "";
}

const NUMBER_WORDS: Record<string, number> = {
  ek: 1, one: 1, do: 2, two: 2, teen: 3, three: 3, char: 4, chaar: 4, four: 4, paanch: 5, panch: 5, five: 5,
  chhe: 6, che: 6, six: 6, saat: 7, seven: 7, aath: 8, eight: 8, nau: 9, nine: 9, das: 10, ten: 10,
  dedh: 1.5, derh: 1.5, dhai: 2.5, adhai: 2.5, sava: 1.25,
};

const UNIT: Array<[RegExp, number]> = [
  [/^(cr|crore|crores|karod|karor)$/, 10000000],
  [/^(l|lac|lacs|lakh|lakhs|lk|lkh)$/, 100000],
  [/^(k|thousand|hazar|hazaar|hajar|hajaar)$/, 1000],
];

function unitValue(word: string | undefined): number {
  if (!word) {
    return 1;
  }
  for (const [pattern, value] of UNIT) {
    if (pattern.test(word.toLowerCase())) {
      return value;
    }
  }
  return 1;
}

/** Money in a message: "1 lac", "1.5 lakh", "50k", "dedh lakh", "rs 11,800", "₹5000". Ignores %, dates, phones and GSTINs. */
export function parseAmount(text: string): number | null {
  let value = " " + text.toLowerCase() + " ";
  value = value
    .replace(/\b\d{2}[a-z]{5}\d{4}[a-z][1-9a-z]z[0-9a-z]\b/g, " ")
    .replace(/\b\d{1,2}[\/\-.]\d{1,2}[\/\-.]\d{2,4}\b/g, " ")
    .replace(/\+?\b\d[\d\s-]{8,}\d\b/g, (match) => (match.replace(/\D/g, "").length >= 10 ? " " : match))
    .replace(/\b\d+(?:\.\d+)?\s*(?:%|percent|per cent|pct|pc)/g, " ")
    .replace(/\bgst\s*@?\s*\d{1,2}(?:\.\d+)?\b/g, " ")
    .replace(/\b(?:inv|invoice|bill)\s*(?:no\.?|number|#)?\s*[:\-]?\s*[a-z]*\d[\w\-\/]*/g, " ");
  const candidates: { amount: number; strong: boolean }[] = [];
  const numeric = /(rs\.?|inr|₹)?\s*(\d[\d,]*(?:\.\d+)?)\s*(cr|crore|crores|karod|karor|lac|lacs|lakh|lakhs|lk|lkh|l|k|thousand|hazar|hazaar|hajar|hajaar)?\b/g;
  for (const match of value.matchAll(numeric)) {
    const digits = (match[2] ?? "").replace(/,/g, "");
    const base = Number(digits);
    if (!Number.isFinite(base) || base <= 0) {
      continue;
    }
    const unit = unitValue(match[3]);
    const amount = Math.round(base * unit * 100) / 100;
    candidates.push({ amount, strong: Boolean(match[1]) || unit > 1 || digits.length >= 3 });
  }
  const worded = value.match(/\b(ek|one|do|two|teen|three|char|chaar|four|paanch|panch|five|chhe|che|six|saat|seven|aath|eight|nau|nine|das|ten|dedh|derh|dhai|adhai|sava)\s+(lac|lacs|lakh|lakhs|hazar|hazaar|hajar|thousand|crore|karod)\b/);
  if (worded?.[1]) {
    candidates.push({ amount: (NUMBER_WORDS[worded[1]] ?? 1) * unitValue(worded[2]), strong: true });
  }
  const strong = candidates.find((item) => item.strong);
  return strong?.amount ?? candidates[0]?.amount ?? null;
}

export function parseGstRate(text: string): number | null {
  const lower = text.toLowerCase();
  if (/\b(no gst|without gst|gst nahi|gst nhi|bina gst|gst free|nil gst|exempt)\b/.test(lower) || /\bgst\s*(?:@\s*)?0\b/.test(lower)) {
    return 0;
  }
  const match =
    lower.match(/\b(\d{1,2}(?:\.\d+)?)\s*(?:%|percent|per cent|pct|pc)/) ??
    lower.match(/\bgst\s*(?:@|rate|of)?\s*(\d{1,2}(?:\.\d+)?)\b/) ??
    lower.match(/\b(\d{1,2}(?:\.\d+)?)\s*gst\b/);
  if (!match?.[1]) {
    return null;
  }
  const rate = Number(match[1]);
  return rate >= 0 && rate <= 40 ? rate : null;
}

export function parseGstIncluded(text: string): boolean | null {
  const lower = text.toLowerCase();
  if (/(\bplus\b|\+\s*\d|\+\s*gst|\bextra\b|\balag\b|\bupar\b|\bexcl|\bexcluding\b|\bbefore gst\b|\bgst se pehle\b|\bgst ke bina\b|\bwithout gst\b|^\s*pehle|\bpehle (?:ka|wala|wali)\b|\btaxable\b|\bbasic\b)/.test(lower)) {
    return false;
  }
  if (/(\bincl|\binclusive\b|\bincluding\b|\bmilake\b|\bmila ke\b|\bmilakar\b|\bsahit\b|\bgst ke saath\b|\bwith gst\b|\bafter gst\b|\bgst ke baad\b|^\s*baad\b|\btotal\b)/.test(lower)) {
    return true;
  }
  return null;
}

function parseMode(text: string): EntryDraft["mode"] {
  const lower = text.toLowerCase();
  if (/\b(cash|nakad|nagad)\b/.test(lower)) return "Cash";
  if (/\b(bank|upi|neft|imps|rtgs|cheque|check|gpay|phonepe|paytm|online|transfer)\b/.test(lower)) return "Bank";
  if (/\b(credit|udhar|udhaar|baki|baaki)\b/.test(lower)) return "Credit";
  return "";
}

function parseInvoice(text: string): string {
  const match = text.match(/\b(?:inv|invoice|bill)\s*(?:no\.?|number|#)?\s*[:\-]?\s*([A-Za-z]*\d[\w\-\/]{0,20})/i);
  return match?.[1]?.toUpperCase() ?? "";
}

const FILLER = new Set([
  "ok", "okay", "haan", "han", "ha", "bhai", "bhaiya", "sir", "ji", "mujhe", "muje", "maine", "mene", "humne", "hume", "hamne", "mere", "mera", "meri",
  "ye", "yeh", "wo", "woh", "aaj", "kal", "parso", "ek", "aur", "and", "ki", "ka", "ke", "abhi", "toh", "to", "the", "a", "pass", "paas", "party",
  "customer", "supplier", "from", "please", "pls", "plz", "hai", "tha", "mr", "shri",
]);

/** Words that are filler at the start of a name ("party Ramesh") but part of the name at the end ("Test Party"). */
const LEADING_ONLY = new Set(["party", "customer", "supplier"]);

function cleanParty(words: string[]): string {
  const kept = [...words];
  while (kept.length && FILLER.has(kept[0]!.toLowerCase())) kept.shift();
  while (kept.length > 1 && FILLER.has(kept[kept.length - 1]!.toLowerCase()) && !LEADING_ONLY.has(kept[kept.length - 1]!.toLowerCase())) kept.pop();
  while (kept.length === 1 && FILLER.has(kept[0]!.toLowerCase())) kept.pop();
  const name = kept.slice(-5).join(" ").trim();
  if (!name || /^\d/.test(name) || name.length < 2) {
    return "";
  }
  return name.slice(0, 80);
}

export function parseParty(text: string): string {
  const named = text.match(/\b(?:from|to|party|customer|supplier)\s+([A-Za-z][\w .&'-]*?)(?=\s+(?:rs|inr|on|inv|invoice|gst|cash|bank|upi|credit|ko|se|ka|ki|ke|aur|and|plus|sale|purchase|payment|receipt|bill|dated)\b|\s*\d|[.,;!?]|\s*$)/i);
  const NOT_A_NAME = new Set(["se", "ko", "ne", "ka", "ki", "ke", "hai", "tha"]);
  if (named?.[1] && !NOT_A_NAME.has(named[1].trim().toLowerCase())) {
    const name = cleanParty(named[1].trim().split(/\s+/));
    if (name) return name;
  }
  const marker = text.match(/((?:[A-Za-z][\w.&'-]*\s+){0,6}?[A-Za-z][\w.&'-]*)\s+(?:se|ko|ne)\b/i);
  if (marker?.[1]) {
    return cleanParty(marker[1].trim().split(/\s+/));
  }
  return "";
}

function parseKind(text: string): EntryKind {
  const lower = text.toLowerCase();
  if (/\bpayment\s+(mila|mili|aaya|aayi|aya|received|receive|jama)\b|\b(receipt|received|jama hua|paisa mila|paise mile)\b/.test(lower)) return "receipt";
  if (/\bpayment\s+(diya|di|kiya|kar diya|bheja|done|paid)\b|^\s*(payment|paid|pay)\b|\bpaid\b|\bbhugtan\b/.test(lower)) return "payment";
  if (/\bpayment\b/.test(lower) && /\b(aaya|aayi|aya|mila|mili|received|jama)\b/.test(lower)) return "receipt";
  if (/\bpayment\b/.test(lower) && /\b(diya|diye|di|kiya|bheja|paid|kar diya)\b/.test(lower)) return "payment";
  if (/\b(purchase|purchased|kharid|kharida|kharidi|khareed|khareeda|bought|maal liya|maal mangaya|maal aaya|maal aya)\b/.test(lower)) return "purchase";
  if (/\b(sale|sales|sold|sell|becha|bechi|bech|bikri|bika)\b/.test(lower)) return "sale";
  if (/\b(?:bill|invoice)\s+(?:bana|bna|banaya|bnaya|banayi|bnayi|banaa|kata|kaata|kaati|kati)\b/.test(lower)) return "sale";
  if (/\bne\b/.test(lower) && /\b(diya|diye|di|bheja|bheje|de diya|transfer kiya)\b/.test(lower)) return "receipt";
  if (/\bse\b/.test(lower) && /\b(aaya|aaye|aayi|aya|mila|mile|mili|received|aa gaya|aagaya)\b/.test(lower)) return "in";
  if (/\bko\b/.test(lower) && /\b(diya|diye|di|bheja|bheje|de diya|transfer kiya)\b/.test(lower)) return "out";
  return "";
}

/** An answer to "sale bill hai ya payment?" style questions. */
function parseKindAnswer(text: string): EntryKind {
  const lower = text.toLowerCase().trim();
  if (/\b(bill|invoice|sale|bikri|becha)\b/.test(lower)) return "sale";
  if (/\b(purchase|kharid|khareed)\b/.test(lower)) return "purchase";
  if (/\b(receipt|mila|aaya|received)\b/.test(lower)) return "receipt";
  if (/\b(payment|paisa|paise)\b/.test(lower)) return "payment";
  return "";
}

const REPORT_WORDS = /\b(report|summary|statement|hisab|hisaab|ledger dikhao|kitna hua|kitni hui|total batao|total bhejo|summary bhejo)\b/i;

export function looksLikeReportRequest(text: string): boolean {
  return REPORT_WORDS.test(text);
}

function reportKind(text: string): SelfServiceKind {
  const lower = text.toLowerCase();
  if (/outstanding|baqi|baki|udhar|receivable/.test(lower)) return "outstanding";
  if (/bank|passbook/.test(lower)) return "bank";
  if (/purchase|kharid/.test(lower)) return "purchases";
  if (/\bgst\b|gstr|tax/.test(lower)) return "gst";
  return "sales";
}

/** "X se 1 lac aaya + 18% GST": money with GST on it is a bill, so in = sale and out = purchase. */
function withGstKind(kind: EntryKind, gstRate: number | null | undefined): EntryKind {
  if ((gstRate ?? 0) > 0) {
    if (kind === "in") return "sale";
    if (kind === "out") return "purchase";
  }
  return kind;
}

function kindIntent(kind: EntryKind): { intent: Intent; kind_certain: boolean } {
  switch (kind) {
    case "sale":
    case "purchase":
    case "payment":
    case "receipt":
      return { intent: kind, kind_certain: true };
    case "in":
      return { intent: "receipt", kind_certain: false };
    case "out":
      return { intent: "payment", kind_certain: false };
    default:
      return { intent: "unknown", kind_certain: false };
  }
}

const PAID_WORDS = "(?:advance|adv|received|receive|recd|rcvd|mila|mile|mili|mil gaya|mil gaye|aaya|aaye|aayi|aya|jama|de diya|de diye|de di|diya|diye|dia|paid|pay kiya|pay kar diya|cash me|cash mein|nakad)";
const AMOUNT_TOKEN = "(?:rs\\.?|inr|₹)?\\s*\\d[\\d,]*(?:\\.\\d+)?\\s*(?:cr|crore|lac|lacs|lakh|lakhs|lk|l|k|thousand|hazar|hazaar|hajar)?\\b(?:\\s*(?:rs|rupaye|rupees|rupee|rupya|rupay))?";

export type ReceivedPart = { amount: number | null; full: boolean; start: number; end: number };

/**
 * The advance / part payment in a bill message: "2 lakh ka bill, party ne 1 lakh de diya", "1 lac advance mila",
 * "received 50000", "poora payment mil gaya". The span lets the caller read the bill amount from the rest.
 */
export function parseReceived(text: string): ReceivedPart | null {
  const lower = text.toLowerCase();
  const full = lower.match(/\b(?:poora|pura|poori|puri|full|pure|poore|sara|saara|sab|total)\s+(?:payment|paisa|paise|amount|rakam|bill)\s+(?:mila|mil gaya|mil gaye|aa gaya|aagaya|received|de diya|diya|paid|jama|ho gaya|clear)\b|\b(?:fully|full)\s+paid\b|\bpayment\s+(?:full|poora|pura)\b/);
  if (full) {
    return { amount: null, full: true, start: full.index ?? 0, end: (full.index ?? 0) + full[0].length };
  }
  const after = new RegExp("(" + AMOUNT_TOKEN + ")\\s*(?:ka|ki|ke)?\\s*(?:payment|paisa|paise|amount|cash|nakad|upi|bank se|online)?\\s*" + PAID_WORDS + "\\b", "gi");
  const before = new RegExp("\\b(?:advance|adv|received|recd|rcvd|jama|paid)\\s*(?:amount|payment|of|:|-|=)?\\s*(" + AMOUNT_TOKEN + ")", "gi");
  const hits: ReceivedPart[] = [];
  for (const match of lower.matchAll(after)) {
    const amount = parseAmount(match[1] ?? "");
    if (amount) hits.push({ amount, full: false, start: match.index ?? 0, end: (match.index ?? 0) + match[0].length });
  }
  for (const match of lower.matchAll(before)) {
    const amount = parseAmount(match[1] ?? "");
    if (amount) hits.push({ amount, full: false, start: match.index ?? 0, end: (match.index ?? 0) + match[0].length });
  }
  if (!hits.length) return null;
  // The last paid phrase is the part payment; "2 lakh ka maal becha" never ends in a paid word.
  return hits.sort((a, b) => b.start - a.start)[0]!;
}

function withoutSpan(text: string, part: ReceivedPart): string {
  return text.slice(0, part.start) + " " + text.slice(part.end);
}

/** What was taken at bill time for a sale / purchase draft: the whole bill, the part payment, or nothing. */
export function receivedNow(draft: Pick<EntryDraft, "kind" | "amount" | "gstRate" | "gstIncluded" | "received" | "receivedFull">): number {
  if (draft.kind !== "sale" && draft.kind !== "purchase") return 0;
  const total = totals(draft).total;
  if (draft.receivedFull) return total;
  return Math.max(0, Math.min(draft.received ?? 0, total));
}

/** Rule-based understanding, used when the AI extractor is off or fails. */
export function ruleExtract(text: string, context: NluContext): Extraction {
  const value = text.trim();
  const lower = value.toLowerCase();
  const draft = context.draft;
  if (/^(help|madad|menu|commands?|\?|kaise)\b/.test(lower) || lower === "h") return { intent: "help" };
  if (/\b(last|pichli|pichhli|aakhri|akhri)\s+(entry|voucher|bill|invoice)\s+(cancel|undo|hatao|delete)\b|\b(cancel|undo)\s+(last|pichli|pichhli|aakhri)\s+(entry|voucher|bill)\b/i.test(lower)) {
    return { intent: "cancel_last_entry" };
  }
  if (/^(cancel|ruko|ruk|band karo|stop|chhodo|chodo|rehne do)[\s.!]*$/.test(lower)) return { intent: "cancel" };
  if (!draft && /\b(aaj ka summary|daily summary|shaam ka summary|evening summary)\b/i.test(lower)) {
    return { intent: "daily_summary" };
  }
  if (!draft && /\b(payment\s+reminder|reminder\s+bhejo|send\s+reminder|yaad\s+dilao)\b/i.test(lower)) {
    return { intent: "send_reminder", party: parseParty(value) || null };
  }
  if (/^(haan|han|ha|haa|yes|y|ok|okay|theek|thik|theek hai|thik hai|sahi|sahi hai|done|save|save karo|confirm|kar do|haan ji|ji)[\s.!]*$/.test(lower)) return { intent: draft ? "confirm" : "greeting" };
  if (/^(nahi|nahin|nhi|no|n|galat|wrong)[\s.!]*$/.test(lower)) return { intent: "deny" };
  if (/^(hi+|hello|hey|hlo|helo|namaste|namaskar|ram ram|jai shree ram|good (morning|afternoon|evening)|gm)\b[\s!.]*$/i.test(lower)) return { intent: "greeting" };
  const partyCommand = parsePartyCommand(value);
  if (partyCommand) {
    return { intent: "add_client", party: partyCommand.name || null, gstin: partyCommand.gstin || null, phone: partyCommand.phone || null, email: partyCommand.email || null };
  }
  let amount = parseAmount(value) ?? parseHinglishAmount(value);
  if (!draft && !amount) {
    if (/\b(day\s*book|daybook|aaj\s+kya\s+hua)\b/i.test(lower)) return { intent: "report", report_kind: "daybook" };
    if (/\b(cash\s+kitna|cash\s+balance|cash\s+in\s+hand|nakad\s+kitna|nagad\s+kitna)\b/i.test(lower)) return { intent: "report", report_kind: "cash_balance" };
    if (/\b(bank\s+balance|bank\s+me\s+kitna|bank\s+mein\s+kitna)\b/i.test(lower)) return { intent: "report", report_kind: "bank_balance" };
    if (/\b(kisse\s+kitna\s+lena|receivables?|bills?\s+receivable|sundry\s+debtors?|lena\s+baki)\b/i.test(lower)) return { intent: "report", report_kind: "receivables" };
    if (/\b(kisko\s+kitna\s+dena|payables?|bills?\s+payable|sundry\s+creditors?|dena\s+baki)\b/i.test(lower)) return { intent: "report", report_kind: "payables" };
    if (/\b(profit\s+kitna|profit\s*(?:and|&)\s*loss|p\s*&\s*l|munafa|nuksan)\b/i.test(lower)) return { intent: "report", report_kind: "profit_loss" };
    if (/\b(balance\s*sheet)\b/i.test(lower)) return { intent: "report", report_kind: "balance_sheet" };
    if (/\b(gst\s+kitna\s+bharna|gst\s+summary|gstr|net\s+gst|gst\s+payable)\b/i.test(lower)) return { intent: "report", report_kind: "gst_summary" };
  }
  if (looksLikeReportRequest(value) && !amount) {
    return { intent: "report", report_kind: reportKind(value) };
  }
  // Contra: cash <-> bank or bank <-> bank
  if (!draft && amount && (/\bcontra\b/i.test(lower) || (/\bbank\b/i.test(lower) && /\b(nikale|nikala|withdraw|jama|daala|dala|deposit)\b/i.test(lower)) || (/\b(hdfc|sbi|icici|axis|kotak|bob|pnb)\b/i.test(lower) && /\bse\b/i.test(lower) && /\b(me|mein|to)\b/i.test(lower) && /\b(bheje|transfer|dala|daala)\b/i.test(lower)))) {
    const bank = extractBankName(value) || "Bank Account";
    let fromAcc = "Cash";
    let toAcc = bank;
    if (/\b(nikale|nikala|withdraw|bank\s+se)\b/i.test(lower) && !/\b(hdfc|sbi|icici|axis|kotak|bob|pnb)\s+(?:bank\s+)?me\b/i.test(lower)) {
      fromAcc = bank;
      toAcc = "Cash";
    } else {
      const twoBanks = value.match(/\b(hdfc|sbi|icici|axis|kotak|bob|pnb)(?:\s+bank)?\s+se\s+(hdfc|sbi|icici|axis|kotak|bob|pnb)/i);
      if (twoBanks) {
        fromAcc = twoBanks[1].toUpperCase() + " Bank";
        toAcc = twoBanks[2].toUpperCase() + " Bank";
      }
    }
    return { intent: "contra", amount, from_account: fromAcc, to_account: toAcc, date: resolveDate(value, context.now) || null };
  }
  // Credit Note (Sales Return) & Debit Note (Purchase Return)
  if (!draft && /\b(credit\s*note|sales?\s*return|maal\s+wapas\s+kiya|wapas\s+kiye)\b/i.test(lower) && !/\b(supplier|purchase\s*return|debit\s*note)\b/i.test(lower)) {
    return {
      intent: "credit_note",
      amount,
      party: parseParty(value) || null,
      gst_rate: parseGstRate(value),
      amount_includes_gst: parseGstIncluded(value),
      reference: parseInvoice(value) || null,
      date: resolveDate(value, context.now) || null,
    };
  }
  if (!draft && /\b(debit\s*note|purchase\s*return)\b/i.test(lower)) {
    return {
      intent: "debit_note",
      amount,
      party: parseParty(value) || null,
      gst_rate: parseGstRate(value),
      amount_includes_gst: parseGstIncluded(value),
      reference: parseInvoice(value) || null,
      date: resolveDate(value, context.now) || null,
    };
  }
  // "2 lakh ka bill, 1 lakh mila": the bill amount and type come from the rest of the message.
  const paid = parseReceived(value);
  let rest = value;
  let received: number | null = null;
  let receivedFull = false;
  const pendingBill = Boolean(draft && (draft.kind === "sale" || draft.kind === "purchase") && draft.amount);
  if (paid?.full) {
    rest = withoutSpan(value, paid);
    receivedFull = true;
  } else if (paid?.amount) {
    const remaining = parseAmount(withoutSpan(value, paid));
    const billWords = /\b(bill|invoice|sale|becha|bechi|bikri|purchase|kharid|kharida|khareeda|maal)\b/i.test(withoutSpan(value, paid));
    if (remaining && billWords) {
      rest = withoutSpan(value, paid);
      received = paid.amount;
      amount = remaining;
    } else if (!remaining && pendingBill && /\b(advance|adv|received|recd|rcvd|jama|mila|mil gaya|de diya|diya|paid)\b/i.test(value) && !/\bamount\b/i.test(value.replace(/\b(?:received|paid)\s+amount\b/i, ""))) {
      // "1 lakh advance mila tha" for the bill being entered.
      rest = withoutSpan(value, paid);
      received = paid.amount;
      amount = null;
    }
  }
  const items = parseItemLines(value);
  const unitRate = parseUnitRate(value);
  const draftQty = draft?.items?.length === 1 ? draft.items[0]!.qty : null;
  if (items.length === 1 && items[0]!.amount) {
    amount = items[0]!.amount;
  } else if (unitRate && draftQty) {
    amount = Math.round(draftQty * unitRate.rate * 100) / 100;
  } else if (items.length && amount !== null && items.some((item) => item.qty === amount)) {
    // "5000kg cement": the quantity is not the money.
    amount = null;
  }
  const fields: Extraction = {
    intent: "unknown",
    amount,
    gst_rate: parseGstRate(value),
    amount_includes_gst: parseGstIncluded(value),
    invoice_no: parseInvoice(value) || null,
    date: resolveDate(value, context.now) || null,
    payment_mode: (parseMode(value).toLowerCase() || null) as Extraction["payment_mode"],
    party: parseParty(rest) || null,
  };
  if (items.length) fields.items = items.map((item) => ({ name: item.name, qty: item.qty, unit: item.unit, rate: item.rate, amount: item.amount }));
  else if (unitRate && draft?.items?.length === 1 && draftQty) {
    const item = draft.items[0]!;
    fields.items = [{ name: item.name, qty: item.qty, unit: unitRate.unit || item.unit, rate: unitRate.rate, amount }];
  }
  if (received !== null) fields.received_amount = received;
  if (receivedFull) fields.received_full = true;
  const gst = value.toUpperCase().match(/\b\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]\b/);
  if (gst) fields.gstin = gst[0];
  const kind = withGstKind(parseKind(rest), fields.gst_rate);
  if (kind) {
    return { ...fields, ...kindIntent(kind) };
  }
  if (draft) {
    const answer = draft.asking === "kind" ? parseKindAnswer(value) : "";
    if (answer) {
      return { ...fields, ...kindIntent(answer) };
    }
    if ((draft.asking === "party" || draft.asking === "partyMode") && !fields.party && !amount && !unitRate && parseMode(value) && value.length <= 80) {
      // "Ramesh Traders cash": the name is what is left after the payment mode words.
      const nameOnly = value.replace(/\b(cash|nakad|nagad|bank|upi|neft|imps|rtgs|cheque|check|gpay|phonepe|paytm|online|transfer|credit|udhar|udhaar|baki|baaki|se|me|mein|payment|mode|kiya|diya|hua)\b/gi, " ").replace(/[^\p{L}\p{N} .&'-]/gu, " ").trim();
      if (nameOnly.length >= 2) fields.party = cleanParty(nameOnly.split(/\s+/)) || nameOnly;
    }
    if ((draft.asking === "party" || draft.asking === "partyMode") && !fields.party && !amount && !unitRate && !parseMode(value) && value.length <= 80 && /[a-z]/i.test(value) && !/^(item|stock)\b/i.test(value)) {
      fields.party = cleanParty(value.split(/\s+/)) || value.trim();
    }
    if (draft.asking === "received" && fields.received_amount == null && amount) {
      fields.received_amount = amount;
      fields.amount = null;
    }
    if (draft.asking === "gstRate" && fields.gst_rate == null) {
      const bare = value.match(/^\s*(\d{1,2}(?:\.\d+)?)\s*$/);
      if (bare?.[1]) {
        fields.gst_rate = Number(bare[1]);
        fields.amount = null;
      }
    }
    const hasAny = Object.entries(fields).some(([key, item]) => key !== "intent" && item !== null && item !== undefined);
    if (hasAny) {
      return { ...fields, intent: "clarify_reply" };
    }
    return { intent: "unknown" };
  }
  if (amount) {
    return fields;
  }
  return { intent: "unknown" };
}

// ---------- merging, questions and summaries ----------

function mergeKind(current: EntryKind, next: EntryKind): EntryKind {
  if (!next) return current;
  if (current === "in") {
    if (next === "sale" || next === "purchase") return "sale";
    if (next === "payment" || next === "receipt") return "receipt";
  }
  if (current === "out") {
    if (next === "sale" || next === "purchase") return "purchase";
    if (next === "payment" || next === "receipt") return "payment";
  }
  if ((next === "in" || next === "out") && current && current !== "in" && current !== "out") return current;
  return next;
}

export function extractionKind(extraction: Extraction): EntryKind {
  const certain = extraction.kind_certain !== false;
  switch (extraction.intent) {
    case "sale":
      return certain ? "sale" : "in";
    case "receipt":
      return certain ? "receipt" : "in";
    case "purchase":
      return certain ? "purchase" : "out";
    case "payment":
      return certain ? "payment" : "out";
    case "contra":
      return "contra";
    case "credit_note":
      return "credit_note";
    case "debit_note":
      return "debit_note";
    case "journal":
      return "journal";
    default:
      return "";
  }
}

/** Items from the message, merged onto the draft's items (a rate answer fills the item already there). */
function mergeItems(base: DraftItem[] | undefined, incoming: NonNullable<Extraction["items"]>): DraftItem[] {
  const clean = (item: NonNullable<Extraction["items"]>[number]): DraftItem => ({
    name: item.name.trim(),
    qty: item.qty ?? null,
    unit: item.unit ?? "",
    rate: item.rate ?? null,
    gstRate: null,
    amount: item.amount ?? (item.qty && item.rate ? Math.round(item.qty * item.rate * 100) / 100 : null),
  });
  const next = incoming.map(clean);
  if (base?.length === 1 && next.length === 1) {
    const old = base[0]!;
    const fresh = next[0]!;
    return [{
      ...old,
      name: fresh.name || old.name,
      qty: fresh.qty ?? old.qty,
      unit: fresh.unit || old.unit,
      rate: fresh.rate ?? old.rate,
      amount: fresh.amount ?? (fresh.rate && (fresh.qty ?? old.qty) ? Math.round(fresh.rate * (fresh.qty ?? old.qty)! * 100) / 100 : old.amount),
    }];
  }
  return next;
}

export function applyExtraction(base: EntryDraft, extraction: Extraction, now: Date, knownItems: string[] = []): EntryDraft {
  const next: EntryDraft = { ...base };
  next.kind = mergeKind(base.kind, extractionKind(extraction));
  if (extraction.items?.length) next.items = mergeItems(base.items, extraction.items);
  const billKind = next.kind === "sale" || next.kind === "purchase" || next.kind === "credit_note" || next.kind === "debit_note";
  if (extraction.party && billKind && partyIsItem(extraction.party, next.items, knownItems)) {
    // "Party: Cement" when Cement is the item bought: not a party.
    extraction = { ...extraction, party: null };
  }
  if (extraction.party && extraction.party.trim().toLowerCase() !== base.party.toLowerCase()) {
    next.party = extraction.party.trim().replace(/\s+/g, " ").slice(0, 80);
  }
  if (extraction.amount) next.amount = extraction.amount;
  if (extraction.gst_rate !== null && extraction.gst_rate !== undefined) next.gstRate = extraction.gst_rate;
  if (extraction.amount_includes_gst !== null && extraction.amount_includes_gst !== undefined) next.gstIncluded = extraction.amount_includes_gst;
  if (extraction.invoice_no) next.invoiceNo = extraction.invoice_no.toUpperCase().slice(0, 24);
  if (extraction.date) next.date = extraction.date;
  if (extraction.payment_mode) next.mode = extraction.payment_mode === "cash" ? "Cash" : extraction.payment_mode === "bank" ? "Bank" : "Credit";
  // A Cash party set only because the mode was Cash/Bank goes away when the mode becomes Credit.
  if (next.mode === "Credit" && /^(cash|cash purchase|cash sales?)$/i.test(next.party) && !base.partyId) {
    next.party = "";
    next.partyFor = "";
  }
  if ((next.kind === "sale" || next.kind === "purchase") && !next.party && base.partyAsked && !extraction.party && extraction.payment_mode && extraction.payment_mode !== "credit") {
    next.party = "Cash";
  }
  if (extraction.gstin) next.gstin = extraction.gstin.toUpperCase();
  if (extraction.phone) next.phone = normalizePhone(extraction.phone) ?? "";
  if (extraction.from_account) next.fromAccount = extraction.from_account;
  if (extraction.to_account) next.toAccount = extraction.to_account;
  if (extraction.bank_name) next.bankName = extraction.bank_name;
  if (extraction.reference) next.reference = extraction.reference.toUpperCase().slice(0, 32);
  if (extraction.narration) next.narration = extraction.narration;
  if (extraction.state) next.partyState = extraction.state;
  if (extraction.journal_lines?.length) next.journalLines = extraction.journal_lines;
  if (!next.party && extraction.expense_head && next.kind === "payment") next.party = extraction.expense_head;
  if (billKind && extraction.party === null && extraction.items?.length && !next.items?.length) next.items = mergeItems(base.items, extraction.items);
  if (!next.party && next.kind === "payment" && next.raw) {
    const exp = matchExpenseHead(next.raw);
    if (exp) next.party = exp;
  }
  if (extraction.received_full) {
    next.receivedFull = true;
    next.received = null;
  } else if (extraction.received_amount !== null && extraction.received_amount !== undefined) {
    next.received = extraction.received_amount;
    next.receivedFull = false;
  }
  next.kind = withGstKind(next.kind, next.gstRate);
  if (!next.date) next.date = indiaDate(now);
  if ((next.kind === "payment" || next.kind === "receipt") && next.gstRate === null) {
    next.gstRate = 0;
  }
  if (next.kind === "payment" || next.kind === "receipt") {
    // A payment or receipt is itself the money; there is no part payment on it.
    next.received = null;
    next.receivedFull = false;
  }
  const settled = settleItems(next, knownItems);
  const itemHsn = settled.items?.[0]?.hsn || "";
  if ((settled.kind === "sale" || settled.kind === "purchase") && itemHsn && !settled.hsnConfirmed) {
    settled.hsn = itemHsn;
    settled.hsnConfirmed = true;
    settled.hsnSkipped = false;
    settled.hsnSuggested = "";
    settled.hsnPhase = "";
  }
  return settled;
}

export function draftHsnFields(draft: EntryDraft) {
  return {
    hsn: draft.hsn || draft.items?.[0]?.hsn || "",
    hsnConfirmed: Boolean(draft.hsnConfirmed),
    hsnSkipped: Boolean(draft.hsnSkipped),
    hsnSuggested: draft.hsnSuggested || "",
    hsnPhase: (draft.hsnPhase || "") as HsnPhase,
    gstRate: draft.gstRate,
    category: "",
  };
}

/** Applies one HSN reply onto a sale / purchase draft. Returns null when the message is not an HSN answer. */
export function applyDraftHsnReply(draft: EntryDraft, body: string): { draft: EntryDraft; reply: string; buttons: boolean } | null {
  if (!billNeedsHsn(draft.kind)) return null;
  if (!(draft.asking === "hsn" || draft.asking === "hsnUnknown" || draft.asking === "hsnCategory" || draft.asking === "hsnConfirm")) return null;
  const turn = readHsnTurn(body, draftHsnFields(draft));
  if (!turn) return null;
  // Unrelated corrections such as "receipt hai" should not be trapped on the HSN question.
  if (turn.kind === "need_code" && !readHsnCode(body) && !/\b(hsn|sac|pata nahi|skip|category|manual)\b/i.test(body) && !/^hsn_/.test(body.trim())) {
    return null;
  }
  const nextFields = applyHsnTurn(draftHsnFields(draft), turn);
  const next: EntryDraft = {
    ...draft,
    hsn: nextFields.hsn,
    hsnConfirmed: nextFields.hsnConfirmed,
    hsnSkipped: nextFields.hsnSkipped,
    hsnSuggested: nextFields.hsnSuggested,
    hsnPhase: nextFields.hsnPhase,
    gstRate: nextFields.hsnSkipped ? 0 : (nextFields.gstRate ?? draft.gstRate),
  };
  if (next.items?.length === 1 && next.hsnConfirmed && next.hsn) {
    next.items = [{ ...next.items[0]!, hsn: next.hsn, gstRate: next.gstRate }];
  }
  return { draft: next, reply: hsnTurnReply(turn, draft.items?.[0]?.name), buttons: next.hsnPhase === "options" };
}

export function nextQuestion(draft: EntryDraft): { field: AskField; text: string } | null {
  if (!draft.kind) {
    return { field: "kind", text: "Ye kis cheez ki entry hai? sale, purchase, payment mila (receipt) ya payment diya?" };
  }
  if (draft.kind === "in") {
    return { field: "kind", text: "Ye sale bill hai ya payment mila hai? (sale / payment)" };
  }
  if (draft.kind === "out") {
    return { field: "kind", text: "Ye purchase bill hai ya payment diya hai? (purchase / payment)" };
  }
  const rule = ruleFor(draft.kind);
  const billEntry = movesStockKind(draft.kind);
  const item = draft.items?.length === 1 ? draft.items[0]! : null;
  if (!draft.amount) {
    if (item?.qty) {
      return { field: "amount", text: item.name + " ka rate kitna hai? (jaise per " + (item.unit || "pcs") + " 50) ya total amount likhiye." };
    }
    const who = draft.party ? draft.party + " wali " : "";
    const what = rule ? rule.label.toLowerCase() : "entry";
    return { field: "amount", text: who + what + " kitne ki hui? Total amount ya item aur quantity likh dijiye." };
  }
  if (!billEntry && !draft.party && needsPartyKind(draft.kind)) {
    return { field: "party", text: "Party ka naam kya hai?" };
  }
  const needsHsn = billNeedsHsn(draft.kind) && !hsnSettled({ hsn: draft.hsn || "", hsnConfirmed: Boolean(draft.hsnConfirmed), hsnSkipped: Boolean(draft.hsnSkipped) });
  if (needsHsn) {
    const product = draft.items?.[0]?.name || "";
    const asked = nextHsnQuestion({
      hsn: draft.hsn || "",
      hsnConfirmed: Boolean(draft.hsnConfirmed),
      hsnSkipped: Boolean(draft.hsnSkipped),
      hsnSuggested: draft.hsnSuggested || "",
      hsnPhase: (draft.hsnPhase || "") as HsnPhase,
      gstRate: draft.gstRate,
      category: "",
    }, product);
    if (asked) return asked;
  }
  const hsnReadyForGst = !billNeedsHsn(draft.kind) || Boolean(draft.hsnConfirmed) || Boolean(normalizeHsn(draft.hsn || draft.items?.[0]?.hsn || "") && !draft.hsnSuggested);
  const needsGst = Boolean(rule?.taxable) && draft.gstRate === null && hsnReadyForGst && !draft.hsnSkipped;
  const needsMode = Boolean(rule?.needsMode) && !draft.mode;
  const needsPurpose = Boolean(rule?.required.includes("purchasePurpose")) && draft.purchasePurpose === "";
  const modeAsk = billEntry ? "payment Cash, Bank (UPI) ya Credit (udhaar) par hua?" : "paisa Cash mein " + (draft.kind === "receipt" ? "aaya" : "diya") + " ya Bank / UPI mein?";
  if (needsPurpose && (needsGst || needsMode)) {
    const parts = [needsGst ? "GST kitna % hai (0, 5, 12, 18 ya 28)" : "", needsMode ? modeAsk.replace(/\?$/, "") : "", PURPOSE_QUESTION.replace(/\?$/, "").replace(/^Ye/, "ye")].filter(Boolean);
    const example = [needsGst ? "12" : "", needsMode ? "credit" : "", "bechne ke liye"].filter(Boolean).join(" ");
    return { field: "purchasePurpose", text: parts.join(", aur ") + "?\nSab ek saath likh sakte ho, jaise: _" + example + "_" };
  }
  if (needsPurpose) {
    return { field: "purchasePurpose", text: PURPOSE_QUESTION + "\n(jaise: _bechne ke liye_ ya _office ke liye_)" };
  }
  if (needsGst && needsMode) {
    const what = item?.qty ? draft.party + (draft.kind === "purchase" ? " se " : " ko ") + item.qty + " " + (item.unit ? item.unit + " " : "") + item.name + " (" + inr(draft.amount) + ")" : (draft.party ? draft.party + " — " : "") + inr(draft.amount);
    return { field: "gstRate", text: what + "\nGST kitna % hai (0, 5, 12, 18 ya 28) aur " + modeAsk + "\nDono ek saath likh sakte ho, jaise: _12 credit_" };
  }
  if (needsGst) {
    return { field: "gstRate", text: "GST kitna % hai? (0, 5, 12, 18 ya 28)" };
  }
  if (billEntry && !draft.party) {
    const who = draft.kind === "purchase" ? "Kisse kharida (supplier / party ka naam)" : "Kisko becha (customer / party ka naam)";
    if (draft.mode === "Credit") {
      return { field: "party", text: "Credit (udhaar) entry ke liye " + (draft.kind === "purchase" ? "supplier" : "customer") + " / party ka naam chahiye. Naam likhiye." };
    }
    return { field: "partyMode", text: who + " aur payment kaise hua — Cash, UPI/Bank ya Credit? (skip karna ho to skip likhiye)" };
  }
  if (!draft.party && needsPartyKind(draft.kind)) {
    return { field: "party", text: "Party ka naam kya hai?" };
  }
  if (needsMode) {
    return { field: "mode", text: billEntry ? "Payment kaise hua — Cash, Bank (UPI/NEFT), ya Credit (udhaar) par?" : "Paisa Cash mein " + (draft.kind === "receipt" ? "aaya" : "diya") + " ya Bank / UPI mein?" };
  }
  if ((draft.kind === "sale" || draft.kind === "purchase") && !draft.receivedFull && (draft.received ?? 0) > totals(draft).total + 0.5) {
    return {
      field: "received",
      text: (draft.kind === "sale" ? "Received " : "Paid ") + inr(draft.received) + " bill total " + inr(totals(draft).total) + " se zyada hai. Abhi kitna " + (draft.kind === "sale" ? "mila" : "diya") + "? (amount likhiye, ya 0)",
    };
  }
  return null;
}

export function totals(draft: Pick<EntryDraft, "amount" | "gstRate" | "gstIncluded"> & Partial<Pick<EntryDraft, "kind" | "hsnConfirmed" | "hsnSkipped" | "hsn">>): { taxable: number; gst: number; total: number } {
  const amount = draft.amount ?? 0;
  const bill = billNeedsHsn(draft.kind || "");
  const hsnOk = !bill || Boolean(draft.hsnConfirmed) || Boolean(normalizeHsn(draft.hsn || "") && !draft.hsnSkipped);
  const rate = !hsnOk || draft.hsnSkipped ? 0 : (draft.gstRate ?? 0);
  if (rate <= 0) {
    return { taxable: round(amount), gst: 0, total: round(amount) };
  }
  if (draft.gstIncluded) {
    const taxable = round(amount / (1 + rate / 100));
    return { taxable, gst: round(amount - taxable), total: round(amount) };
  }
  const gst = round((amount * rate) / 100);
  return { taxable: round(amount), gst, total: round(amount + gst) };
}

function round(value: number): number {
  return Math.round(value * 100) / 100;
}

export function inr(value: number | null | undefined): string {
  const amount = value ?? 0;
  return "₹" + amount.toLocaleString("en-IN", { maximumFractionDigits: 2 });
}

const KIND_LABEL: Record<string, string> = {
  sale: "Sale (bikri)",
  purchase: "Purchase (kharid)",
  payment: "Payment diya",
  receipt: "Payment mila (receipt)",
  contra: "Contra (Cash / Bank transfer)",
  credit_note: "Credit Note (Sales Return)",
  debit_note: "Debit Note (Purchase Return)",
  journal: "Journal (Adjustment)",
};

export function defaultMode(kind: EntryKind): EntryDraft["mode"] {
  return kind === "sale" || kind === "purchase" ? "Credit" : "Cash";
}

function displayDate(iso: string): string {
  const [y, m, d] = iso.split("-");
  return d && m && y ? d + "-" + m + "-" + y : iso;
}

/** Same state (or state unknown) = CGST + SGST, different states = IGST. Matches the desk posting. */
export function gstSplit(draft: Pick<EntryDraft, "amount" | "gstRate" | "gstIncluded" | "gstin" | "partyState"> & Partial<Pick<EntryDraft, "kind" | "hsnConfirmed" | "hsnSkipped" | "hsn">>, ownGstinOrState = ""): { cgst: number; sgst: number; igst: number } {
  const t = totals(draft);
  const intra = isIntraState(ownGstinOrState, draft.gstin || draft.partyState || "");
  if (!intra) {
    return { cgst: 0, sgst: 0, igst: t.gst };
  }
  const cgst = round(t.gst / 2);
  return { cgst, sgst: round(t.gst - cgst), igst: 0 };
}

export function partyLookupKey(draft: Pick<EntryDraft, "party" | "gstin" | "phone">): string {
  return [draft.party.toLowerCase(), draft.gstin, draft.phone].join("|");
}

export function partyChoiceText(draft: EntryDraft): string {
  return [
    draft.party + " se milte-julte " + draft.partyChoices.length + " party hain. Kisme entry karun?",
    ...draft.partyChoices.map((choice, index) => index + 1 + ". " + choice.name),
    "Number likhiye, ya naya party banana ho to naya likhiye.",
  ].join("\n");
}

/**
 * Several item lines as a column-aligned block. WhatsApp has no tables, but it does render
 * a monospace block, which is the only way to line figures up so a bill can be scanned
 * instead of read line by line.
 */
function itemTable(items: DraftItem[]): string {
  return alignedBlock(
    items.map((line) => [
      clip(line.modelName ? line.name + " " + line.modelName : line.name, 14),
      line.qty ? line.qty.toLocaleString("en-IN", { maximumFractionDigits: 3 }) + (line.unit ? " " + line.unit : "") : "",
      line.amount ? inr(line.amount) : "",
    ]),
    ["left", "left", "right"],
  );
}

export function confirmationText(
  draft: EntryDraft,
  info: { ownGstin?: string; ownState?: string; billAdjustment?: string; duplicateWarning?: string; doubleEntry?: string } = {},
): string {
  const t = totals(draft);
  const bill = draft.kind === "sale" || draft.kind === "purchase" || draft.kind === "credit_note" || draft.kind === "debit_note";
  const lines = ["🧾 *Entry check kar lijiye*", "", "*Type: " + (KIND_LABEL[draft.kind] ?? draft.kind) + "*"];
  if (draft.kind === "contra") {
    lines.push("From: " + (draft.fromAccount || "Cash") + " -> To: " + (draft.toAccount || "Bank Account"));
  } else if (draft.kind === "journal" && draft.journalLines?.length) {
    lines.push("Lines: " + draft.journalLines.map((l) => l.side + " " + l.ledger + " " + inr(l.amount)).join(" | "));
  } else if (/^(cash|cash purchase|cash sales?)$/i.test(draft.party)) {
    lines.push("Party: Cash" + (draft.kind === "purchase" ? " (cash purchase)" : draft.kind === "sale" ? " (cash sale)" : ""));
  } else {
    lines.push("Party: " + draft.party + (draft.partyStatus === "existing" ? " (existing party)" : draft.partyStatus === "new" && !partyIsItem(draft.party, draft.items) ? " (new party, list me jod dunga)" : ""));
  }
  lines.push("Date: " + displayDate(draft.date));
  if (draft.soldBy?.name) lines.push("Sold By: " + draft.soldBy.name + (draft.soldBy.gstin ? " (" + draft.soldBy.gstin + ")" : ""));
  if (draft.billTo?.name) lines.push("Bill To: " + draft.billTo.name + (draft.billTo.gstin ? " (" + draft.billTo.gstin + ")" : ""));
  if (draft.items?.length === 1) {
    lines.push("");
    const line = draft.items[0]!;
    const qty = line.qty ? line.qty.toLocaleString("en-IN", { maximumFractionDigits: 3 }) + (line.unit ? " " + line.unit : "") : "";
    const rate = line.rate ? inr(line.rate) + (line.unit ? "/" + line.unit : "") : "";
    const model = line.modelName ? " (Model: " + line.modelName + ")" : "";
    lines.push("Item: " + line.name + model + (qty ? " — " + qty : "") + (qty && rate ? " × " + rate : rate ? " @ " + rate : ""));
  } else if (draft.items?.length) {
    // Several products read better as an aligned block than as a run of "Item:" lines.
    lines.push("", itemTable(draft.items));
  }
  lines.push("");
  if (bill && draft.hsn) lines.push("HSN: " + draft.hsn + (draft.hsnConfirmed ? " (confirmed)" : ""));
  if (bill && draft.hsnSkipped) lines.push("HSN: abhi skip — GST aur tax invoice tab tak final nahi");
  if (bill && (draft.gstRate ?? 0) > 0 && !draft.hsnSkipped && (draft.hsnConfirmed || draft.hsn)) {
    const split = gstSplit(draft, info.ownGstin || info.ownState || "");
    lines.push("Taxable: " + inr(t.taxable));
    lines.push(
      "GST " + draft.gstRate + "%: " + inr(t.gst) +
        (split.igst ? " (IGST)" : " (CGST " + inr(split.cgst) + " + SGST " + inr(split.sgst) + ")"),
    );
    lines.push("*Total: " + inr(t.total) + "*");
    if (draft.gstIncluded === null) {
      lines.push("_" + inr(draft.amount) + " ko GST se pehle ka maana. GST milake tha to bata dijiye._");
    }
  } else {
    lines.push("*Amount: " + inr(t.total) + (bill ? " (GST 0%)" : "") + "*");
  }
  lines.push("", "Mode: " + (draft.mode || defaultMode(draft.kind)));
  lines.push(...flowImpactLines(draft, t.total));
  const paidNow = receivedNow(draft);
  if (bill && paidNow > 0) {
    const sale = draft.kind === "sale";
    lines.push((sale ? "Received abhi (advance / payment): " : "Paid abhi (advance / payment): ") + inr(paidNow) + (sale ? " (iski receipt bhi save hogi)" : " (iska payment bhi save hoga)"));
    lines.push("Baaki: " + inr(Math.max(0, totals(draft).total - paidNow)));
  }
  if (draft.invoiceNo) lines.push("Invoice: " + draft.invoiceNo);
  if (draft.reference) lines.push("Original Bill Ref: " + draft.reference);
  if (info.billAdjustment) lines.push("Bill Adjust: " + info.billAdjustment);
  if (info.doubleEntry) lines.push("Dr/Cr: " + info.doubleEntry);
  if (bill) {
    lines.push("");
    const gstCharged = (draft.gstRate ?? 0) > 0;
    if (draft.gstin === "UNREGISTERED") {
      lines.push("GSTIN: unregistered" + (gstCharged ? " (unregistered supplier GST nahi laga sakta — GST " + draft.gstRate + "% hai, GSTIN check kar lijiye; ITC nahi milega)" : ""));
    } else if (draft.gstin) {
      lines.push("GSTIN: " + draft.gstin);
    } else if (gstCharged) {
      lines.push("GSTIN: nahi diya (GST bill par ho to likh dijiye; ITC ke liye zaroori hai)");
    } else {
      lines.push("GSTIN: nahi diya, unregistered maana (GSTIN ho to likh dijiye)");
    }
  }
  if (info.duplicateWarning) lines.push("", "Alert: " + info.duplicateWarning);
  if (t.total > 10000) lines.push("", "⚠️ ₹10,000 se zyada ki entry — details dhyan se check kar lijiye.");
  const examples = ["_cash_", "_credit_", "_date 12-12-2026_", bill ? "_party Ramesh_" : "", bill ? "_qty 12_" : ""].filter(Boolean).join(" · ");
  lines.push(
    "",
    "*✅ Save karne ke liye haan likhiye.*",
    "❌ Chhodna ho to _cancel_.",
    "✏️ Badalna ho to seedha likh dijiye — jaise " + examples,
  );
  return lines.join("\n");
}
