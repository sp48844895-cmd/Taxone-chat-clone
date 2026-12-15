/** Reading pack sizes ("30 kg per bag", "bag 50 kg") and per-pack rates out of item text. */

import { unitOf } from "./match";
import type { ItemSpec } from "./parse";
import { convertUnits, hasPack, isMeasure, toItemQty, type PackInfo } from "./units";

const NUM = "(\\d+(?:\\.\\d+)?)";
const WORD = "([a-z]+)";
const CONNECT = "(?:per|\\/|ka|ki|ke|ek|each|=|wala|wali|wale)";
const RS = "(?:rs\\.?|₹|rupees|rupaye|rupay|inr|/-)";

export type PackFound = { packUnit: string; packSize: number; baseUnit: string };

const num = (value: string | undefined) => {
  const parsed = Number((value ?? "").replace(/,/g, ""));
  return Number.isFinite(parsed) && value ? parsed : null;
};

/** A pack needs two different kinds of unit: bag and kg, not kg and g. */
function validPack(measure: string, pack: string): boolean {
  if (!measure || !pack || measure === pack) return false;
  return convertUnits(1, measure, pack) === null;
}

function firstMatch(rest: string, pattern: RegExp, accept: (m: RegExpMatchArray) => boolean): RegExpMatchArray | null {
  for (const m of rest.matchAll(pattern)) if (accept(m)) return m;
  return null;
}

/** "30 kg per bag", "30kg ka bag", "1 bag = 30 kg", "bag me 30 kg": the pack and what it holds. Returns the text without it. */
export function takePack(rest: string, hint = ""): { found: PackFound | null; rest: string } {
  const forms: { pattern: RegExp; size: number; measure: number; pack: number; hinted?: boolean }[] = [
    { pattern: new RegExp("\\b" + NUM + "\\s*" + WORD + "\\s*" + CONNECT + "\\s*(?:(?:ek|1)\\s+)?" + WORD + "\\b", "gi"), size: 1, measure: 2, pack: 3 },
    { pattern: new RegExp("\\b(?:ek|1)\\s+" + WORD + "\\s*(?:=|me|mein|mai|of|ka|hota hai|mein hota hai)?\\s*" + NUM + "\\s*" + WORD + "\\b", "gi"), size: 2, measure: 3, pack: 1 },
    { pattern: new RegExp("\\b" + WORD + "\\s*(?:=|me|mein|mai|of|ka size|ka weight|size|weight)\\s*" + NUM + "\\s*" + WORD + "\\b", "gi"), size: 2, measure: 3, pack: 1 },
  ];
  // "50 kg bori, 2400 rs per bori": the pack word follows its size directly when the rate names it too.
  if (hint) forms.push({ pattern: new RegExp("\\b" + NUM + "\\s*" + WORD + "\\s+(?:ka\\s+|wala\\s+)?" + WORD + "\\b", "gi"), size: 1, measure: 2, pack: 3, hinted: true });
  for (const form of forms) {
    const m = firstMatch(rest, form.pattern, (x) => {
      const measure = unitOf(x[form.measure] ?? "");
      const pack = unitOf(x[form.pack] ?? "");
      return validPack(measure, pack) && isMeasure(measure) && Number(x[form.size]) > 0 && (!form.hinted || pack === hint);
    });
    if (m) {
      return { found: { packUnit: unitOf(m[form.pack]!), packSize: Number(m[form.size]), baseUnit: unitOf(m[form.measure]!) }, rest: rest.replace(m[0], " ") };
    }
  }
  return { found: null, rest };
}

/** "per bag 250 rupaye", "bag ka rate 250": a rate with the unit it is for. */
export function takeRatePer(rest: string): { rate: number | null; unit: string; purchase: boolean; rest: string } {
  const forms: { pattern: RegExp; unit: number; rate: number }[] = [
    { pattern: new RegExp("(?:\\bper\\b|\\/|\\bhar\\b|\\bek\\b|\\beach\\b)\\s*" + WORD + "\\s*(?:ka\\s+)?(?:rate|price|bhav|bhaav|daam)?\\s*[:=]?\\s*(?:rs\\.?|₹)?\\s*" + NUM + "(?:\\s*" + RS + ")?(?=\\s|$)", "gi"), unit: 1, rate: 2 },
    { pattern: new RegExp("\\b" + WORD + "\\s*(?:ka|ki|ke)\\s*(?:rate|price|bhav|bhaav|daam)\\s*[:=]?\\s*(?:rs\\.?|₹)?\\s*" + NUM + "(?:\\s*" + RS + ")?(?=\\s|$)", "gi"), unit: 1, rate: 2 },
  ];
  for (const form of forms) {
    const m = firstMatch(rest, form.pattern, (x) => {
      if (!unitOf(x[form.unit] ?? "")) return false;
      const after = rest.slice((x.index ?? 0) + x[0].length).trim().split(/\s+/)[0] ?? "";
      return !unitOf(after);
    });
    if (m) {
      const before = rest.slice(0, m.index ?? 0);
      return { rate: num(m[form.rate]), unit: unitOf(m[form.unit]!), purchase: /(?:purchase|cost|kharid|buy)\s*(?:rate|price)?\s*[:=]?\s*$/i.test(before), rest: rest.replace(m[0], " ") };
    }
  }
  return { rate: null, unit: "", purchase: false, rest };
}

