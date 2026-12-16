// Pure helpers for books pulled from Tally: group categories, Dr/Cr text, and WhatsApp questions.

export type GroupRef = { name: string; parent: string };
export type BookLedger = { name: string; parent: string; category: string; closing: number; opening?: number };

/** Groups worth naming in reports. A ledger is filed under the nearest one of these up its parent chain. */
export const KEY_GROUPS = [
  "Sundry Debtors",
  "Sundry Creditors",
  "Bank Accounts",
  "Bank OD A/c",
  "Cash-in-Hand",
  "Duties & Taxes",
  "Sales Accounts",
  "Purchase Accounts",
  "Direct Expenses",
  "Indirect Expenses",
  "Direct Incomes",
  "Indirect Incomes",
  "Capital Account",
  "Loans (Liability)",
  "Fixed Assets",
  "Stock-in-Hand",
];

const KEY_LOWER = new Map(KEY_GROUPS.map((name) => [name.toLowerCase(), name]));

function isRoot(parent: string): boolean {
  const value = parent.trim().toLowerCase();
  return !value || value === "primary";
}

/** The nearest key group up the chain, else the top-level group. */
export function categoryOf(parent: string, groups: GroupRef[]): string {
  const byName = new Map(groups.map((group) => [group.name.toLowerCase(), group]));
  let current = parent.trim();
  let top = current;
  for (let i = 0; i < 20 && current; i += 1) {
    const key = KEY_LOWER.get(current.toLowerCase());
    if (key) {
      return key;
    }
    top = current;
    const group = byName.get(current.toLowerCase());
    if (!group || isRoot(group.parent) || group.parent.toLowerCase() === current.toLowerCase()) {
      break;
    }
    current = group.parent.trim();
  }
  return top;
}

const INR = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 2, minimumFractionDigits: 0 });

export function inrText(value: number): string {
  return "₹" + INR.format(Math.abs(Math.round(value * 100) / 100));
}

/** Tally exports a debit balance as negative and a credit balance as positive. */
export function drCr(value: number): string {
  if (Math.abs(value) < 0.005) {
    return "₹0";
  }
  return inrText(value) + (value < 0 ? " Dr" : " Cr");
}

function normalize(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9\u0900-\u097f]+/g, " ").replace(/\s+/g, " ").trim();
}

/** Best ledgers for a typed name: exact, then starts-with, then all words present. */
export function findLedgers<T extends { name: string }>(wanted: string, ledgers: T[], limit = 5): T[] {
  const query = normalize(wanted);
  if (!query) {
    return [];
  }
  const words = query.split(" ");
  const scored = ledgers.flatMap((ledger) => {
    const name = normalize(ledger.name);
    let score = 0;
    if (name === query) score = 100;
    else if (name.startsWith(query)) score = 80;
    else if (words.every((word) => name.split(" ").some((part) => part.startsWith(word)))) score = 60;
    else if (name.includes(query)) score = 50;
    return score > 0 ? [{ ledger, score: score - name.length / 1000 }] : [];
  });
  scored.sort((a, b) => b.score - a.score);
  if (scored[0] && scored[0].score >= 99) {
    return [scored[0].ledger];
  }
  return scored.slice(0, limit).map((item) => item.ledger);
}

export type TallyQuestion =
  | { kind: "help" }
  | { kind: "balance"; name: string }
  | { kind: "outstanding"; side: "receivable" | "payable" | "both" }
  | { kind: "cash" }
  | { kind: "bank" }
  | { kind: "stock"; name: string };

const FILLER = new Set([
  "tally", "me", "mein", "mai", "main", "se", "ka", "ki", "ke", "ko", "kitna", "kitni", "kitne", "hai", "he", "h", "balance", "bal",
  "batao", "bata", "bataiye", "dikhao", "check", "kya", "ledger", "account", "a", "c", "ac", "khata", "khate", "please", "pls", "plz",
  "abhi", "current", "closing", "total", "show", "what", "is", "the", "of", "in", "hisab", "hisaab", "detail", "details",
]);

