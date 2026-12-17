import { indiaDate, parseAmount, resolveDate } from "@/lib/desk/nlu";
import { daySpan } from "@/lib/desk/period";

import { bankTypeOf, fitDetails, readPaymentDetails, referenceOf, withoutReference } from "./details";

import {
  categoryHint,
  cleanCategoryName,
  isExpenseOnlyCategory,
  matchCategory,
  onlyIncomeWord,
  OTHER,
  suggestCategory,
  type MoneyMode,
  type MoneyType,
} from "./categories";

/** An income or expense entry read from a WhatsApp message, before it is saved. */
export type MoneyDraft = {
  type: MoneyType;
  amount: number;
  category: string;
  date: string;
  mode: MoneyMode;
  party: string;
  notes: string;
  /** UPI transaction / UTR no., or cheque no. / NEFT / RTGS / IMPS ref. */
  reference?: string;
  /** Bank name, for Bank only. */
  bankName?: string;
  /** Cheque / NEFT / RTGS / IMPS / Transfer / Card, for Bank only. */
  bankType?: string;
};

export type MoneyRange = { from: string; to: string; label: string };
export type MoneyView = "summary" | "type" | "categories" | "top" | "list" | "vs";

export type MoneyCommand =
  | { kind: "entry"; draft: MoneyDraft; categoryGuessed: boolean; typeCertain: boolean }
  | { kind: "query"; view: MoneyView; type: MoneyType | null; range: MoneyRange }
  | { kind: "undo" }
  | { kind: "last" }
  | { kind: "edit_last"; changes: Partial<MoneyDraft> }
  | { kind: "categories" }
  | { kind: "add_category"; type: MoneyType; name: string };

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/** Words that belong to the existing sale / purchase / receipt / payment flow. */
const LEDGER_WORDS = /\b(sale|sales|sold|sell|becha|bechi|bech|bikri|bika|purchase|purchased|purchases|kharid|kharida|kharidi|khareed|khareeda|bought|invoice|inv|gstin|receipt|outstanding|client add|party add)\b|%|\bgst\s*\d|\d+\s*gst\b/i;
const EXPLICIT_INCOME = /\b(income|aamdani|amdani|aamdni|kamai|kamaai|kamaya|kamaye|earning|earnings|earned)\b/i;
const EXPLICIT_EXPENSE = /\b(expense|expenses|exp|kharcha|kharch|kharche|kharchaa|kharchi|spent|spend|spending)\b/i;
const IN_VERB = /\b(aayi|aaya|aaye|aai|aya|ayi|mili|mila|mile|received|receive|credited|credit hui|credit hua|got|jama|aa gayi|aa gaya|aagayi|aagaya)\b/i;
const OUT_VERB = /\b(diya|diye|di|de diya|de di|paid|pay|pays|bhara|bhari|bhare|lagaya|lagaye|lagi|laga|lage|kharch kiya|kharch kiye|debited|debit hua|gaya|gaye|nikla|nikle)\b/i;

export function moneyMode(text: string): MoneyMode | "" {
  const lower = text.toLowerCase();
  if (/\b(upi|gpay|g pay|google pay|phonepe|phone pe|paytm|bhim|qr|scan)\b/.test(lower)) return "UPI";
  // Card, cheque, NEFT, RTGS and other account payments are all Bank.
  if (/\b(bank|neft|rtgs|imps|cheque|cheques|check|chq|account transfer|net banking|netbanking|net-banking|online transfer|online|transfer|card|debit card|credit card|swipe|atm card)\b/.test(lower)) return "Bank";
  if (/\b(cash|nakad|nagad|naqad)\b/.test(lower)) return "Cash";
  return "";
}

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

function iso(year: number, month: number, day: number): string {
  if (month < 1 || month > 12 || day < 1 || day > 31) return "";
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCMonth() !== month - 1) return "";
  return year + "-" + pad(month) + "-" + pad(day);
}

