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

export const HELP_TEXT = [
  "Namaste! Main aapka Taxone Books accounting assistant hoon. Entries aise bhejo:",
  "",
  "• Sale: Ramesh Traders ko 10000 ka maal becha 18% GST udhaar",
  "• Purchase: ABC Suppliers se 5000 ka maal kharida bill 1042 12% GST",
  "• Receipt: Ramesh ne 5k UPI se diye (bill-wise FIFO adjust)",
  "• Payment: ABC Suppliers ko 8000 NEFT kiya · Bijli bill 2400 cash",
  "• Contra: Bank se 10000 nikale · Cash 20000 HDFC bank me jama kiya",
  "• Credit / Debit Note: Ramesh ne 2000 ka maal wapas kiya credit note",
  "• Party add: client add Mohan Stores 9876543210 GSTIN 23ABCDE1234F1Z5",
  "• Reports: aaj ka hisab (Day Book) · cash kitna hai · bank balance · Ramesh ka kitna baki hai",
  "• More reports: kisse kitna lena hai · kisko kitna dena hai · profit kitna hua · balance sheet · GST kitna bharna hai",
  "• Extras: aaj ka summary · Ramesh ko payment reminder bhejo · last entry cancel karo · pdf bhejo",
  "",
  "Koi bhi entry aapke 'haan' bolne ke baad hi save hogi. Chalti entry rokni ho to cancel likho.",
].join("\n");

export const UNCLEAR_TEXT = [
  "Maaf kijiye, yeh samajh nahi aaya, isliye kuch save nahi kiya.",
  "Entry aise bhejo: sale to Ramesh Traders rs 11800 inv 101 18% cash",
  "Saare tarike dekhne ke liye help likho.",
].join("\n");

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

const PARTY_PREFIX = /^\s*(?:(?:client|party|customer|supplier)\s+(?:add|jodo|banao)|add\s+(?:client|party|customer|supplier)|(?:naya|nayi|new)\s+(?:client|party|customer|supplier))\b[\s:,\-]*/i;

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
