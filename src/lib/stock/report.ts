import { dmy, type MoneyRange } from "@/lib/money/parse";
import { rupees } from "@/lib/money/report";

import type { ItemSpec } from "./parse";

export type StockRow = {
  id: string;
  name: string;
  unit: string;
  hsn: string;
  gstRate: number;
  sku: string;
  category: string;
  aliases: string[];
  purchasePrice: number;
  salePrice: number;
  openingStock: number;
  lowStock: number;
  current: number;
  value: number;
  low: boolean;
};

export type MovementRow = { itemId: string; type: "PURCHASE" | "SALE" | "IN" | "OUT" | "ADJUST"; qty: number; rate: number; date: string };

export const round2 = (value: number) => Math.round(value * 100) / 100;
export const round3 = (value: number) => Math.round(value * 1000) / 1000;

export function qtyText(qty: number, unit: string): string {
  const value = round3(qty);
  return value.toLocaleString("en-IN", { maximumFractionDigits: 3 }) + " " + (unit || "pcs");
}

export function isLow(current: number, lowStock: number): boolean {
  return lowStock > 0 && current <= lowStock;
}

export function stockValue(rows: StockRow[]): { value: number; saleValue: number; units: number; count: number; low: number; out: number } {
  let value = 0;
  let saleValue = 0;
  let units = 0;
  for (const row of rows) {
    const qty = Math.max(row.current, 0);
    value += qty * row.purchasePrice;
    saleValue += qty * row.salePrice;
    units += qty;
  }
  return { value: round2(value), saleValue: round2(saleValue), units: round3(units), count: rows.length, low: rows.filter((row) => row.low).length, out: rows.filter((row) => row.current <= 0).length };
}

export type MovementSummary = {
  itemId: string;
  name: string;
  unit: string;
  opening: number;
  purchased: number;
  sold: number;
  manualIn: number;
  manualOut: number;
  adjusted: number;
  closing: number;
  soldValue: number;
};

/** Per item: stock at the start of the range, what came in and went out in it, and the closing stock. */
export function movementSummary(items: StockRow[], moves: MovementRow[], from: string, to: string): MovementSummary[] {
  const byItem = new Map<string, MovementRow[]>();
  for (const move of moves) byItem.set(move.itemId, [...(byItem.get(move.itemId) ?? []), move]);
  return items.map((item) => {
    const list = byItem.get(item.id) ?? [];
    const summary: MovementSummary = { itemId: item.id, name: item.name, unit: item.unit, opening: item.openingStock, purchased: 0, sold: 0, manualIn: 0, manualOut: 0, adjusted: 0, closing: item.openingStock, soldValue: 0 };
    for (const move of list) {
      if (move.date < from) {
        summary.opening += move.qty;
        continue;
      }
      if (move.date > to) continue;
      if (move.type === "PURCHASE") summary.purchased += move.qty;
      else if (move.type === "SALE") {
        summary.sold += -move.qty;
        summary.soldValue += -move.qty * move.rate;
      } else if (move.type === "IN") summary.manualIn += move.qty;
      else if (move.type === "OUT") summary.manualOut += -move.qty;
      else summary.adjusted += move.qty;
    }
    summary.closing = summary.opening + summary.purchased - summary.sold + summary.manualIn - summary.manualOut + summary.adjusted;
    for (const key of ["opening", "purchased", "sold", "manualIn", "manualOut", "adjusted", "closing"] as const) summary[key] = round3(summary[key]);
    summary.soldValue = round2(summary.soldValue);
    return summary;
  });
}

/** Fast movers sell the most in the range; slow movers have stock but sold little or nothing. */
export function movers(summary: MovementSummary[], count = 5): { fast: MovementSummary[]; slow: MovementSummary[] } {
  const fast = summary.filter((row) => row.sold > 0).sort((a, b) => b.sold - a.sold || b.soldValue - a.soldValue).slice(0, count);
  const fastIds = new Set(fast.map((row) => row.itemId));
  const slow = summary
    .filter((row) => row.closing > 0 && !fastIds.has(row.itemId))
    .sort((a, b) => a.sold / Math.max(a.closing, 1) - b.sold / Math.max(b.closing, 1) || b.closing - a.closing)
    .slice(0, count);
  return { fast, slow };
}