function todayParts(now: Date): { year: number; month: number; day: number } {
  const [year, month, day] = indiaDate(now).split("-").map(Number) as [number, number, number];
  return { year, month, day };
}

/** Every date written in the text, in order: 10-12-2026, 10/12/26, 10 dec, 5th december 2026, dec 10. */
export function findDates(text: string, now: Date): string[] {
  const found: { at: number; date: string }[] = [];
  const today = todayParts(now);
  for (const match of text.matchAll(/\b(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{2,4})\b/g)) {
    const year = Number(match[3]) < 100 ? 2000 + Number(match[3]) : Number(match[3]);
    const date = iso(year, Number(match[2]), Number(match[1]));
    if (date) found.push({ at: match.index ?? 0, date });
  }
  const pickYear = (month: number, day: number, written?: string) => {
    if (written) return Number(written) < 100 ? 2000 + Number(written) : Number(written);
    // A date without a year is the most recent one that is not in the future.
    const candidate = iso(today.year, month, day);
    return candidate && candidate > indiaDate(now) ? today.year - 1 : today.year;
  };
  for (const match of text.matchAll(/\b(\d{1,2})(?:st|nd|rd|th)?\s*(?:of\s+)?(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?(?:\s*,?\s*(20\d{2}|\d{2})\b)?/gi)) {
    const month = MONTHS.indexOf(match[2]!.toLowerCase()) + 1;
    const day = Number(match[1]);
    const date = iso(pickYear(month, day, match[3]), month, day);
    if (date) found.push({ at: match.index ?? 0, date });
  }
  for (const match of text.matchAll(/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?\b(?!\s*(?:20\d{2}))/gi)) {
    const month = MONTHS.indexOf(match[1]!.toLowerCase()) + 1;
    const day = Number(match[2]);
    const date = iso(pickYear(month, day), month, day);
    if (date && !found.some((item) => Math.abs(item.at - (match.index ?? 0)) < 8)) found.push({ at: match.index ?? 0, date });
  }
  return found.sort((a, b) => a.at - b.at).map((item) => item.date);
}

export function entryDate(text: string, now: Date): string {
  return findDates(text, now)[0] || resolveDate(text, now) || indiaDate(now);
}

/** The amount, ignoring dates such as "10 dec" so "petrol 500 on 10 dec" is 500. */
export function moneyAmount(text: string): number | null {
  const cleaned = text
    .replace(/\b\d{1,2}(?:st|nd|rd|th)?\s*(?:of\s+)?(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?(?:\s*,?\s*20\d{2})?/gi, " ")
    .replace(/\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+\d{1,2}(?:st|nd|rd|th)?\b/gi, " ")
    .replace(/\b(bills?)\s+(?!no\b|number\b|#)/gi, "bil ");
  return parseAmount(cleaned);
}

const PARTY_STOP = new Set([
  "aaj", "kal", "parso", "abhi", "today", "yesterday", "ne", "se", "ko", "ka", "ki", "ke", "mai", "main", "maine", "mene", "humne", "hamne", "mera", "meri", "mere",
  "rs", "inr", "rupees", "rupaye", "cash", "upi", "bank", "card", "online", "gpay", "paytm", "phonepe", "income", "expense", "kharcha", "kharch", "paid", "pay", "diya", "di",
  "diye", "aayi", "aaya", "mila", "mili", "salary", "rent", "kiraya", "for", "the", "a", "an", "bill", "total", "amount", "entry", "hai", "tha", "thi", "aur", "and", "se", "ko",
  "mile", "mila", "mili", "aaye", "diye", "galle", "galla", "gaye", "gaya", "dukaan", "dukan", "shop", "petrol", "diesel", "chai", "tea", "fees", "fee", "goods", "maal", "staff", "wages", "advance", "liye", "lie", "wala", "wali", "wale", "by", "via", "through", "on", "at",
]);

/** "to Ramesh", "Ramesh ko", "from Ayush Enterprises", "Ayush se". Empty when no name is clear. */
export function moneyParty(text: string): string {
  const named = text.match(/\b(?:to|from|paid to|received from)\s+([A-Za-z][A-Za-z.&'-]*(?:\s+[A-Za-z][A-Za-z.&'-]*){0,3})/i);
  if (named?.[1]) {
    const words: string[] = [];
    for (const word of named[1].split(/\s+/)) {
      if (isStopWord(word)) break;
      words.push(word);
    }
    if (words.length && words.join("").length >= 2) return words.join(" ").slice(0, 80);
  }
  const tokens = text.split(/\s+/).map((word) => word.replace(/[.,;!?]+$/, ""));
  for (let at = 1; at < tokens.length; at += 1) {
    if (!/^(ko|se|ne)$/i.test(tokens[at]!)) continue;
    const kept: string[] = [];
    for (let index = at - 1; index >= 0 && kept.length < 4; index -= 1) {
      const word = tokens[index]!;
      if (!/^[A-Za-z][A-Za-z.&'-]*$/.test(word) || isStopWord(word)) break;
      kept.unshift(word);
    }
    if (kept.length && kept.join("").length >= 2) return kept.join(" ").slice(0, 80);
  }
  return "";
}

function isStopWord(word: string): boolean {
  const lower = word.toLowerCase();
  return PARTY_STOP.has(lower) || MONTHS.includes(lower.slice(0, 3)) && lower.length <= 9 && /^(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)/.test(lower) || Boolean(moneyMode(word)) || Boolean(categoryHint(word).expense || categoryHint(word).income);
}

/** Which way the money went, and whether the message actually said so. */
function moneyType(text: string): { type: MoneyType | null; certain: boolean } {
  const lower = text.toLowerCase();
  if (isCasualIncome(text)) return { type: "INCOME", certain: true };
  const explicitIn = EXPLICIT_INCOME.test(lower);
  const explicitOut = EXPLICIT_EXPENSE.test(lower);
  if (explicitIn && !explicitOut) return { type: "INCOME", certain: true };
  if (explicitOut && !explicitIn) return { type: "EXPENSE", certain: true };
  const hint = categoryHint(lower);
  const inVerb = IN_VERB.test(lower);
  const outVerb = OUT_VERB.test(lower);
  if (onlyIncomeWord(lower) && !outVerb) return { type: "INCOME", certain: true };
  if (hint.expense && isExpenseOnlyCategory(hint.expense)) return { type: "EXPENSE", certain: true };
  if (inVerb && !outVerb) return { type: "INCOME", certain: true };
  if (outVerb && !inVerb) return { type: "EXPENSE", certain: true };
  if (/\b(rent|kiraya|kiraaya|salary|wages|staff|fees?)\b/.test(lower)) {
    // "salary 15000 to Ramu" is paid out; "salary 50000" alone is the owner's own salary coming in.
    if (/\b(salary|fees?)\b/.test(lower) && !/\b(to|ko|staff|wages)\b/.test(lower)) return { type: "INCOME", certain: false };
    return { type: "EXPENSE", certain: false };
  }
  if (hint.expense && hint.expense !== "Stock & Raw Material") return { type: "EXPENSE", certain: false };
  if (hint.income) return { type: "INCOME", certain: false };
  return { type: null, certain: false };
}

/** Whether the message is an income / expense entry this module should take, rather than a sale, purchase, receipt or payment. */
/** Everyday words for money coming in that are not a formal receipt or sale entry. */
const CASUAL_IN = /\b(mile|mila|mili|galle|galla|kamai)\b|\b(galle|galla|counter|cash box|cashbox|till)\b[^]*\b(aaye|aaya|aayi|aai)\b|\bne\b[^]*\b(diye|diya|di|bheje|bheja)\b/i;
const CASUAL_SALE = /\b(maal|saman|samaan|saman|goods|cheez|cheezein)\b[^]*\b(becha|bechi|beche|bech diya|bech diye|bika|bike|biki|sold)\b|\b(becha|bechi|beche|bika|sold)\b[^]*\b(maal|saman|samaan|goods)\b/i;
/** Sale / purchase invoice wording that belongs to the invoice flow. */
const INVOICE_SHAPE = /\b(sale|sales|purchase|purchased|kharid|invoice|inv|gstin|receipt|payment)\b|%|\bgst\b|\b(to|from)\s+[a-z]/i;

export function isCasualIncome(text: string): boolean {
  const lower = text.toLowerCase();
  if (INVOICE_SHAPE.test(lower)) return false;
  // "Ramesh se 20000 aaye cheque no 004512 SBI": a written cheque / UTR / NEFT ref means money received, not a sale bill.
  if (/\bse\b[^]*\b(aaya|aaye|aayi|mila|mile)\b/.test(lower) && !INVOICE_SHAPE.test(lower) && !LEDGER_WORDS.test(lower) && /\b\d/.test(lower) && (referenceOf(text).reference || bankTypeOf(text))) return true;
  if (/\bse\b[^]*\b(aaya|aaye|aayi|mila|mile)\b/.test(lower) && !/\b(galle|galla)\b/.test(lower)) return false;
  return CASUAL_SALE.test(lower) || (CASUAL_IN.test(lower) && !/\b(gaya|gaye|gayi|kharcha|diya tha)\b/.test(lower) && !(/\b(diye|diya)\b/.test(lower) && !/\bne\b/.test(lower)));
}

function claimsEntry(text: string): boolean {
  const lower = text.toLowerCase();
  const explicit = EXPLICIT_INCOME.test(lower) || EXPLICIT_EXPENSE.test(lower);
  if (explicit) return true;
  if (isCasualIncome(text)) return true;
  if (LEDGER_WORDS.test(lower)) return false;
  const hint = categoryHint(lower);
  if (hint.expense === "Stock & Raw Material" && !hint.income) return false;
  if (/\bpayment\b/.test(lower) && !hint.expense && !hint.income) return false;
  return Boolean(hint.expense || hint.income);
}

function notesFrom(text: string): string {
  return text.replace(/\s+/g, " ").trim().slice(0, 200);
}

export function readEntry(text: string, now: Date, custom: { type: MoneyType; name: string }[] = [], force?: MoneyType): MoneyCommand | null {
  const amount = moneyAmount(text);
  if (!amount) return null;
  if (!force && !claimsEntry(text) && !custom.some((item) => (" " + text.toLowerCase() + " ").includes(" " + item.name.toLowerCase() + " "))) return null;
  const detected = moneyType(text);
  const customHit = custom.find((item) => (" " + text.toLowerCase() + " ").includes(" " + item.name.toLowerCase() + " "));
  const type: MoneyType = force ?? detected.type ?? customHit?.type ?? "EXPENSE";
  const suggestion = suggestCategory(text, type, custom.filter((item) => item.type === type).map((item) => item.name));
  return {
    kind: "entry",
    draft: {
      type,
      amount,
      category: suggestion.name,
      date: entryDate(text, now),
      mode: moneyMode(text) || "Cash",
      party: moneyParty(text),
      notes: notesFrom(text),
      ...fitDetails(moneyMode(text) || "Cash", readPaymentDetails(text)),
    },
    categoryGuessed: suggestion.guessed,
    typeCertain: Boolean(force) || detected.certain || (!detected.type && Boolean(customHit)),
  };
}

// ---------- reports ----------

function monthRange(year: number, month: number): { from: string; to: string } {
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return { from: iso(year, month, 1), to: iso(year, month, last) };
}

function shiftDays(date: string, days: number): string {
  const value = new Date(date + "T00:00:00Z");
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

export function dmy(date: string): string {
  const [year, month, day] = date.split("-");
  return day && month ? day + " " + (MONTH_NAMES[Number(month) - 1] ?? "").slice(0, 3) + (year ? " " + year : "") : date;
}

/** The period a question is about. Defaults to this month. */
export function readRange(text: string, now: Date): MoneyRange {
  const lower = text.toLowerCase();
  const today = indiaDate(now);
  const { year, month } = todayParts(now);
  // "1-15 dec", "16-31": days of one month.
  const days = daySpan(text, now);
  if (days) return days;
  const dates = findDates(text, now);
  if (dates.length >= 2) {
    const [a, b] = [dates[0]!, dates[1]!].sort();
    return { from: a, to: b, label: dmy(a) + " – " + dmy(b) };
  }
  if (dates.length === 1 && !/\b(se|from|since)\b/.test(lower)) return { from: dates[0]!, to: dates[0]!, label: dmy(dates[0]!) };
  if (dates.length === 1) return { from: dates[0]!, to: today, label: dmy(dates[0]!) + " – " + dmy(today) };
  if (/\b(aaj|today|abhi tak aaj)\b/.test(lower)) return { from: today, to: today, label: "Aaj (" + dmy(today) + ")" };
  if (/\b(kal|yesterday)\b/.test(lower)) {
    const day = shiftDays(today, -1);
    return { from: day, to: day, label: "Kal (" + dmy(day) + ")" };
  }
  const lastDays = lower.match(/\b(?:last|pichle|pichhle)\s+(\d{1,3})\s*(?:days|din)\b/);
  if (lastDays) {
    const days = Math.max(1, Math.min(366, Number(lastDays[1])));
    const from = shiftDays(today, -(days - 1));
    return { from, to: today, label: "Last " + days + " days" };
  }
  const weekday = (new Date(today + "T00:00:00Z").getUTCDay() + 6) % 7;
  if (/\b(last week|pichle hafte|pichhle hafte|pichla hafta|pichhla hafta|previous week)\b/.test(lower)) {
    const start = shiftDays(today, -weekday - 7);
    return { from: start, to: shiftDays(start, 6), label: "Pichla hafta (" + dmy(start) + " – " + dmy(shiftDays(start, 6)) + ")" };
  }
  if (/\b(week|hafte|hafta|weekly|saptah)\b/.test(lower)) {
    const start = shiftDays(today, -weekday);
    return { from: start, to: today, label: "Is hafte (" + dmy(start) + " – " + dmy(today) + ")" };
  }
  if (/\b(last month|pichle mahine|pichhle mahine|pichla mahina|pichhla mahina|previous month)\b/.test(lower)) {
    const prev = month === 1 ? { y: year - 1, m: 12 } : { y: year, m: month - 1 };
    return { ...monthRange(prev.y, prev.m), label: MONTH_NAMES[prev.m - 1] + " " + prev.y };
  }
  if (/\b(year|saal|sal|yearly|fy|financial year)\b/.test(lower)) {
    const startYear = month >= 4 ? year : year - 1;
    const last = /\b(last|pichle|pichhle|previous)\b/.test(lower);
    const fy = last ? startYear - 1 : startYear;
    return { from: iso(fy, 4, 1), to: last ? iso(fy + 1, 3, 31) : today, label: "FY " + fy + "-" + String(fy + 1).slice(2) };
  }
  if (/\b(all time|sab|saari|sabhi|total ever|shuru se)\b/.test(lower)) return { from: "2000-01-01", to: today, label: "Shuru se ab tak" };
  const named = lower.match(/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)(?:uary|ruary|ch|il|e|y|ust|tember|ober|ember)?\b(?:\s*(20\d{2}))?/);
  if (named && !/\bmay\b/.test(named[0]) || (named && named[2])) {
    const m = MONTHS.indexOf(named![1]!) + 1;
    const y = named![2] ? Number(named![2]) : m > month ? year - 1 : year;
    return { ...monthRange(y, m), label: MONTH_NAMES[m - 1] + " " + y };
  }
  return { ...monthRange(year, month), label: MONTH_NAMES[month - 1] + " " + year };
}

const QUERY_WORDS = /\b(summary|hisab|hisaab|kharcha|kharche|kharch|kharchaa|expenses?|income|aamdani|amdani|kamai|kamaai|profit|loss|munafa|munaafa|nuksan|nuksaan|balance|bachat|savings?|net|top|category ?wise|breakdown|vs|versus|kitna|kitni|kitne|report)\b/i;
const OTHER_REPORTS = /\b(sale|sales|bikri|purchase|purchases|kharid|khareed|outstanding|udhar|udhaar|baki|baaki|gst|gstr|statement|passbook|ledger|invoice|pdf|party|parties)\b/i;

export function readQuery(text: string, now: Date): MoneyCommand | null {
  const lower = text.toLowerCase().trim();
  if (!QUERY_WORDS.test(lower) || OTHER_REPORTS.test(lower)) return null;
  const withoutTop = lower.replace(/\btop\s*\d{1,2}\b/g, " ").replace(daySpan(text, now) ? /\b\d{1,2}(?:st|nd|rd|th)?\s*(?:-|–|to|se)\s*\d{1,2}(?:st|nd|rd|th)?\b/g : /$^/g, " ");
  const amount = moneyAmount(withoutTop.replace(/\b(last|pichle|pichhle)\s+\d{1,3}\s*(days|din)\b/g, " "));
  if (amount && !findDates(text, now).length) return null;
  const hasIncome = /\b(income|aamdani|amdani|kamai|kamaai)\b/.test(lower);
  const hasExpense = /\b(kharcha|kharche|kharch|kharchaa|expenses?)\b/.test(lower);
  const both = (hasIncome && hasExpense) || /\b(vs|versus|profit|loss|munafa|munaafa|nuksan|nuksaan|balance|bachat|savings?|net)\b/.test(lower);
  let view: MoneyView;
  let type: MoneyType | null = null;
  if (/\btop\b|\bsabse (zyada|jyada|bada|bade)\b|\bbiggest\b|\blargest\b/.test(lower)) {
    view = "top";
    type = hasIncome && !hasExpense ? "INCOME" : "EXPENSE";
  } else if (both) {
    view = "vs";
  } else if (/\bcategory|categories|breakdown|head ?wise|kis cheez|kahan\b/.test(lower)) {
    view = "categories";
    type = hasIncome && !hasExpense ? "INCOME" : hasExpense && !hasIncome ? "EXPENSE" : null;
  } else if (/\b(list|entries|entry|detail|details)\b/.test(lower)) {
    view = "list";
    type = hasIncome && !hasExpense ? "INCOME" : hasExpense && !hasIncome ? "EXPENSE" : null;
  } else if (hasIncome || hasExpense) {
    view = "type";
    type = hasIncome ? "INCOME" : "EXPENSE";
  } else if (/\b(summary|hisab|hisaab|report)\b/.test(lower)) {
    view = "summary";
  } else {
    return null;
  }
  return { kind: "query", view, type, range: readRange(text, now) };
}

// ---------- commands and edits ----------

const UNDO = /^\s*(undo|undo last|undo karo|delete last|delete last entry|remove last|remove last entry|last entry (delete|hatao|hata do|mitao|cancel|undo|remove)( karo| kar do)?|pichli entry (delete|hatao|hata do|mitao|cancel|undo)( karo| kar do)?|last wali (delete|hatao|hata do)|galat entry hatao)\s*[.!]*\s*$/i;
const SHOW_LAST = /^\s*(last entry|pichli entry|last wali entry|aakhri entry|last entry dikhao|pichli entry dikhao|show last( entry)?)\s*[?.!]*\s*$/i;
const EDIT_LAST = /^\s*(?:edit|change|update|badlo|badal do|sudharo|correct)?\s*(?:last|pichli|aakhri)\s*(?:wali\s*)?(?:entry)?\s*(?:me|mein|ka|ki|ke)?\s*[:\-]?\s*(.+)$/i;

/** Field changes in a reply such as "category Travel", "amount 450", "upi", "kal", "income hai", "party Ramesh". */
export function readEdits(text: string, now: Date, known: string[] = []): Partial<MoneyDraft> {
  let value = text.trim();
  const changes: Partial<MoneyDraft> = {};
  // Payment details: "utr 1234", "cheque 4512", "bank SBI", "neft ref N123". Taken out before the rest is read,
  // so the reference number is not mistaken for the amount.
  const detail = readPaymentDetails(value);
  const refFound = referenceOf(value);
  if (refFound.reference) {
    changes.reference = refFound.reference;
    value = withoutReference(value).replace(/\s+/g, " ").trim();
  }
  if (detail.bankName) changes.bankName = detail.bankName;
  const labelType = bankTypeOf(refFound.label || "");
  if (labelType) changes.bankType = labelType;
  else if (detail.bankType && /^(cheque|neft|rtgs|imps)$/i.test(detail.bankType)) changes.bankType = detail.bankType;
  if (/^(utr|txn|transaction)/i.test(refFound.label.trim())) changes.mode = "UPI";
  else if (changes.reference || changes.bankName || changes.bankType) changes.mode = labelType || changes.bankType || changes.bankName ? "Bank" : undefined as never;
  if (changes.mode === undefined) delete changes.mode;
  const lower = value.toLowerCase();
  if (!value) return changes;
  const category = value.match(/\b(?:category|cat|head|catagory|categry)\s*(?:is|hai|:|-|=|to|me|mein)?\s*([^,;\n]+?)(?:\s+(?:hai|karo|kar do|rakho|daalo))?\s*$/i)
    ?? value.match(/\b(?:category|cat|head)\s*(?:is|:|-|=|to)?\s*([^,;\n]+?)(?=\s*(?:,|;|\bamount\b|\bdate\b|\bmode\b|$))/i);
  if (category?.[1]) {
    const name = category[1].replace(/\b(me|mein|daalo|karo|kar do|hai)\b/gi, "").trim();
    changes.category = matchCategory(name, known) || cleanCategoryName(name);
  }
  const amountText = value.match(/\b(?:amount|amt|rs|₹|rupees?|paise|paisa)\s*(?:is|hai|:|-|=|to)?\s*([\d,.]+(?:\s*(?:k|lac|lakh|l|hazar|thousand)\b)?)/i);
  const corrected = !amountText && !/\b(party|naam|name|category|cat)\b/i.test(value) ? value.match(/^(?:nahi|nahin|nhi|not)?\s*(?:rs\.?|₹)?\s*([\d,]+(?:\.\d+)?)\s*(?:rs|rupaye|rupees)?\s*(?:hai|tha|thi|the|hoga|karo|kar do)?\s*$/i) : null;
  if (amountText?.[1]) {
    const amount = moneyAmount(amountText[1]);
    if (amount) changes.amount = amount;
  } else if (corrected?.[1]) {
    const amount = moneyAmount(corrected[1]);
    if (amount) changes.amount = amount;
  } else if (/^\s*(?:rs\.?|₹)?\s*[\d,]+(?:\.\d+)?\s*(?:k|lac|lakh|hazar)?\s*(?:hai|tha|thi|karo|kar do)?\s*$/i.test(value)) {
    const amount = moneyAmount(value);
    if (amount) changes.amount = amount;
  }
  const partyFix = value.match(/^(?:party|naam|name)?\s*(?:[A-Za-z][A-Za-z .&'-]*?\s+)?(?:nahi|nahin|nhi|not)\s+([A-Za-z][A-Za-z .&'-]{1,60}?)(?:\s+(?:hai|hain|tha|karo|likho))?\s*$/i);
  const party = value.match(/\b(?:party|naam|name|to|from)\s*(?:is|hai|:|-|=)?\s+([A-Za-z][A-Za-z .&'-]{1,60})$/i);
  if (partyFix?.[1] && /\b(party|naam|name)\b/i.test(value) && !category) changes.party = partyFix[1].trim();
  else if (party?.[1] && !category) changes.party = party[1].replace(/\s+(hai|hain)$/i, "").trim();
  const note = value.match(/\b(?:note|notes|remark|remarks|detail)\s*(?:is|hai|:|-|=)?\s*(.+)$/i);
  if (note?.[1]) changes.notes = note[1].trim().slice(0, 200);
  if (!category && !note) {
    const mode = moneyMode(lower);
    if (mode) changes.mode = mode;
    if (/\b(income|aamdani|amdani|kamai)\b/.test(lower) && !/\bexpense|kharcha\b/.test(lower)) changes.type = "INCOME";
    else if (/\b(expense|kharcha|kharch|kharche)\b/.test(lower)) changes.type = "EXPENSE";
    const dated = /\b(date|tarikh|tareekh|aaj|kal|parso|today|yesterday)\b/.test(lower) || findDates(value, now).length > 0;
    if (dated) {
      const date = findDates(value, now)[0] || resolveDate(value, now);
      if (date) changes.date = date;
    }
  }
  return changes;
}

/** Applies edits; switching income/expense moves a category that does not fit to the other side's default. */
export function applyEdits(draft: MoneyDraft, changes: Partial<MoneyDraft>, custom: { type: MoneyType; name: string }[] = []): MoneyDraft {
  const next = { ...draft, ...changes };
  // A detail implies its mode ("utr 1234" is UPI, "cheque 4512" is Bank) unless the reply names a mode itself.
  if (!changes.mode && (changes.bankName || changes.bankType) && next.mode !== "Bank") next.mode = "Bank";
  if (changes.mode && changes.mode !== draft.mode && !changes.reference) {
    next.reference = "";
    next.bankName = changes.mode === "Bank" ? next.bankName : "";
    next.bankType = changes.mode === "Bank" ? next.bankType : "";
  }
  Object.assign(next, fitDetails(next.mode, next));
  if (changes.type && changes.type !== draft.type && !changes.category) {
    const suggestion = suggestCategory(draft.notes, changes.type, custom.filter((item) => item.type === changes.type).map((item) => item.name));
    next.category = suggestion.name;
  }
  if (next.category === OTHER.INCOME && next.type === "EXPENSE") next.category = OTHER.EXPENSE;
  if (next.category === OTHER.EXPENSE && next.type === "INCOME") next.category = OTHER.INCOME;
  return next;
}

/**
 * What an income / expense message means, or null when it belongs to the rest of the bot
 * (sales, purchases, receipts, payments, parties, other reports).
 */
export function readMoneyCommand(text: string, now: Date, custom: { type: MoneyType; name: string }[] = []): MoneyCommand | null {
  const value = text.trim();
  if (!value || value.length > 400) return null;
  if (UNDO.test(value)) return { kind: "undo" };
  if (SHOW_LAST.test(value)) return { kind: "last" };
  if (/^\s*(categories|category|category list|categories list|list categories|category dikhao|categories dikhao|kharcha categories|income categories|expense categories)\s*[?.!]*\s*$/i.test(value)) return { kind: "categories" };
  const add = value.match(/^\s*(?:(income|expense|kharcha|aamdani)\s+)?(?:(?:new|add|nayi|naya)\s+(?:(income|expense|kharcha|aamdani)\s+)?category\s*:?\s+(.+?)|category\s+(?:add|jodo|banao|new|create)\s*:?\s+(.+?))(?:\s+(income|expense|kharcha|aamdani)(?:\s+me|\s+mein)?)?\s*$/i);
  if (add && (add[3] || add[4])) {
    const side = (add[1] || add[2] || add[5] || "").toLowerCase();
    const name = cleanCategoryName(add[3] || add[4] || "");
    if (name.length >= 2) return { kind: "add_category", type: side === "income" || side === "aamdani" ? "INCOME" : "EXPENSE", name };
  }
  const edit = value.match(EDIT_LAST);
  if (edit?.[1] && /^\s*(?:edit|change|update|badlo|badal do|sudharo|correct)?\s*(?:last|pichli|aakhri)\b/i.test(value)) {
    const changes = readEdits(edit[1], now, custom.map((item) => item.name));
    if (Object.keys(changes).length) return { kind: "edit_last", changes };
  }
  const query = readQuery(value, now);
  if (query) return query;
  return readEntry(value, now, custom);
}
