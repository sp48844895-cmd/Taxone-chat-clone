/** Unit conversion for stock: kg / g, ltr / ml, dozen / pcs, and an item's own pack (1 bag = 30 kg). */

export type PackInfo = {
  /** The unit stock is kept in. */
  unit: string;
  /** The pack, such as bag or box; "" when the item has no pack. */
  packUnit?: string;
  /** How many `unit` one pack holds; 0 when there is no pack. */
  packSize?: number | null;
  /** Whether the item's rates are per pack or per `unit`. */
  ratePer?: string;
};

type Family = { family: "mass" | "volume" | "count"; size: number };

/** Each unit's size in the smallest unit of its family. */
const FAMILY: Record<string, Family> = {
  g: { family: "mass", size: 1 },
  kg: { family: "mass", size: 1000 },
  qtl: { family: "mass", size: 100000 },
  ton: { family: "mass", size: 1000000 },
  ml: { family: "volume", size: 1 },
  ltr: { family: "volume", size: 1000 },
  pcs: { family: "count", size: 1 },
  dozen: { family: "count", size: 12 },
};

/** kg, g, ltr, ml, pcs, dozen... : units that convert to each other. A bag or box is not one. */
export function isMeasure(unit: string): boolean {
  return unit in FAMILY;
}

const round = (value: number, places = 6) => Math.round(value * 10 ** places) / 10 ** places;

/** qty in `from` as `to`, or null when the two units are not the same kind (kg and ltr, or bag and kg without a pack size). */
export function convertUnits(qty: number, from: string, to: string): number | null {
  if (!from || !to || from === to) return qty;
  const a = FAMILY[from];
  const b = FAMILY[to];
  if (!a || !b || a.family !== b.family) return null;
  return round((qty * a.size) / b.size);
}

export function hasPack(info: PackInfo): boolean {
  return Boolean(info.packUnit && (info.packSize ?? 0) > 0);
}

/**
 * A quantity written in any unit, in the item's own unit. An empty unit means the item's unit.
 * Null when the unit cannot be converted (for example bags of an item with no pack size).
 */
export function toItemQty(qty: number, from: string, info: PackInfo): number | null {
  if (!from || from === info.unit) return qty;
  if (hasPack(info) && from === info.packUnit) return round(qty * info.packSize!, 3);
  const direct = convertUnits(qty, from, info.unit);
  if (direct !== null) return round(direct, 3);
  return null;
}

/** How many item units one `unit` is: 30 for bag of a 30 kg pack, 0.001 for g of a kg item; null when unrelated. */
export function unitFactor(unit: string, info: PackInfo): number | null {
  return toItemQty(1, unit, info);
}

/** A rate written per `unit` as the rate the item stores (per pack or per item unit). */
export function rateToItem(rate: number, unit: string, info: PackInfo): number {
  if (!unit) return rate;
  const factor = unitFactor(unit, info);
  if (!factor) return rate;
  const perBase = rate / factor;
  return round(info.ratePer === "pack" && hasPack(info) ? perBase * info.packSize! : perBase, 2);
}

/** The stored rate as a rate per item unit, which is what stock value is worked out with. */
export function ratePerBase(rate: number, info: PackInfo): number {
  return info.ratePer === "pack" && hasPack(info) ? rate / info.packSize! : rate;
}

const number = (value: number) => value.toLocaleString("en-IN", { maximumFractionDigits: 3 });

export function plainQty(qty: number, unit: string): string {
  return number(round(qty, 3)) + " " + (unit || "pcs");
}

/** "40 bag (1,200 kg)" for an item with a pack, "1,200 kg" for one without. */
export function qtyWithPack(qty: number, info: PackInfo): string {
  if (!hasPack(info)) return plainQty(qty, info.unit);
  const size = info.packSize!;
  const sign = qty < 0 ? "-" : "";
  const abs = Math.abs(qty);
  const base = sign + plainQty(abs, info.unit);
  const packs = abs / size;
  if (info.ratePer === "pack") {
    const whole = Math.floor(round(packs, 6));
    const rest = round(abs - whole * size, 3);
    const text = rest > 0 ? (whole > 0 ? sign + number(whole) + " " + info.packUnit + " + " + plainQty(rest, info.unit) : base) : sign + number(whole) + " " + info.packUnit;
    return rest > 0 && whole === 0 ? base : text + " (" + base + ")";
  }
  return base + " (" + sign + number(round(packs, 3)) + " " + info.packUnit + ")";
}

/** "1 bag = 30 kg" or "". */
export function packLine(info: PackInfo): string {
  return hasPack(info) ? "1 " + info.packUnit + " = " + number(info.packSize!) + " " + info.unit : "";
}

/** "₹250/bag (≈ ₹8.33/kg)" for a pack item, "₹12/pcs" otherwise. */
export function rateWithPack(rate: number, info: PackInfo, money: (value: number) => string): string {
  if (!hasPack(info)) return money(rate) + "/" + info.unit;
  const perPack = info.ratePer === "pack";
  const other = perPack ? rate / info.packSize! : rate * info.packSize!;
  const otherText = perPack ? money(Math.round(other * 100) / 100) + "/" + info.unit : money(Math.round(other * 100) / 100) + "/" + info.packUnit;
  return money(rate) + "/" + (perPack ? info.packUnit : info.unit) + " (≈ " + otherText + ")";
}
