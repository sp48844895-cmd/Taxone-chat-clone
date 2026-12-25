import { rupees } from "@/lib/money/report";

import { openingStockValue, stockDraftStep } from "./intake-step";
import type { ItemSpec } from "./parse";
import { qtyText, specPack } from "./report";

export type StockBatchItem = {
  id: string;
  spec: ItemSpec;
  status: "needs_hsn" | "ready" | "saved" | "cancelled";
};

export type StockMultiBatchAction = {
  op: "add_item_multi";
  category: string;
  items: StockBatchItem[];
  /** When waiting for HSN on one product. */
  focusId?: string;
};

export function newBatchItemId(): string {
  return Math.random().toString(36).slice(2, 10);
}

export function newBatchItem(spec: ItemSpec): StockBatchItem {
  return { id: newBatchItemId(), spec, status: batchItemStatus(spec) };
}

export function stockBatchHsnSettled(spec: ItemSpec): boolean {
  return Boolean(spec.hsnSkipped || (spec.hsn && spec.hsnConfirmed));
}

export function canSaveBatchItem(spec: ItemSpec): boolean {
  return stockDraftStep(spec, false) === "confirm" && stockBatchHsnSettled(spec);
}

export function batchItemStatus(spec: ItemSpec): StockBatchItem["status"] {
  return canSaveBatchItem(spec) ? "ready" : "needs_hsn";
}

export function refreshBatchItem(item: StockBatchItem): StockBatchItem {
  if (item.status === "saved" || item.status === "cancelled") return item;
  return { ...item, status: batchItemStatus(item.spec) };
}

export function purchaseLineTotal(spec: ItemSpec): number | null {
  const qty = spec.opening ?? 0;
  const rate = spec.purchasePrice;
  if (rate === null || qty <= 0) return rate;
  return openingStockValue(qty, rate);
}

export function saleLineTotal(spec: ItemSpec): number | null {
  const qty = spec.opening ?? 0;
  const rate = spec.salePrice;
  if (rate === null || qty <= 0) return rate;
  return openingStockValue(qty, rate);
}

/** Preview card for one product in a multi-stock batch. */
export function stockBatchCardText(spec: ItemSpec, meta: { index: number; total: number; canSave?: boolean }): string {
  const canSave = meta.canSave ?? canSaveBatchItem(spec);
  const pack = specPack(spec);
  const lines = [
    "📦 *Stock (" + meta.index + "/" + meta.total + "): " + spec.name + "*",
    "Qty: *" + qtyText(spec.opening ?? 0, pack) + "*",
  ];
  if (spec.hsn) lines.push("HSN/SAC: *" + spec.hsn + "*" + (spec.hsnConfirmed ? "" : " _(confirm pending)_"));
  else lines.push("HSN/SAC: *abhi nahi* — save se pehle chahiye");
  if (spec.purchasePrice !== null) {
    lines.push("Purchase: " + rupees(spec.purchasePrice) + (spec.opening ? "/" + (pack.ratePer === "pack" && pack.packUnit ? pack.packUnit : spec.unit || "pcs") : ""));
    const pt = purchaseLineTotal(spec);
    if (pt !== null && (spec.opening ?? 0) > 1) lines.push("Total purchase value: *" + rupees(pt) + "*");
  }
  if (spec.salePrice !== null) {
    lines.push("Selling: " + rupees(spec.salePrice) + (spec.opening ? "/" + (spec.unit || "pcs") : ""));
    const st = saleLineTotal(spec);
    if (st !== null && (spec.opening ?? 0) > 1) lines.push("Total selling value: *" + rupees(st) + "*");
  }
  if (spec.gstRate !== null) lines.push("GST: *" + spec.gstRate + "%*");
  if (spec.category) lines.push("Category: " + spec.category);
  lines.push("");
  if (!canSave) {
    lines.push("_*" + spec.name + "* ke liye HSN/SAC code likhiye — jaise `hsn 9401` ya seedha 8-digit code._");
    lines.push("_Baaki items alag save ho sakte hain._");
  } else {
    lines.push("_Badalna ho to *Edit* ya likhiye: `rate 300` · `qty 50` · `hsn 9401`_");
    lines.push("_✅ Save Stock sirf is item ke liye._");
  }
  return lines.join("\n");
}

export type StockBatchButton = { id: string; title: string };

export function stockBatchButtons(intakeId: string, itemId: string, canSave: boolean): StockBatchButton[] {
  const buttons: StockBatchButton[] = [];
  if (canSave) buttons.push({ id: "save_stock:" + intakeId + ":" + itemId, title: "Save Stock" });
  buttons.push({ id: "edit_stock:" + intakeId + ":" + itemId, title: "Edit" });
  buttons.push({ id: "cancel_stock:" + intakeId + ":" + itemId, title: "Cancel" });
  return buttons.slice(0, 3);
}

export function parseStockBatchButton(
  body: string,
): { kind: "save" | "edit" | "cancel"; intakeId: string; itemId: string } | null {
  const raw = body.trim();
  const m = /^(save_stock|edit_stock|cancel_stock):([A-Za-z0-9_-]{4,128}):([A-Za-z0-9_-]{4,32})$/.exec(raw);
  if (!m?.[2] || !m[3]) return null;
  const kind = m[1] === "save_stock" ? "save" : m[1] === "edit_stock" ? "edit" : "cancel";
  return { kind, intakeId: m[2], itemId: m[3] };
}

export function hsnPromptForItem(name: string): string {
  return "*" + name + "* ke liye HSN / SAC code bataiye (4–8 digit).\n_Example: `9401` ya `hsn 9401`_";
}

export function batchAllDone(items: StockBatchItem[]): boolean {
  return items.every((item) => item.status === "saved" || item.status === "cancelled");
}