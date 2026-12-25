import { BOT_SAVE_PROMPT } from "@/lib/whatsapp/bot-messages";

import { detailsText } from "./details";
import { dmy, type MoneyDraft, type MoneyRange, type MoneyView } from "./parse";
import type { MoneyType } from "./categories";

export type MoneyRow = { id?: string; type: MoneyType; amount: number; category: string; date: string; mode: string; party: string; notes: string; reference?: string; bankName?: string; bankType?: string };

export type MoneySummary = {
  income: number;
  expense: number;
  net: number;
  incomeCount: number;
  expenseCount: number;
  byCategory: Record<MoneyType, { name: string; amount: number; count: number }[]>;
  byMode: { mode: string; income: number; expense: number }[];
  top: Record<MoneyType, MoneyRow[]>;
};

const round = (value: number) => Math.round(value * 100) / 100;

export function rupees(value: number): string {
  const amount = round(value);
  return (amount < 0 ? "-₹" : "₹") + Math.abs(amount).toLocaleString("en-IN", { maximumFractionDigits: 2 });
}

export function summarize(rows: MoneyRow[]): MoneySummary {
  const byCategory: Record<MoneyType, Map<string, { amount: number; count: number }>> = { INCOME: new Map(), EXPENSE: new Map() };
  const modes = new Map<string, { income: number; expense: number }>();
  let income = 0;
  let expense = 0;
  let incomeCount = 0;
  let expenseCount = 0;
  for (const row of rows) {
    const amount = Number(row.amount) || 0;
    if (row.type === "INCOME") {
      income += amount;
      incomeCount += 1;
    } else {
      expense += amount;
      expenseCount += 1;
    }
    const bucket = byCategory[row.type].get(row.category) ?? { amount: 0, count: 0 };
    bucket.amount += amount;
    bucket.count += 1;
    byCategory[row.type].set(row.category, bucket);
    const mode = modes.get(row.mode || "Cash") ?? { income: 0, expense: 0 };
    if (row.type === "INCOME") mode.income += amount;
    else mode.expense += amount;
    modes.set(row.mode || "Cash", mode);
  }
  const sorted = (type: MoneyType) =>
    [...byCategory[type].entries()].map(([name, item]) => ({ name, amount: round(item.amount), count: item.count })).sort((a, b) => b.amount - a.amount);
  const top = (type: MoneyType) => rows.filter((row) => row.type === type).sort((a, b) => b.amount - a.amount || b.date.localeCompare(a.date)).slice(0, 5);
  return {
    income: round(income),
    expense: round(expense),
    net: round(income - expense),
    incomeCount,
    expenseCount,
    byCategory: { INCOME: sorted("INCOME"), EXPENSE: sorted("EXPENSE") },
    byMode: [...modes.entries()].map(([mode, item]) => ({ mode, income: round(item.income), expense: round(item.expense) })),
    top: { INCOME: top("INCOME"), EXPENSE: top("EXPENSE") },
  };
}

/** Totals per day (short ranges) or per month (long ranges), for the chart. */
export function series(rows: MoneyRow[], from: string, to: string): { key: string; label: string; income: number; expense: number }[] {
  const days = Math.round((Date.parse(to + "T00:00:00Z") - Date.parse(from + "T00:00:00Z")) / 86400000) + 1;
  const daily = days > 0 && days <= 62;
  const buckets = new Map<string, { income: number; expense: number }>();
  if (daily) {
    for (let index = 0; index < days; index += 1) {
      buckets.set(new Date(Date.parse(from + "T00:00:00Z") + index * 86400000).toISOString().slice(0, 10), { income: 0, expense: 0 });
    }
  }
  for (const row of rows) {
    const key = daily ? row.date : row.date.slice(0, 7);
    const bucket = buckets.get(key) ?? { income: 0, expense: 0 };
    if (row.type === "INCOME") bucket.income += Number(row.amount) || 0;
    else bucket.expense += Number(row.amount) || 0;
    buckets.set(key, bucket);
  }
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  return [...buckets.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, item]) => ({
      key,
      label: daily ? key.slice(8) + " " + months[Number(key.slice(5, 7)) - 1] : months[Number(key.slice(5, 7)) - 1] + " " + key.slice(2, 4),
      income: round(item.income),
      expense: round(item.expense),
    }));
}

