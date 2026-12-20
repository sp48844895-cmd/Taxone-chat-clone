export type StockPriceRow = { name: string; aliases: string[]; unit: string; salePrice: number; purchasePrice: number };

export type ItemBillLine = { name: string; qty: number; unit: string; rate: number | null; gstRate: number | null; amount: number | null };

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
    rows.find((r) => r.aliases.some((a) => norm(a) === q)) ??
    rows.find((r) => norm(r.name).includes(q) || q.includes(norm(r.name))) ??
    null
  );
}

/**
 * Prices a sale / purchase that names an item and a quantity but no rupee total.
 * taxable = qty x unit rate, computed here in code. The rate is the user's unit rate if given,
 * else the item's saved sale price (sale) or purchase price (purchase), falling back to the other price.
 */
export function priceItemBill(input: {
  kind: string;
  itemName: string | null;
  qty: number | null;
  unit: string | null;
  unitRate: number | null;
  amount: number | null;
  /** True when the user's text writes the number as money (rs, ₹, rupees...), so it is a total, not a count. */
  amountIsRupees?: boolean;
  existingLine?: { name: string; qty: number | null; unit: string; rate: number | null } | null;
  rows: StockPriceRow[];
}): ItemBillResult {
  if (input.kind !== "sale" && input.kind !== "purchase") return { kind: "none" };
  const itemName = input.itemName ?? input.existingLine?.name ?? null;
  let qty = input.qty ?? input.existingLine?.qty ?? null;
  let amount = input.amount;
  // A quantity that the model put into amount (amount equals qty, or amount with an item but no qty) is a count, not rupees.
  if (itemName && qty === null && amount !== null && input.unitRate === null && !input.amountIsRupees) {
    qty = amount;
    amount = null;
  }
  if (itemName && qty !== null && amount !== null && amount === qty && input.unitRate === null) amount = null;
  if (!itemName || !qty || qty <= 0) return { kind: "none" };
  if (amount !== null && amount > 0 && input.unitRate === null) return { kind: "none" };
  const row = findStockRow(itemName, input.rows);
  const saved = row ? (input.kind === "sale" ? row.salePrice || row.purchasePrice : row.purchasePrice || row.salePrice) : 0;
  const rate = input.unitRate && input.unitRate > 0 ? input.unitRate : input.existingLine?.rate && !input.unitRate ? input.existingLine.rate : saved > 0 ? saved : null;
  const unit = input.unit || input.existingLine?.unit || row?.unit || "pcs";
  const name = row?.name ?? itemName;
  if (rate === null) return { kind: "need_rate", line: { name, qty, unit, rate: null, gstRate: null, amount: null } };
  const total = round2(qty * rate);
  return { kind: "priced", line: { name, qty, unit, rate, gstRate: null, amount: total }, amount: total };
}

const MONEY = ["rs", "rs.", "₹", "rupee", "rupees", "rupaye", "rupay", "rupiya", "inr", "/-"];

/** Whether the text marks a number as rupees. Word check only, not used to understand the message. */
export function hasMoneyWord(text: string): boolean {
  const words = text.toLowerCase().split(/\s+/);
  return MONEY.some((m) => words.includes(m) || (m === "₹" && text.includes("₹")) || (m === "/-" && text.includes("/-")));
}
