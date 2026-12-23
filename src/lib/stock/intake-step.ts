import { hsnSettled } from "@/lib/accounting/hsn-flow";
import { normalizeHsn } from "@/lib/accounting/hsn";
import type { ItemSpec } from "@/lib/stock/parse";

/** CA view of a new-item draft: what is still needed before the confirmation card. */
export function stockDraftStep(spec: ItemSpec, rateSkipped: boolean): "name" | "opening" | "unit" | "rate" | "hsn" | "confirm" {
  if (!spec.name) return "name";
  if (spec.opening === null || spec.opening === undefined) return "opening";
  if (!spec.unit) return "unit";
  const rate = spec.purchasePrice ?? spec.salePrice;
  if (spec.opening > 0 && (rate === null || rate === undefined) && !rateSkipped) return "rate";
  const typed = Boolean(normalizeHsn(spec.hsn) && !spec.hsnSuggested);
  if (!hsnSettled({ hsn: spec.hsn, hsnConfirmed: Boolean(spec.hsnConfirmed) || typed, hsnSkipped: Boolean(spec.hsnSkipped) })) return "hsn";
  return "confirm";
}

/** Opening stock value = qty x rate, computed in code (never by the model). */
export function openingStockValue(qty: number, rate: number | null): number | null {
  if (rate === null || !Number.isFinite(qty) || !Number.isFinite(rate)) return null;
  return Math.round(qty * rate * 100) / 100;
}