function pct(part: number, whole: number): string {
  return whole > 0 ? " (" + Math.round((part / whole) * 100) + "%)" : "";
}

function rowLine(row: MoneyRow, index: number): string {
  return index + 1 + ". " + dmy(row.date).slice(0, 6) + " · " + row.category + " · " + rupees(row.amount) + (row.party ? " · " + row.party : "") + (row.mode ? " (" + row.mode + ")" : "");
}

export type InvoiceTotals = { sales: number; purchases: number };

/** The WhatsApp reply for an income / expense question. */
export function reportText(view: MoneyView, type: MoneyType | null, range: MoneyRange, rows: MoneyRow[], invoices?: InvoiceTotals): string {
  const s = summarize(rows);
  const header = "📊 *Income & Expense* · " + range.label;
  if (rows.length === 0) {
    return header + "\nIs period me koi income/expense entry nahi hai.\nEntry aise bhejo: petrol 500 · aaj 5000 salary aayi · rent paid 12000 cash";
  }
  const lines = [header];
  const totalsBlock = () => {
    lines.push("💰 Income: " + rupees(s.income) + " (" + s.incomeCount + (s.incomeCount === 1 ? " entry)" : " entries)"));
    lines.push("💸 Expense: " + rupees(s.expense) + " (" + s.expenseCount + (s.expenseCount === 1 ? " entry)" : " entries)"));
    lines.push((s.net >= 0 ? "✅ Net bachat / profit: " : "⚠️ Net loss: ") + rupees(Math.abs(s.net)));
  };
  const categoryBlock = (side: MoneyType, limit: number) => {
    const list = s.byCategory[side];
    if (!list.length) return;
    const whole = side === "INCOME" ? s.income : s.expense;
    lines.push("", side === "INCOME" ? "*Income category-wise:*" : "*Kharcha category-wise:*");
    for (const item of list.slice(0, limit)) lines.push("• " + item.name + ": " + rupees(item.amount) + pct(item.amount, whole));
    if (list.length > limit) lines.push("• +" + (list.length - limit) + " aur categories");
  };
  if (view === "summary" || view === "vs") {
    totalsBlock();
    categoryBlock("INCOME", view === "vs" ? 6 : 3);
    categoryBlock("EXPENSE", view === "vs" ? 6 : 3);
    if (view === "summary" && s.top.EXPENSE.length) {
      lines.push("", "*Sabse bade kharche:*");
      s.top.EXPENSE.slice(0, 3).forEach((row, index) => lines.push(rowLine(row, index)));
    }
    if (s.income > 0 && view === "vs") lines.push("", "Kharcha income ka " + Math.round((s.expense / s.income) * 100) + "% hai.");
  } else if (view === "type" && type) {
    const total = type === "INCOME" ? s.income : s.expense;
    const count = type === "INCOME" ? s.incomeCount : s.expenseCount;
    lines.push((type === "INCOME" ? "💰 Total income: " : "💸 Total kharcha: ") + rupees(total) + " (" + count + (count === 1 ? " entry)" : " entries)"));
    categoryBlock(type, 8);
    if (s.top[type].length) {
      lines.push("", type === "INCOME" ? "*Sabse badi income:*" : "*Sabse bade kharche:*");
      s.top[type].slice(0, 3).forEach((row, index) => lines.push(rowLine(row, index)));
    }
  } else if (view === "categories") {
    if (type) categoryBlock(type, 15);
    else {
      categoryBlock("EXPENSE", 15);
      categoryBlock("INCOME", 15);
    }
  } else if (view === "top") {
    const side = type ?? "EXPENSE";
    lines.push(side === "INCOME" ? "*Top income:*" : "*Top kharche:*");
    s.top[side].forEach((row, index) => lines.push(rowLine(row, index)));
    if (!s.top[side].length) lines.push("Koi entry nahi.");
  } else {
    const list = rows.filter((row) => !type || row.type === type).sort((a, b) => b.date.localeCompare(a.date)).slice(0, 15);
    list.forEach((row, index) => lines.push((row.type === "INCOME" ? "➕ " : "➖ ") + rowLine(row, index).replace(/^\d+\. /, "")));
    if (rows.length > list.length) lines.push("…aur " + (rows.length - list.length) + " entries. Poori list app me Income & Expense page par.");
    lines.push("", "Income " + rupees(s.income) + " · Kharcha " + rupees(s.expense) + " · Net " + rupees(s.net));
  }
  if (invoices && (invoices.sales > 0 || invoices.purchases > 0) && (view === "summary" || view === "vs")) {
    lines.push("", "Books me alag se: Sales invoices " + rupees(invoices.sales) + " · Purchase bills " + rupees(invoices.purchases));
  }
  return lines.join("\n");
}