export function itemLine(row: StockRow): string {
  const flag = row.current <= 0 ? " ❌" : row.low ? " ⚠️" : "";
  return "• " + row.name + ": " + qtyText(row.current, row.unit) + flag;
}

export function itemCard(row: StockRow, recent: { date: string; type: string; qty: number; note: string }[] = []): string {
  const lines = ["📦 *" + row.name + "*", "Stock: *" + qtyText(row.current, row.unit) + "*" + (row.current <= 0 ? " ❌ khatam" : row.low ? " ⚠️ low" : "")];
  if (row.salePrice) lines.push("Sale rate: " + rupees(row.salePrice) + "/" + row.unit);
  if (row.purchasePrice) lines.push("Purchase rate: " + rupees(row.purchasePrice) + "/" + row.unit + " · Value: " + rupees(Math.max(row.current, 0) * row.purchasePrice));
  if (row.lowStock) lines.push("Low stock level: " + qtyText(row.lowStock, row.unit));
  const extra = [row.hsn && "HSN " + row.hsn, row.gstRate ? "GST " + row.gstRate + "%" : "", row.sku && "SKU " + row.sku, row.category].filter(Boolean);
  if (extra.length) lines.push(extra.join(" · "));
  if (row.aliases.length) lines.push("Aliases: " + row.aliases.join(", "));
  if (recent.length) {
    lines.push("", "Last entries:");
    for (const move of recent) lines.push("• " + dmy(move.date) + " " + move.type + " " + (move.qty > 0 ? "+" : "") + round3(move.qty) + (move.note ? " (" + move.note + ")" : ""));
  }
  return lines.join("\n");
}

export function listText(rows: StockRow[]): string {
  if (!rows.length) return "Abhi koi item nahi hai. Add karne ke liye likhiye: *item add Maggi 12 rs 100 pcs*";
  const totals = stockValue(rows);
  const shown = rows.slice(0, 40);
  const lines = ["📦 *Stock (" + rows.length + " items)*", ...shown.map(itemLine)];
  if (rows.length > shown.length) lines.push("…aur " + (rows.length - shown.length) + " items. Poori list web par Stock page me hai.");
  lines.push("", "Value (purchase rate): *" + rupees(totals.value) + "*" + (totals.low ? " · ⚠️ Low: " + totals.low : ""));
  return lines.join("\n");
}

export function lowText(rows: StockRow[]): string {
  const low = rows.filter((row) => row.low || row.current <= 0).sort((a, b) => a.current - b.current);
  if (!low.length) return rows.some((row) => row.lowStock > 0) ? "✅ Koi item low stock me nahi hai." : "✅ Koi item low nahi hai. Low level set karne ke liye: *item low Maggi 20*";
  return ["⚠️ *Low stock (" + low.length + ")*", ...low.map((row) => "• " + row.name + ": " + qtyText(row.current, row.unit) + (row.lowStock ? " (level " + round3(row.lowStock) + ")" : "") + (row.current <= 0 ? " ❌" : ""))].join("\n");
}

export function valueText(rows: StockRow[]): string {
  const totals = stockValue(rows);
  const top = [...rows].filter((row) => row.current > 0).sort((a, b) => b.value - a.value).slice(0, 5);
  const lines = [
    "💰 *Stock value*",
    "Purchase rate par: *" + rupees(totals.value) + "*",
    "Sale rate par: " + rupees(totals.saleValue),
    "Items: " + totals.count + (totals.low ? " · Low: " + totals.low : "") + (totals.out ? " · Khatam: " + totals.out : ""),
  ];
  if (top.length) lines.push("", "Sabse zyada value:", ...top.map((row) => "• " + row.name + ": " + rupees(row.value) + " (" + qtyText(row.current, row.unit) + ")"));
  if (rows.some((row) => row.current > 0 && !row.purchasePrice)) lines.push("", "Kuch items ka purchase rate nahi hai. Set karein: *item purchase rate Maggi 10*");
  return lines.join("\n");
}

