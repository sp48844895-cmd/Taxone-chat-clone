/** Pure helpers for WhatsApp books questions: which party is asked about, date-wise entry lists and party hisab. */

import { balanceLabel, buildLedger, partyKey, summarizeParties, type LedgerVoucher } from "./party-ledger";
import { partyTokens } from "./party-match";
import { inPeriod, periodDate, type Period } from "./period";

/** Words that many firm names share, so they do not tell one party from another. */
const GENERIC = new Set([
  "enterprises", "traders", "industries", "agencies", "stores", "company", "sons", "brothers", "corporation", "international",
  "group", "associates", "solutions", "services", "works", "and", "party", "customer", "supplier",
]);

const ASK_WORDS = "details?|detail|vivran|hisab|hisaab|khata|khaata|ledger|statement|history|entries|transactions|lena dena|len den|len-den";
const TAIL_WORDS = new Set([
  "dikhao", "dikhaiye", "dikha", "batao", "bataiye", "bata", "bhejo", "bhejiye", "bhej", "do", "dijiye", "please", "pls", "plz", "show", "send", "me", "chahiye",
  "sirf", "only", "wali", "wale", "ka", "ki", "ke", "all", "full", "poori", "puri", "sari", "saari", "sab", "mujhe", "hai", "kya", "the", "of", "for",
  "se", "tak", "to", "aaj", "kal", "parso", "today", "yesterday", "this", "last", "is", "pichle", "pichhle", "mahine", "hafte", "month", "week",
]);
const MONTH = /^(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?$/i;

const num = (value: unknown) => Number(String(value ?? "").replace(/[,₹\s]/g, "")) || 0;
export const rupees = (value: number) => "₹" + Math.abs(value).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const dm = (iso: string) => {
  const [y, m, d] = iso.split("-");
  return y && m && d ? d + "-" + m + "-" + y : iso;
};
export const KIND_LABEL: Record<string, string> = { SALES: "Sale", PURCHASE: "Purchase", RECEIPT: "Receipt", PAYMENT: "Payment", CONTRA: "Contra" };

function trimName(words: string[]): string {
  const kept = words.filter(Boolean);
  const drop = (word: string) => TAIL_WORDS.has(word.toLowerCase()) || MONTH.test(word) || /^\d/.test(word) || /^[-–]$/.test(word);
  while (kept.length && drop(kept[kept.length - 1]!)) kept.pop();
  while (kept.length && drop(kept[0]!)) kept.shift();
  return kept.join(" ").replace(/[?.!,]+$/, "").trim();
}

/**
 * The party name in a details question: "Details of XYZ Enterprises", "XYZ ki details", "Ramesh ka hisab dikhao",
 * "ledger Ayush Traders 1-15 dec". Empty when the message is not shaped like one.
 */
export function askedPartyName(text: string): string {
  const value = text.trim().replace(/\s+/g, " ");
  const after = value.match(new RegExp("\\b(?:" + ASK_WORDS + ")\\s+(?:of|for|ka|ki|ke|:|-)?\\s*([A-Za-z][\\w .&'/-]{1,80})$", "i"));
  if (after?.[1]) {
    const name = trimName(after[1].split(" "));
    if (name.length >= 2) return name;
  }
  const before = value.match(new RegExp("^(?:mujhe\\s+|please\\s+|pls\\s+)?([A-Za-z][\\w .&'/-]{1,80}?)\\s+(?:ka|ki|ke)\\s+(?:poori\\s+|puri\\s+|sari\\s+|saari\\s+|sab\\s+|full\\s+)?(?:" + ASK_WORDS + ")\\b", "i"));
  if (before?.[1]) {
    const name = trimName(before[1].split(" "));
    if (name.length >= 2) return name;
  }
  return "";
}

export function asksDetails(text: string): boolean {
  return new RegExp("\\b(?:" + ASK_WORDS + ")\\b", "i").test(text);
}

export type PartyHit = { kind: "one"; name: string } | { kind: "many"; names: string[] } | { kind: "none" };

/**
 * Which of the customer's parties a message is about. A full name always matches; when the customer asked for
 * details (loose), the distinctive words are enough, so "details of XYZ" finds "XYZ Enterprises".
 */
export function findParty(text: string, names: string[], loose: boolean): PartyHit {
  const words = new Set(partyTokens(text));
  const unique = [...new Map(names.map((name) => [partyKey(name), name])).values()];
  const full = unique.filter((name) => {
    const tokens = partyTokens(name).filter((token) => token.length >= 2);
    return tokens.length > 0 && tokens.every((token) => words.has(token));
  });
  if (full.length) {
    const best = Math.max(...full.map((name) => partyTokens(name).length));
    const top = full.filter((name) => partyTokens(name).length === best);
    return top.length === 1 ? { kind: "one", name: top[0]! } : { kind: "many", names: top };
  }
  if (!loose) return { kind: "none" };
  const asked = askedPartyName(text);
  const askedTokens = partyTokens(asked).filter((token) => !GENERIC.has(token));
  if (!askedTokens.length) return { kind: "none" };
  const close = unique.filter((name) => {
    const tokens = partyTokens(name).filter((token) => token.length >= 2);
    const distinct = tokens.filter((token) => !GENERIC.has(token));
    const need = distinct.length ? distinct : tokens;
    // Every distinctive word of the party is in the question, or every word asked is in the party name.
    return (need.length > 0 && need.every((token) => words.has(token))) || askedTokens.every((token) => tokens.includes(token));
  });
  if (close.length === 1) return { kind: "one", name: close[0]! };
  if (close.length > 1) return { kind: "many", names: close.slice(0, 8) };
  return { kind: "none" };
}

/** Rows of exactly this party, the same rule the Parties page uses. */
export function partyRows<T extends { partyLedger: string }>(rows: T[], name: string): T[] {
  const key = partyKey(name);
  return rows.filter((row) => partyKey(row.partyLedger) === key);
}

/** One party's hisab: opening balance, the entries in the period with running balance, totals and closing. */
export function partyHisabText(name: string, vouchers: LedgerVoucher[], period: Period | null, limit = 40): string {
  const ledger = buildLedger(vouchers);
  const before = period ? ledger.rows.filter((row) => row.date < period.from) : [];
  const shown = ledger.rows.filter((row) => inPeriod(row.date, period));
  const opening = before.length ? before[before.length - 1]!.balance : 0;
  const closingRow = period ? ledger.rows.filter((row) => row.date <= period.to) : ledger.rows;
  const closing = closingRow.length ? closingRow[closingRow.length - 1]!.balance : 0;
  const drcr = (value: number) => rupees(value) + (value < -0.004 ? " Cr" : value > 0.004 ? " Dr" : "");
  const lines = ["*" + name + " ka hisab*" + (period ? " (" + period.label + ")" : "")];
  if (period) lines.push("Opening balance: " + drcr(opening));
  const list = shown.length > limit ? shown.slice(-limit) : shown;
  if (shown.length > limit) lines.push("(Aakhri " + limit + " entries; poori list Parties page / PDF me)");
  for (const row of list) {
    lines.push("• " + dm(row.date) + " " + (KIND_LABEL[row.kind] ?? row.kind) + " " + row.number + ": " + rupees(row.debit || row.credit) + " (bal " + drcr(row.balance) + ")");
  }
  if (shown.length === 0) lines.push(period ? "Is period me is party ki koi entry nahi hai." : "Is party ki koi entry nahi hai.");
  const inRange = vouchers.filter((voucher) => inPeriod(voucher.voucherDate, period));
  const summary = summarizeParties([{ id: "", name, gstin: "", phone: "", email: "" }], inRange)[0]!;
  lines.push("Sale " + rupees(summary.sales) + " · Purchase " + rupees(summary.purchases) + " · Receipt " + rupees(summary.receipts) + " · Payment " + rupees(summary.payments) + " · Entries " + summary.entries);
  const label = balanceLabel(closing);
  const asOf = period ? " (" + periodDate(period.to) + " tak)" : "";
  lines.push(label === "Settled" ? "Balance" + asOf + ": settled (koi lena-dena nahi)" : (label === "Lena hai" ? "Lena hai" : "Dena hai") + asOf + ": " + rupees(closing));
  return lines.join("\n");
}

export type MoneyLine = { type: "INCOME" | "EXPENSE"; amount: number; category: string; entryDate: string; party: string; mode: string };

/** Every entry in the period, date by date: bills, receipts, payments, income and expense. */
export function entriesText(vouchers: LedgerVoucher[], money: MoneyLine[], period: Period, kinds: string[] | null = null, limit = 40): string {
  type Line = { date: string; order: number; text: string };
  const picked = vouchers.filter((voucher) => inPeriod(voucher.voucherDate, period) && (!kinds || kinds.includes(voucher.kind)));
  const moneyPicked = kinds ? [] : money.filter((row) => inPeriod(row.entryDate, period));
  const lines: Line[] = [
    ...picked.map((voucher, index) => ({
      date: voucher.voucherDate,
      order: index,
      text: "• " + dm(voucher.voucherDate) + " " + (KIND_LABEL[voucher.kind] ?? voucher.kind) + " " + voucher.voucherNumber + " · " + (voucher.partyLedger || "-") + ": " + rupees(num(voucher.amount)),
    })),
    ...moneyPicked.map((row, index) => ({
      date: row.entryDate,
      order: 100000 + index,
      text: "• " + dm(row.entryDate) + " " + (row.type === "INCOME" ? "Income" : "Kharcha") + " (" + row.category + ")" + (row.party ? " · " + row.party : "") + ": " + rupees(row.amount) + (row.mode ? " · " + row.mode : ""),
    })),
  ].sort((a, b) => a.date.localeCompare(b.date) || a.order - b.order);
  const title = "*" + period.label + " ki entries*";
  if (!lines.length) return title + "\nIs date / period me koi entry nahi mili.";
  const sum = (kind: string) => picked.filter((voucher) => voucher.kind === kind).reduce((total, voucher) => total + num(voucher.amount), 0);
  const totals = [
    ["Sale", sum("SALES")],
    ["Purchase", sum("PURCHASE")],
    ["Receipt", sum("RECEIPT")],
    ["Payment", sum("PAYMENT")],
    ["Income", moneyPicked.filter((row) => row.type === "INCOME").reduce((total, row) => total + row.amount, 0)],
    ["Kharcha", moneyPicked.filter((row) => row.type === "EXPENSE").reduce((total, row) => total + row.amount, 0)],
  ].filter(([, value]) => Number(value) > 0) as [string, number][];
  const shown = lines.length > limit ? lines.slice(-limit) : lines;
  return [
    title,
    ...(lines.length > limit ? ["(Aakhri " + limit + " entries dikha raha hoon, kul " + lines.length + ")"] : []),
    ...shown.map((line) => line.text),
    "",
    "*Total:* " + totals.map(([label, value]) => label + " " + rupees(value)).join(" · "),
    "Entries: " + lines.length,
  ].join("\n");
}
