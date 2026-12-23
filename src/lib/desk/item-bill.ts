export type StockPriceRow = {
  name: string;
  modelName?: string;
  aliases: string[];
  unit: string;
  hsn?: string;
  gstRate?: number;
  salePrice: number;
  purchasePrice: number;
};

export type ItemBillLine = {
  name: string;
  modelName?: string;
  hsn?: string;
  qty: number | null;
  unit: string;
  rate: number | null;
  gstRate: number | null;
  amount: number | null;
};

export type ItemBillResult =
  | { kind: "priced"; line: ItemBillLine; amount: number }
  | { kind: "need_rate"; line: ItemBillLine }
  | { kind: "none" };

const round2 = (n: number) => Math.round(n * 100) / 100;
const norm = (s: string) => s.toLowerCase().replace(/s$/, "").trim();

export function findStockRow(name: string, rows: StockPriceRow[]): StockPriceRow | null {
  const q = norm(name);
  if (!q) return null;
  return (
    rows.find((r) => norm(r.name) === q) ??
    rows.find((r) => r.modelName && norm(r.name + " " + r.modelName) === q) ??
    rows.find((r) => r.aliases.some((a) => norm(a) === q)) ??
    rows.find((r) => norm(r.name).includes(q) || q.includes(norm(r.name))) ??
    null
  );
}

/**
 * Extracts an unambiguous explicit rupee price from text like:
 * "3 pound cake ka price 1000rs." -> 1000
 * "2 kg pack ₹450" -> 450
 * "1.5 ton AC 35000/-" -> 35000
 * Never grabs leading size/weight/model numbers like "3 pound" or "2 kg" or "1.5 ton".
 */
/**
 * Prices item lines from rates the business already saved, so a known product never has to
 * be asked about again. Returns null when any counted line has no rate anywhere, because a
 * half-priced bill is worse than one question.
 */
export function priceLinesFromSavedRates(
  lines: ItemBillLine[],
  rows: StockPriceRow[],
  kind: string,
): { lines: ItemBillLine[]; total: number } | null {
  if (!lines.length) return null;
  const sale = kind !== "purchase";
  const priced = lines.map((line) => {
    if (!line.qty) return line;
    const row = line.name ? findStockRow(line.name, rows) : null;
    const saved = row ? (sale ? row.salePrice || row.purchasePrice : row.purchasePrice || row.salePrice) : 0;
    const rate = line.rate && line.rate > 0 ? line.rate : saved > 0 ? saved : null;
    if (rate === null) return line;
    return {
      ...line,
      rate,
      unit: line.unit || row?.unit || "pcs",
      hsn: line.hsn || row?.hsn || undefined,
      gstRate: line.gstRate ?? (row?.gstRate || null),
      amount: round2(line.qty * rate),
    };
  });
  if (priced.some((line) => line.qty && !((line.amount ?? 0) > 0))) return null;
  const total = round2(priced.reduce((sum, line) => sum + (line.amount ?? 0), 0));
  return total > 0 ? { lines: priced, total } : null;
}

export function extractExplicitPrice(text: string): number | null {
  if (!text) return null;
  // Pattern 1: number directly followed by rs/rs./₹/rupees/rupaye/inr//- (with or without space)
  const suffix = text.match(/\b(\d+(?:,\d{2,3})*(?:\.\d+)?)\s*(?:rs\.?|₹|inr|rupees?|rupaye?|rupya|\/-)(?![a-z])/i);
  if (suffix?.[1]) {
    const n = Number(suffix[1].replace(/,/g, ""));
    if (Number.isFinite(n) && n > 0) return n;
  }
  // Pattern 2: ₹ / rs / rs. / price / rate / amount followed by number
  const prefix = text.match(/(?:₹|\brs\.?|\binr|\bprice|\brate|\bamount|\bkimat|\bkeemat)\s*[:=@-]?\s*(\d+(?:,\d{2,3})*(?:\.\d+)?)\b/i);
  if (prefix?.[1]) {
    const n = Number(prefix[1].replace(/,/g, ""));
    if (Number.isFinite(n) && n > 0) return n;
  }
  return null;
}

