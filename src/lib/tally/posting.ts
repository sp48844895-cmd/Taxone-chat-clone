import { createHash } from "crypto";

const GST_STATES: Record<string, string> = {
  "01": "Jammu & Kashmir",
  "02": "Himachal Pradesh",
  "03": "Punjab",
  "04": "Chandigarh",
  "05": "Uttarakhand",
  "06": "Haryana",
  "07": "Delhi",
  "08": "Rajasthan",
  "09": "Uttar Pradesh",
  "10": "Bihar",
  "11": "Sikkim",
  "12": "Arunachal Pradesh",
  "13": "Nagaland",
  "14": "Manipur",
  "15": "Mizoram",
  "16": "Tripura",
  "17": "Meghalaya",
  "18": "Assam",
  "19": "West Bengal",
  "20": "Jharkhand",
  "21": "Odisha",
  "22": "Chhattisgarh",
  "23": "Madhya Pradesh",
  "24": "Gujarat",
  "26": "Dadra & Nagar Haveli and Daman & Diu",
  "27": "Maharashtra",
  "29": "Karnataka",
  "30": "Goa",
  "32": "Kerala",
  "33": "Tamil Nadu",
  "36": "Telangana",
  "37": "Andhra Pradesh",
};

export function stateFromGstin(gstin: string): string {
  return GST_STATES[gstin.trim().toUpperCase().slice(0, 2)] ?? "";
}

export function postingKey(parts: string[]): string {
  const body = parts.map((part) => part.trim().toLowerCase()).join("|");
  return createHash("sha256").update(body).digest("hex").slice(0, 32);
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