export function reportText(range: MoneyRange, summary: MovementSummary[]): string {
  const active = summary.filter((row) => row.purchased || row.sold || row.manualIn || row.manualOut || row.adjusted);
  const { fast, slow } = movers(summary);
  const lines = ["📊 *Stock report: " + range.label + "*", dmy(range.from) + " se " + dmy(range.to)];
  if (!active.length) lines.push("", "Is period me koi stock movement nahi hua.");
  else {
    const purchased = active.reduce((sum, row) => sum + row.purchased + row.manualIn, 0);
    const sold = active.reduce((sum, row) => sum + row.sold + row.manualOut, 0);
    const soldValue = active.reduce((sum, row) => sum + row.soldValue, 0);
    lines.push("Aaya: " + round3(purchased) + " · Gaya: " + round3(sold) + (soldValue ? " · Bikri: " + rupees(soldValue) : ""), "");
    for (const row of active.slice(0, 25)) {
      const parts = [row.purchased && "+" + round3(row.purchased) + " kharid", row.sold && "-" + round3(row.sold) + " bikri", row.manualIn && "+" + round3(row.manualIn) + " in", row.manualOut && "-" + round3(row.manualOut) + " out", row.adjusted && (row.adjusted > 0 ? "+" : "") + round3(row.adjusted) + " adjust"].filter(Boolean);
      lines.push("• " + row.name + ": " + parts.join(", ") + " → " + qtyText(row.closing, row.unit));
    }
  }
  if (fast.length) lines.push("", "🚀 Fast moving:", ...fast.map((row) => "• " + row.name + ": " + qtyText(row.sold, row.unit) + " bika"));
  if (slow.length) lines.push("", "🐢 Slow moving:", ...slow.map((row) => "• " + row.name + ": " + (row.sold ? round3(row.sold) + " bika, " : "nahi bika, ") + qtyText(row.closing, row.unit) + " pada"));
  return lines.join("\n");
}

export function specText(spec: ItemSpec): string {
  const lines = ["📦 *Naya item*", "Naam: *" + spec.name + "*", "Unit: " + spec.unit];
  if (spec.salePrice !== null) lines.push("Sale rate: " + rupees(spec.salePrice));
  if (spec.purchasePrice !== null) lines.push("Purchase rate: " + rupees(spec.purchasePrice));
  lines.push("Opening stock: " + qtyText(spec.opening ?? 0, spec.unit));
  if (spec.lowStock !== null) lines.push("Low stock level: " + round3(spec.lowStock));
  if (spec.hsn) lines.push("HSN: " + spec.hsn);
  if (spec.gstRate !== null) lines.push("GST: " + spec.gstRate + "%");
  if (spec.sku) lines.push("SKU: " + spec.sku);
  if (spec.category) lines.push("Category: " + spec.category);
  if (spec.aliases.length) lines.push("Aliases: " + spec.aliases.join(", "));
  return lines.join("\n");
}

export function lowAlert(rows: { name: string; current: number; unit: string; lowStock: number }[]): string {
  if (!rows.length) return "";
  return "\n\n⚠️ *Low stock:* " + rows.map((row) => row.name + " " + qtyText(row.current, row.unit) + (row.current <= 0 ? " (khatam)" : "")).join(", ");
}

export const STOCK_HELP = [
  "📦 *Stock / Items*",
  "• item add Cement 250 rs 1200 bag  |  item bana do Cement\n• naya item Cement banao  |  stock me cement daal do 1200 bag\n• Draft badalna: naam Cement · rate 260 · stock 1000 · unit bag",
  "• stock Maggi  |  stock list  |  low stock",
  "• 50 Maggi aaya  |  5 Maggi kharab",
  "• stock adjust Maggi 40",
  "• item rate Maggi 14  |  item purchase rate Maggi 10",
  "• item low Maggi 20  |  item hsn Maggi 1902",
  "• stock value  |  stock report is mahine",
  "Sale / purchase bill me item likhenge to stock apne aap update hoga.",
].join("\n");