/** Detects size/weight descriptor at the start of an item name, e.g. "3 pound cake", "2 kg pack", "1.5 ton AC", "250g box". */
const SIZE_PREFIX_RE = /^\s*(\d+(?:\.\d+)?)\s*(?:pound|pounds|lb|lbs|kg|kgs|g|gm|gms|gram|grams|ml|ltr|litre|liter|ton|tons|inch|ft|mm|cm)\b/i;

export function leadingSizeNumber(text: string | null | undefined): number | null {
  if (!text) return null;
  const m = SIZE_PREFIX_RE.exec(text);
  if (!m?.[1]) return null;
  const n = Number(m[1]);
  return Number.isFinite(n) ? n : null;
}

/**
 * Prices a sale / purchase that names an item and a quantity (or explicit price).
 * taxable = qty x unit rate, computed here in code.
 * Guards against:
 * 1. Leading size/weight numbers ("3 pound cake ka price 1000rs") being mistaken for rupee amount or qty.
 * 2. Item name/model edits corrupting or double-adding the existing bill amount.
 */
export function priceItemBill(input: {
  kind: string;
  itemName: string | null;
  modelName?: string | null;
  qty: number | null;
  unit: string | null;
  unitRate: number | null;
  amount: number | null;
  /** True when the user's text writes the number as money (rs, ₹, rupees, 1000rs...). */
  amountIsRupees?: boolean;
  /** Raw user message, used only to guard against size-vs-price confusion. */
  rawText?: string;
  existingLine?: { name: string; modelName?: string; hsn?: string; qty: number | null; unit: string; rate: number | null; gstRate?: number | null; amount?: number | null } | null;
  rows: StockPriceRow[];
}): ItemBillResult {
  if (input.kind !== "sale" && input.kind !== "purchase") return { kind: "none" };
  const itemName = input.itemName ?? input.existingLine?.name ?? null;
  const modelName = input.modelName ?? input.existingLine?.modelName ?? undefined;
  let qty = input.qty ?? input.existingLine?.qty ?? null;
  let amount = input.amount;
  let unitRate = input.unitRate;

  // Guard 1: "3 pound cake ka price 1000rs." — never let the leading size number (3) overwrite the explicit rupee price (1000).
  const explicitPrice = input.rawText ? extractExplicitPrice(input.rawText) : null;
  const sizeNum = leadingSizeNumber(itemName) ?? leadingSizeNumber(input.rawText);
  if (explicitPrice !== null) {
    if (sizeNum !== null && amount === sizeNum && amount !== explicitPrice) {
      amount = explicitPrice;
    }
    if (sizeNum !== null && unitRate === sizeNum && unitRate !== explicitPrice) {
      unitRate = explicitPrice;
    }
    if (sizeNum !== null && qty === sizeNum && input.qty === sizeNum && !input.existingLine) {
      // "3 pound cake ka price 1000rs" has 1 cake of 3 pounds, not qty=3!
      qty = 1;
    }
  }

  // Guard 2: A quantity that the model put into amount (amount equals qty, or amount with an item but no qty) is a count, not rupees.
  if (itemName && qty === null && amount !== null && unitRate === null && !input.amountIsRupees && explicitPrice === null) {
    qty = amount;
    amount = null;
  }
  if (itemName && qty !== null && amount !== null && amount === qty && unitRate === null && !input.amountIsRupees && explicitPrice === null) {
    amount = null;
  }

  // Guard 3: Item name/model edit without changing qty or rate -> preserve existing amount cleanly!
  const isItemOnlyEdit = Boolean(
    input.existingLine &&
      (input.itemName || input.modelName) &&
      input.qty === null &&
      input.unitRate === null &&
      input.amount === null,
  );
  if (isItemOnlyEdit && input.existingLine) {
    const row = itemName ? findStockRow(itemName, input.rows) : null;
    const name = row?.name ?? itemName ?? input.existingLine.name;
    const preservedQty = input.existingLine.qty;
    const preservedRate = input.existingLine.rate;
    const preservedAmount =
      input.existingLine.amount ??
      (preservedQty && preservedRate ? round2(preservedQty * preservedRate) : null);
    if (preservedAmount !== null && preservedAmount > 0) {
      return {
        kind: "priced",
        line: {
          name,
          modelName: modelName || row?.modelName || undefined,
          hsn: row?.hsn || input.existingLine.hsn || undefined,
          qty: preservedQty,
          unit: input.unit || input.existingLine.unit || row?.unit || "pcs",
          rate: preservedRate,
          gstRate: row?.gstRate ?? input.existingLine.gstRate ?? null,
          amount: preservedAmount,
        },
        amount: preservedAmount,
      };
    }
  }

  if (!itemName) return { kind: "none" };
  if ((!qty || qty <= 0) && explicitPrice !== null) {
    qty = 1;
  }
  if (!qty || qty <= 0) return { kind: "none" };

  const row = findStockRow(itemName, input.rows);
  const name = row?.name ?? itemName;
  const resolvedModel = modelName || row?.modelName || undefined;
  const resolvedHsn = row?.hsn || input.existingLine?.hsn || undefined;
  const resolvedGst = row && (row.gstRate || row.hsn) ? (row.gstRate ?? null) : (input.existingLine?.gstRate ?? null);

  // If an explicit total rupee amount was given (and no per-unit rate), keep it as the line amount.
  if (amount !== null && amount > 0 && unitRate === null) {
    const effectiveRate = qty > 0 ? round2(amount / qty) : amount;
    return {
      kind: "priced",
      line: {
        name,
        modelName: resolvedModel,
        hsn: resolvedHsn,
        qty,
        unit: input.unit || input.existingLine?.unit || row?.unit || "pcs",
        rate: effectiveRate,
        gstRate: resolvedGst,
        amount: round2(amount),
      },
      amount: round2(amount),
    };
  }

  const saved = row ? (input.kind === "sale" ? row.salePrice || row.purchasePrice : row.purchasePrice || row.salePrice) : 0;
  const rate =
    unitRate && unitRate > 0
      ? unitRate
      : input.existingLine?.rate && !unitRate
        ? input.existingLine.rate
        : saved > 0
          ? saved
          : null;
  const unit = input.unit || input.existingLine?.unit || row?.unit || "pcs";
  if (rate === null) {
    return {
      kind: "need_rate",
      line: { name, modelName: resolvedModel, hsn: resolvedHsn, qty, unit, rate: null, gstRate: resolvedGst, amount: null },
    };
  }
  const total = round2(qty * rate);
  return {
    kind: "priced",
    line: { name, modelName: resolvedModel, hsn: resolvedHsn, qty, unit, rate, gstRate: resolvedGst, amount: total },
    amount: total,
  };
}

/** Whether the text marks a number as rupees (handles both "1000 rs" and "1000rs." / "₹1000" / "price 1000"). */
export function hasMoneyWord(text: string): boolean {
  if (!text) return false;
  if (/₹|\/-/.test(text)) return true;
  if (/\d\s*(?:rs\.?|inr|rupees?|rupaye?|rupya)(?![a-z])/i.test(text)) return true;
  if (/(?:\brs\.?|\binr|\brupees?|\brupaye?|\brupya|\bprice|\brate)\s*[:=@-]?\s*\d/i.test(text)) return true;
  const words = text.toLowerCase().replace(/[.,!?]+$/g, "").split(/\s+/);
  const MONEY = ["rs", "rs.", "rupee", "rupees", "rupaye", "rupay", "rupiya", "inr"];
  return MONEY.some((m) => words.includes(m));
}
