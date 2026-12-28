import { checkGstin } from "@/lib/identity";
import { parseIndianDate, parseIndianNumber } from "@/lib/excel/extract";
import { normalizePhone } from "@/lib/phone";

export type CustomerIntent =
  | { kind: "help" }
  | { kind: "greeting" }
  | { kind: "cancel" }
  | { kind: "party"; party: PartyDetails }
  | { kind: "ledger"; entry: LedgerEntry }
  | { kind: "other" };

export type PartyDetails = {
  name: string;
  gstin: string;
  phone: string;
  email: string;
};

export type LedgerEntry = {
  kind: "PAYMENT" | "RECEIPT";
  party: string;
  amount: string;
  mode: "Cash" | "Bank" | "";
  date: string;
};

const GSTIN_PATTERN = /\b\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]\b/i;
const DATE_PATTERN = /\b(\d{1,2}[\/\-.]\d{1,2}[\/\-.]\d{2,4})\b/;

import { BOT_HELP_INTRO, BOT_SAVE_PROMPT, BOT_UNSURE, botBullets, botMessage } from "@/lib/whatsapp/bot-messages";

export const HELP_TEXT = botMessage(
  BOT_HELP_INTRO,
  botBullets("*Voucher entries:*", [
    "Sale: Ramesh Traders ko 10000 ka maal becha 18% GST udhaar",
    "Purchase: ABC se 5000 ka maal bill 1042 12% GST",
    "Receipt / Payment: Ramesh ne 5k UPI · ABC ko 8000 NEFT",
    "Contra: bank se cash nikala · cash bank me jama",
    "Credit / Debit note: maal wapas / allowance",
  ]),
  botBullets("*Kharcha / income:*", [
    "chai 50 · petrol 500 · salary 15000",
    "maal becha 2000 (income tracker — agar on ho)",
  ]),
  botBullets("*Stock:*", [
    "item add Cement 250 rs 100 bag · stock list · low stock",
  ]),
  botBullets("*Reports:*", [
    "cash balance · receivables · payables · aaj ka hisab · profit",
  ]),
  BOT_SAVE_PROMPT.replace("*✅ Save:* haan likhiye", "*✅ Save:* koi bhi entry *haan* ke baad hi save hogi"),
);

export const UNCLEAR_TEXT = BOT_UNSURE;

export function todayInIndia(now: Date = new Date()): string {
  return new Date(now.getTime() + 330 * 60 * 1000).toISOString().slice(0, 10);
}

export function classifyCustomerText(text: string, now: Date = new Date()): CustomerIntent {
  const value = text.trim();
  const lower = value.toLowerCase();
  if (/^(help|madad|menu|commands?|\?|kaise|how)\b/.test(lower) || lower === "h") {
    return { kind: "help" };
  }
  if (/^(cancel|ruko|ruk|band karo|stop)$/.test(lower)) {
    return { kind: "cancel" };
  }
  if (/^(hi+|hello|hey|hlo|helo|namaste|namaskar|ram ram|jai shree ram|good (morning|afternoon|evening)|gm)\b[\s!.]*$/i.test(lower)) {
    return { kind: "greeting" };
  }
  const party = parsePartyCommand(value);
  if (party) {
    return { kind: "party", party };
  }
  const ledger = parseLedgerEntry(value, now);
  if (ledger) {
    return { kind: "ledger", entry: ledger };
  }
  return { kind: "other" };
}

// "supplier add karo X", "customer jod do X", "party banao X", "add client X", "naya customer X".
const PARTY_PREFIX = /^\s*(?:(?:client|party|customer|supplier)\s+(?:add(?:\s+kar(?:o|\s+do|\s+dijiye|na\s+hai)?)?|jod(?:o|\s+do|\s+dijiye)|bana(?:o|\s+do))|add\s+(?:client|party|customer|supplier)|(?:naya|nayi|new)\s+(?:client|party|customer|supplier))\b[\s:,\-]*/i;

export function parsePartyCommand(text: string): PartyDetails | null {
  const prefix = text.match(PARTY_PREFIX);
  if (!prefix) {
    return null;
  }
  let rest = text.slice(prefix[0].length);
  let gstin = "";
  const gst = rest.match(GSTIN_PATTERN);
  if (gst && checkGstin(gst[0].toUpperCase()).ok) {
    gstin = gst[0].toUpperCase();
    rest = rest.replace(gst[0], " ");
  }
  if (/\bunregistered\b/i.test(rest)) {
    rest = rest.replace(/\bunregistered\b/i, " ");
  }
  let email = "";
  const mail = rest.match(/[\w.+-]+@[\w-]+\.[\w.]+/);
  if (mail) {
    email = mail[0].toLowerCase();
    rest = rest.replace(mail[0], " ");
  }
  let phone = "";
  const digits = rest.match(/\+?\d[\d\s-]{8,16}\d/);
  if (digits) {
    const normalized = normalizePhone(digits[0]);
    if (normalized) {
      phone = normalized;
      rest = rest.replace(digits[0], " ");
    }
  }
  const name = rest
    .replace(/\b(gstin|gst|gst no|phone|mobile|mob|number|no|email|mail|name|naam)\b\s*[:\-]?/gi, " ")
    .replace(/[,;:|]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80);
  return { name, gstin, phone, email };
}

export function parseLedgerEntry(text: string, now: Date = new Date()): LedgerEntry | null {
  const value = text.trim();
  let kind: LedgerEntry["kind"] | null = null;
  if (/^(payment|paid|pay|bhugtan|bheja|diya)\b/i.test(value)) {
    kind = "PAYMENT";
  } else if (/^(receipt|received|receive|mila|aaya|jama|prapt)\b/i.test(value)) {
    kind = "RECEIPT";
  }
  if (!kind) {
    return null;
  }
  let rest = value.replace(/^\S+\s*/, " ");
  let date = "";
  const dated = rest.match(DATE_PATTERN);
  if (dated?.[1]) {
    date = parseIndianDate(dated[1]);
    rest = rest.replace(dated[1], " ");
  }
  let amount = "";
  const money = rest.match(/(?:rs\.?|inr|₹)\s*([0-9,]+(?:\.\d{1,2})?)/i) ?? rest.match(/\b([0-9][0-9,]*(?:\.\d{1,2})?)\b/);
  if (money?.[1]) {
    amount = parseIndianNumber(money[1]);
    rest = rest.replace(money[0], " ");
  }
  let mode: LedgerEntry["mode"] = "";
  if (/\bcash|nakad\b/i.test(rest)) {
    mode = "Cash";
  } else if (/\b(bank|upi|neft|imps|rtgs|cheque|check|gpay|phonepe|paytm)\b/i.test(rest)) {
    mode = "Bank";
  }
  const named = rest.match(/\b(?:to|from|ko|se|party)\s+([A-Za-z][A-Za-z0-9 .&'-]*?)(?=\s+(?:by|via|through|in|cash|nakad|bank|upi|neft|imps|rtgs|cheque|check|gpay|phonepe|paytm|on|dated|rs|inr)\b|\s*$)/i);
  const party = named?.[1]?.trim().slice(0, 80) ?? "";
  return { kind, party, amount: amount && Number(amount) > 0 ? amount : "", mode, date: date || todayInIndia(now) };
}