const TYPE_WORD: Record<MoneyType, string> = { INCOME: "💰 Income (aamdani)", EXPENSE: "💸 Expense (kharcha)" };

/** The summary shown before saving, with how to change it. */
export function draftText(draft: MoneyDraft, options: { preface?: string; guessed?: boolean; typeUnsure?: boolean } = {}): string {
  const lines = [
    options.preface ? options.preface : "",
    draft.type === "EXPENSE" ? "💸 *Kharcha — check karein*" : "💰 *Income — check karein*",
    "Type: " + TYPE_WORD[draft.type],
    "Amount: " + rupees(draft.amount),
    "Category: " + draft.category + (options.guessed ? " (andaza, badal sakte ho)" : ""),
    "Date: " + dmy(draft.date),
    "Mode: " + draft.mode + (detailsText(draft.mode, draft) ? " (" + detailsText(draft.mode, draft) + ")" : ""),
    draft.party ? "Party: " + draft.party : "",
    "",
    BOT_SAVE_PROMPT + (options.typeUnsure ? "\n_Type unsure ho to likhiye: ye income hai / ye kharcha hai_" : ""),
  ];
  return lines.filter((line, index) => line !== "" || index === 8).join("\n").trim();
}

export function savedText(draft: MoneyDraft, todayTotal?: { type: MoneyType; amount: number }): string {
  const title = (draft.type === "INCOME" ? "Income" : "Kharcha") + " save ho gaya";
  const lines = [
    "✅ *" + title + "*",
    "Amount: " + rupees(draft.amount),
    "Category: " + draft.category,
    "Date: " + dmy(draft.date),
    "Mode: " + draft.mode + (detailsText(draft.mode, draft) ? " (" + detailsText(draft.mode, draft) + ")" : ""),
    draft.party ? "Party: " + draft.party : "",
  ].filter(Boolean);
  if (todayTotal) {
    lines.push((todayTotal.type === "INCOME" ? "Aaj ki total income: " : "Aaj ka total kharcha: ") + rupees(todayTotal.amount));
  }
  lines.push("", "_Galat ho to *undo* · badlne ke liye: last entry amount 450_");
  return lines.join("\n");
}

export function rowText(row: MoneyRow): string {
  return (row.type === "INCOME" ? "Income" : "Kharcha") + " " + rupees(row.amount) + " · " + row.category + " · " + row.mode + (detailsText(row.mode, row) ? " (" + detailsText(row.mode, row) + ")" : "") + " · " + dmy(row.date) + (row.party ? " · " + row.party : "");
}

export const MONEY_HELP = [
  "💸 *Income / Kharcha (WhatsApp)*",
  "• chai 50 · chai pe 50 gaye · bijli ka bill 1500 bhara · dukaan ka kiraya diya 8000",
  "• maal becha 2000 · galle me 3000 aaye · Ramesh ne 500 diye · 500 mile",
  "• Draft badalna: nahi 60 tha · ye income hai · category chai nashta · party Suresh · kal ka hai",
  "• aaj 5000 salary aayi · interest 1200 bank me aaya",
  "• kal bijli bill 1800 · 10 dec ko staff salary 15000 Ramu ko",
  "• Bill ki photo bhejo, caption me 'kharcha' likho",
  "• Report: summary · is mahine ka kharcha · income vs expense march · top expenses · category wise kharcha · aaj ka hisab",
  "• Galti: undo · last entry amount 450 · last entry category Travel",
  "• Categories: categories · category add Gym",
].join("\n");