/** Reads a WhatsApp question about Tally books. Only messages that say "tally" are read, so other flows keep working. */
export function readTallyQuestion(text: string): TallyQuestion | null {
  const plain = normalize(text);
  if (!/\btally\b/.test(plain)) {
    return null;
  }
  const words = plain.split(" ");
  const has = (pattern: RegExp) => words.some((word) => pattern.test(word));
  if (has(/^(outstanding|baki|baaki|bakaya|udhaar|udhar|udhari|due|dues|receivable|receivables|payable|payables|lena|dena|lene|dene|pending)$/)) {
    const receivable = has(/^(lena|lene|receivable|receivables|debtors?)$/);
    const payable = has(/^(dena|dene|payable|payables|creditors?)$/);
    return { kind: "outstanding", side: receivable && !payable ? "receivable" : payable && !receivable ? "payable" : "both" };
  }
  if (has(/^(debtors?)$/)) return { kind: "outstanding", side: "receivable" };
  if (has(/^(creditors?)$/)) return { kind: "outstanding", side: "payable" };
  const rest = words.filter((word) => !FILLER.has(word));
  if (has(/^(stock|maal|inventory)$/)) {
    return { kind: "stock", name: rest.filter((word) => !/^(stock|maal|inventory|bacha|bache|kitna)$/.test(word)).join(" ") };
  }
  if (rest.length === 1 && /^(cash|nakad|nagad|rokad)$/.test(rest[0] ?? "")) return { kind: "cash" };
  if (rest.length === 1 && /^(bank|banks)$/.test(rest[0] ?? "")) return { kind: "bank" };
  if (rest.length === 0) return { kind: "help" };
  return { kind: "balance", name: rest.join(" ") };
}

export const TALLY_HELP = [
  "Tally se jo poochna ho, message me *tally* likho:",
  "• tally Ramesh ka balance",
  "• tally outstanding (lena / dena)",
  "• tally cash / tally bank",
  "• tally stock cement",
].join("\n");

export function outstandingText(ledgers: BookLedger[], side: "receivable" | "payable" | "both", top = 10): string {
  const parts: string[] = [];
  if (side !== "payable") {
    const debtors = ledgers.filter((l) => l.category === "Sundry Debtors" && l.closing < -0.005).sort((a, b) => a.closing - b.closing);
    const total = debtors.reduce((sum, l) => sum + l.closing, 0);
    parts.push("*Lena hai (Debtors): " + inrText(total) + "*" + (debtors.length ? "\n" + debtors.slice(0, top).map((l) => "• " + l.name + ": " + inrText(l.closing)).join("\n") : "\nKoi baki nahi.") + (debtors.length > top ? "\n…aur " + (debtors.length - top) + " party" : ""));
  }
  if (side !== "receivable") {
    const creditors = ledgers.filter((l) => l.category === "Sundry Creditors" && l.closing > 0.005).sort((a, b) => b.closing - a.closing);
    const total = creditors.reduce((sum, l) => sum + l.closing, 0);
    parts.push("*Dena hai (Creditors): " + inrText(total) + "*" + (creditors.length ? "\n" + creditors.slice(0, top).map((l) => "• " + l.name + ": " + inrText(l.closing)).join("\n") : "\nKoi baki nahi.") + (creditors.length > top ? "\n…aur " + (creditors.length - top) + " party" : ""));
  }
  return parts.join("\n\n");
}

export function balanceLine(ledger: BookLedger): string {
  const meaning = ledger.category === "Sundry Debtors" && ledger.closing < 0 ? " (inse lena hai)"
    : ledger.category === "Sundry Creditors" && ledger.closing > 0 ? " (inko dena hai)" : "";
  return "*" + ledger.name + "*: " + drCr(ledger.closing) + meaning + (ledger.category ? "\n_" + ledger.category + "_" : "");
}

/** "20260415" -> "15 Apr 2026" */
export function tallyDateText(date: string): string {
  if (!/^\d{8}$/.test(date)) return date;
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  return Number(date.slice(6, 8)) + " " + months[Number(date.slice(4, 6)) - 1] + " " + date.slice(0, 4);
}