/** A left-over "per bag" or "/kg" after the rate itself was taken. */
export function takeRateUnit(rest: string): { unit: string; rest: string } {
  const m = firstMatch(rest, new RegExp("(?:\\bper\\b|\\/)\\s*" + WORD + "\\b", "gi"), (x) => Boolean(unitOf(x[1] ?? "")));
  return m ? { unit: unitOf(m[1]!), rest: rest.replace(m[0], " ") } : { unit: "", rest };
}

export type PackReading = { pack: PackFound | null; openUnit: string; rateUnit: string; lowUnit: string };

/** Puts the units read from a message into the spec: its unit, pack, and what its numbers are in. */
export function settlePack(spec: ItemSpec, reading: PackReading): void {
  const { pack, openUnit, rateUnit, lowUnit } = reading;
  const rates = (factor: number) => {
    if (spec.salePrice !== null) spec.salePrice = Math.round((spec.salePrice / factor) * 100) / 100;
    if (spec.purchasePrice !== null) spec.purchasePrice = Math.round((spec.purchasePrice / factor) * 100) / 100;
  };
  spec.packUnit = "";
  spec.packSize = null;
  spec.ratePer = "unit";
  if (pack) {
    spec.unit = pack.baseUnit;
    spec.packUnit = pack.packUnit;
    spec.packSize = pack.packSize;
    const info: PackInfo = { unit: spec.unit, packUnit: spec.packUnit, packSize: pack.packSize };
    if (openUnit && spec.opening !== null) spec.opening = toItemQty(spec.opening, openUnit, info) ?? spec.opening;
    if (lowUnit && spec.lowStock !== null) spec.lowStock = toItemQty(spec.lowStock, lowUnit, info) ?? spec.lowStock;
    if (!rateUnit || rateUnit === pack.packUnit) spec.ratePer = "pack";
    else {
      const factor = toItemQty(1, rateUnit, info);
      if (factor && factor !== 1) rates(factor);
    }
    return;
  }
  // "500 ml, 90 rs per ltr": the unit the rate is quoted in is the one stock is kept in.
  const sameKind = Boolean(openUnit && rateUnit && openUnit !== rateUnit && convertUnits(1, openUnit, rateUnit) !== null);
  if (sameKind) {
    if (spec.opening !== null) spec.opening = convertUnits(spec.opening, openUnit, rateUnit);
    if (spec.lowStock !== null) spec.lowStock = convertUnits(spec.lowStock, lowUnit || openUnit, rateUnit);
    spec.unit = rateUnit;
    return;
  }
  const base = openUnit || rateUnit || "pcs";
  spec.unit = base;
  if (rateUnit && rateUnit !== base) {
    const factor = convertUnits(1, rateUnit, base);
    if (factor !== null) rates(factor);
    else if (isMeasure(base) && !isMeasure(rateUnit)) {
      // "1200 kg ... 250 per bag" with no bag size: the draft asks how much a bag holds.
      spec.packUnit = rateUnit;
      spec.ratePer = "pack";
    }
  }
}

/** A correction to the pack: "30 kg ka bag", "bag 50 kg", "1 bag = 25 kg". Returns the text without the pack too. */
export function readPackEdit(text: string): { packUnit: string; packSize: number; unit: string; rest: string } | null {
  const spaced = " " + text.replace(/[,;]+/g, " ").replace(/(\d)([a-z])/gi, "$1 $2").replace(/\s+/g, " ").trim() + " ";
  const direct = takePack(spaced);
  if (direct.found) return { packUnit: direct.found.packUnit, packSize: direct.found.packSize, unit: direct.found.baseUnit, rest: direct.rest.trim() };
  // "bag 50 kg" / "bag 50kg": the pack word first, then what it holds.
  const loose = firstMatch(spaced, new RegExp("(?:^|\\s)" + WORD + "\\s+" + NUM + "\\s*" + WORD + "(?=\\s|$)", "gi"), (m) => validPack(unitOf(m[3] ?? ""), unitOf(m[1] ?? "")) && isMeasure(unitOf(m[3] ?? "")) && !isMeasure(unitOf(m[1] ?? "")));
  if (loose) return { packUnit: unitOf(loose[1]!), packSize: Number(loose[2]), unit: unitOf(loose[3]!), rest: spaced.replace(loose[0], " ").trim() };
  return null;
}

