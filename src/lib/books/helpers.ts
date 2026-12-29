import { createHash } from "crypto";
import { INDIAN_GST_STATES } from "@/lib/accounting/states";

export type VoucherKind = "SALES" | "PURCHASE" | "PAYMENT" | "RECEIPT" | "CONTRA" | "CREDIT_NOTE" | "DEBIT_NOTE" | "JOURNAL";

export function postingKey(parts: string[]): string {
  const body = parts.map((part) => part.trim().toLowerCase()).join("|");
  return createHash("sha256").update(body).digest("hex").slice(0, 32);
}

export function findForeignIdentifiers(
  body: string,
  others: { phone: string; gstin: string | null }[],
): "gstin" | "phone" | null {
  for (const other of others) {
    if (other.gstin && body.includes(other.gstin)) {
      return "gstin";
    }
    if (other.phone && body.includes(other.phone)) {
      return "phone";
    }
  }
  return null;
}

export function shouldAutoPost(mode: "AUTO" | "REVIEW", confidence: number, threshold: number): boolean {
  return mode === "AUTO" && confidence >= threshold;
}

export function bankConfidence(source: "LEARNED" | "MOCK_AI", ledger: string): number {
  if (source === "LEARNED") {
    return 0.96;
  }
  if (ledger === "Suspense") {
    return 0.35;
  }
  return 0.86;
}

export function registerConfidence(
  mappings: { field: string; source: "LEARNED" | "KEYWORD" | "MOCK_AI" }[],
  row: { party: string; invoiceDate: string; total: string; taxable: string; gstin: string },
  kind: "SALES" | "PURCHASE" | "PARTY",
): number {
  if (kind === "PARTY") {
    if (!row.party) {
      return 0.2;
    }
    return row.gstin ? 0.9 : 0.62;
  }
  if (!row.party || !row.invoiceDate || !(row.total || row.taxable)) {
    return 0.3;
  }
  const important = mappings.filter((mapping) => ["party", "date", "invoiceNo", "taxable", "total"].includes(mapping.field));
  if (important.some((mapping) => mapping.source === "MOCK_AI")) {
    return 0.7;
  }
  if (important.length > 0 && important.every((mapping) => mapping.source === "LEARNED")) {
    return 0.95;
  }
  return 0.88;
}


/** State name for the first two digits of a GSTIN, or "" when it is not a GST state code. */
export function stateFromGstin(gstin: string): string {
  return INDIAN_GST_STATES[gstin.trim().toUpperCase().slice(0, 2)] ?? "";
}
