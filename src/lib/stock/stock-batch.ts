import { rupees } from "@/lib/money/report";

import { openingStockValue, stockDraftStep } from "./intake-step";
import type { ItemSpec } from "./parse";
import { qtyText, specPack } from "./report";

const STOCKISH_CATEGORY = /\b(purchase|sale|pada|pade|pcs?|rs\.?|rupees?|rupaye|stock|add|karunga|sele|mujhe|qty|quantity|per|pc)\b/i;
const MAX_CATEGORY_LEN = 32;

/** True when the string is a short, explicit product category — not a leftover sentence. */
export function isPlausibleStockCategory(value: string, otherNames: string[] = []): boolean {
  const text = value.trim().replace(/\s+/g, " ");
  if (!text) return false;
  if (text.length > MAX_CATEGORY_LEN) return false;
  if (/\d/.test(text)) return false;
  if (/[.,;:!?]/.test(text)) return false;
  if (text.split(" ").length > 3) return false;
  if (STOCKISH_CATEGORY.test(text)) return false;
  const lower = text.toLowerCase();
  for (const name of otherNames) {
    const n = name.trim().toLowerCase();
    if (n && (lower === n || (n.length >= 3 && lower.includes(n)))) return false;
  }
  return true;
}

export function sanitizeStockCategory(value: string, otherNames: string[] = []): string {
  return isPlausibleStockCategory(value, otherNames) ? value.trim().replace(/\s+/g, " ") : "";
}

export function explicitItemCategory(clause: string): string {
  const m = clause.match(/\b(?:category|cat)\s*[:=]?\s+([A-Za-z][\w&-]{1,20}(?:\s+[A-Za-z][\w&-]{1,20})?)\b/i);
  return m ? sanitizeStockCategory(m[1]!) : "";
}

export type BatchHsnState =
  | "idle"
  | "awaiting_hsn_choice"
  | "awaiting_hsn_code"
  | "awaiting_category"
  | "awaiting_hsn_confirmation"
  | "ready_to_save"
  | "saved"
  | "cancelled";

export type StockBatchItem = {
  id: string;
  spec: ItemSpec;
  status: "needs_hsn" | "ready" | "saved" | "cancelled";
  hsnState?: BatchHsnState;
};

export type StockMultiBatchAction = {
  op: "add_item_multi";
  category: string;
  items: StockBatchItem[];
  /** When waiting for HSN on one product. */
  focusId?: string;
  /** Item currently being edited via the Edit button. */
  editId?: string;
  /** Last inbound WhatsApp message id (idempotency). */
  lastEventId?: string;
};

export function newBatchItemId(): string {
  return Math.random().toString(36).slice(2, 10);
}

export function newBatchItem(spec: ItemSpec, id?: string): StockBatchItem {
  const status = batchItemStatus(spec);
  return { id: id || newBatchItemId(), spec, status, hsnState: status === "ready" ? "ready_to_save" : "idle" };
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
  if (spec.hsnSkipped) lines.push("HSN/SAC: skip");
  else if (spec.hsn) lines.push("HSN/SAC: *" + spec.hsn + "*");
  else lines.push("HSN/SAC: —");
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
  const category = sanitizeStockCategory(spec.category || "", [spec.name]);
  if (category) lines.push("Category: " + category);
  void canSave;
  return lines.join("\n");
}

export type StockBatchButton = { id: string; title: string };

export function stockBatchButtons(intakeId: string, itemId: string, canSave: boolean): StockBatchButton[] {
  // Keep Save visible even while a required HSN is missing. WhatsApp reply
  // buttons do not support a disabled state, and the save handler already
  // safely turns this into an HSN prompt instead of persisting the item.
  void canSave;
  return [
    { id: "save_stock:" + intakeId + ":" + itemId, title: "Save Stock" },
    { id: "edit_stock:" + intakeId + ":" + itemId, title: "Edit" },
    { id: "cancel_stock:" + intakeId + ":" + itemId, title: "Cancel" },
  ];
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
  return (
    name +
    " ka HSN/SAC code bata dijiye.\nNahi pata ho to category bata sakte hain, ya ‘Skip HSN & Save’ se abhi save kar sakte hain."
  );
}

/** WhatsApp reply buttons shown after Save Stock when HSN/SAC is still missing. */
export function batchHsnChoiceButtons(): StockBatchButton[] {
  return [
    { id: "hsn_manual", title: "HSN likhein" },
    { id: "hsn_category", title: "Category bataun" },
    { id: "hsn_skip", title: "Skip HSN & Save" },
  ];
}

export function batchSavedWithoutHsnMessage(name: string): string {
  return "✅ " + name + " stock mein save ho gaya. HSN baad mein edit karke add kar sakte hain.";
}

export function batchAllDone(items: StockBatchItem[]): boolean {
  return items.every((item) => item.status === "saved" || item.status === "cancelled");
}