export type PackEdit = { packUnit?: string; packSize?: number; unit?: string; rateUnit?: string; salePrice?: number | null; purchasePrice?: number | null };

/** Applies a pack / rate-unit correction to a draft, keeping the numbers it already has meaning the same thing. */
export function applyPackEdit(spec: ItemSpec, edit: PackEdit): ItemSpec {
  const next: ItemSpec = { ...spec };
  const oldUnit = spec.unit || "pcs";
  if (edit.packUnit && edit.packSize) {
    const base = edit.unit || (spec.packUnit === edit.packUnit ? oldUnit : isMeasure(oldUnit) ? oldUnit : "");
    const inPacks = oldUnit === edit.packUnit;
    next.unit = base || oldUnit;
    next.packUnit = edit.packUnit;
    next.packSize = edit.packSize;
    if (inPacks) {
      // "1200 bag" then "30 kg ka bag": the 1200 bags stay 1200 bags.
      if (next.opening !== null) next.opening = Math.round(next.opening * edit.packSize * 1000) / 1000;
      if (next.lowStock !== null) next.lowStock = Math.round(next.lowStock * edit.packSize * 1000) / 1000;
      next.ratePer = "pack";
    } else if (spec.ratePer !== "pack" && !spec.packUnit) next.ratePer = "unit";
    else next.ratePer = spec.ratePer ?? "unit";
  }
  if (edit.rateUnit) {
    if (!hasPack(next) && !next.packUnit && edit.rateUnit !== next.unit && !isMeasure(edit.rateUnit)) {
      next.packUnit = edit.rateUnit;
      next.packSize = null;
      next.ratePer = "pack";
    } else if (edit.rateUnit === next.packUnit) next.ratePer = "pack";
    else if (edit.rateUnit === next.unit) next.ratePer = "unit";
    else if (hasPack(next) || isMeasure(edit.rateUnit)) {
      const factor = toItemQty(1, edit.rateUnit, { unit: next.unit, packUnit: next.packUnit, packSize: next.packSize ?? 0 });
      if (factor && factor !== 1) {
        if (edit.salePrice != null && next.salePrice !== null) next.salePrice = Math.round((next.salePrice / factor) * 100) / 100;
        if (edit.purchasePrice != null && next.purchasePrice !== null) next.purchasePrice = Math.round((next.purchasePrice / factor) * 100) / 100;
      }
      if (hasPack(next)) next.ratePer = "unit";
    }
  }
  return next;
}

export type AiItemRead = {
  name: string;
  unit?: string | null;
  packUnit?: string | null;
  packSize?: number | null;
  ratePer?: string | null;
  openUnit?: string | null;
  salePrice: number | null;
  purchasePrice?: number | null;
  opening: number | null;
  lowStock?: number | null;
};

/** A new-item draft from what the model read, with its unit and pack checked the same way the rules check them. */
export function specFromAi(read: AiItemRead): ItemSpec {
  const unit = unitOf(read.unit ?? "") || unitOf(read.openUnit ?? "") || "pcs";
  const packUnit = unitOf(read.packUnit ?? "");
  const size = typeof read.packSize === "number" && read.packSize > 0 ? read.packSize : 0;
  const spec: ItemSpec = {
    name: read.name,
    unit,
    salePrice: read.salePrice,
    purchasePrice: read.purchasePrice ?? null,
    opening: read.opening,
    lowStock: read.lowStock ?? null,
    hsn: "",
    gstRate: null,
    sku: "",
    category: "",
    aliases: [],
    packUnit: "",
    packSize: null,
    ratePer: "unit",
  };
  if (packUnit && size && validPack(unit, packUnit) && isMeasure(unit)) {
    spec.packUnit = packUnit;
    spec.packSize = size;
    spec.ratePer = read.ratePer === "unit" ? "unit" : "pack";
    const openUnit = unitOf(read.openUnit ?? "");
    if (openUnit && spec.opening !== null) spec.opening = toItemQty(spec.opening, openUnit, { unit, packUnit, packSize: size }) ?? spec.opening;
  }
  return spec;
}
