import { isAffirmativeConfirm, isNegativeCancel } from "@/lib/desk/confirm";

import { cleanItemName, unitOf } from "./match";
import { readAddIntent } from "./parse";
import type { SpecEdit } from "./parse";

/**
 * A new stock item written as a normal sentence, with spelling mistakes:
 * "bottoles hai per bottlers 12 rupes and i have 2000 bottols" -> Bottles, 12 per bottle, 2000 bottles.
 * "mere paas 500 bag cement hai 350 rupaye ka" -> Cement, 350, 500 bag.
 * Used while a new item is being made (the owner already said "add stock"), so it may be looser
 * than the commands that start a stock message.
 */

const RUPEE = "(?:rs\\.?|₹|rupees?|rupes|rupaye?|rupay|rupiya|rupya|rupye|rp)";

/** Common misspellings of unit words. */
const UNIT_TYPOS: [RegExp, string][] = [
  [/^bo(?:t+)(?:o|e)?l+e?(?:r?s?|es)$|^botls$|^botles$|^bottls$|^btls$/, "bottle"],
  [/^pic(?:es|s|ces)?$|^peices$|^pices$|^peices$|^peices$/, "pcs"],
  [/^killo?s?$|^kiloo?s?$/, "kg"],
  [/^ltrs?$|^liters?$|^litres?$/, "ltr"],
  [/^pac?kets?$|^pakets?$/, "pkt"],
  [/^baggs?$|^begs?$/, "bag"],
  [/^boxx?es$|^boxs$/, "box"],
  [/^dojens?$|^darjans?$/, "dozen"],
];

export function looseUnit(word: string): string {
  const known = unitOf(word);
  if (known) return known;
  const key = word.toLowerCase().replace(/[^a-z]/g, "");
  if (!key) return "";
  for (const [pattern, unit] of UNIT_TYPOS) if (pattern.test(key)) return unit;
  return "";
}

function editDistance(a: string, b: string): number {
  const row = Array.from({ length: b.length + 1 }, (_v, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    let prev = row[0]!;
    row[0] = i;
    for (let j = 1; j <= b.length; j += 1) {
      const tmp = row[j]!;
      row[j] = Math.min(row[j]! + 1, row[j - 1]! + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = tmp;
    }
  }
  return row[b.length]!;
}

/** Unit words that are also what people call the item: bottles, bags, boxes... */
const CONTAINER_UNIT: Record<string, string> = { bottle: "Bottles", bag: "Bags", box: "Boxes", pkt: "Packets", carton: "Cartons", dozen: "Dozens", roll: "Rolls", set: "Sets", pair: "Pairs" };

function titleCase(value: string): string {
  return value
    .split(" ")
    .map((word) => (word ? word[0]!.toUpperCase() + word.slice(1) : word))
    .join(" ");
}

/** A name that is a misspelt container word ("bottols") becomes the clean word ("Bottles"). */
function cleanName(name: string, unitWords: string[]): string {
  const parts = name.split(" ").filter(Boolean);
  if (parts.length === 1) {
    const unit = looseUnit(parts[0]!);
    if (unit && CONTAINER_UNIT[unit]) return CONTAINER_UNIT[unit]!;
  }
  // "bottoles" as a name when the sentence talks about bottles.
  if (parts.length === 1 && unitWords.length) {
    const target = unitWords.find((word) => editDistance(parts[0]!.toLowerCase(), word.toLowerCase()) <= 2);
    if (target) {
      const unit = looseUnit(target);
      if (unit && CONTAINER_UNIT[unit]) return CONTAINER_UNIT[unit]!;
    }
  }
  return titleCase(cleanItemName(name));
}

const FILLER = new Set([
  "hai", "hain", "he", "h", "ho", "tha", "and", "aur", "or", "i", "have", "has", "mere", "mera", "meri", "paas", "pass", "pas", "hamare", "humare",
  "per", "ka", "ki", "ke", "ko", "me", "mein", "each", "every", "ek", "one", "a", "an", "the", "is", "are", "of", "for", "with", "wala", "wale", "wali",
  "rs", "₹", "rupee", "rupees", "rupes", "rupaye", "rupay", "rupiya", "rupya", "rupye", "rp", "rate", "price", "daam", "dam", "bhav", "kimat", "keemat", "mrp",
  "stock", "opening", "qty", "quantity", "available", "total", "abhi", "currently", "now", "item", "items", "naam", "name", "iska", "uska", "ye", "yeh", "wo", "woh",
  "add", "karo", "kar", "do", "kardo", "banao", "bana", "please", "plz", "sale", "selling", "sell", "bechne", "bechte", "cost", "purchase", "low", "min", "minimum", "alert",
  "my", "we", "our", "in", "at", "only", "sirf", "bas", "to", "toh", "bhi", "rakho", "rakh", "likho", "hai.", "priced", "costs", "cost", "price.",
  "ak", "ek", "ekk", "k", "ko", "ka", "ki", "ke", "mujhe", "muje", "mere", "mereko", "mera", "meri", "karna", "karni", "karne", "dalna", "daalna", "naya", "nayi", "naye", "new", "kuch", "koi", "bhai", "yaar", "sir", "ji", "chahiye", "chahta",
]);

const num = (value: string | undefined) => {
  if (!value) return null;
  const parsed = Number(value.replace(/,/g, ""));
  return Number.isFinite(parsed) ? parsed : null;
};

export type NaturalItem = SpecEdit & { unitWords?: string[] };

/**
 * Reads a sentence about the new item. Returns null when it finds neither a rate nor a stock
 * number and the text is not just a name.
 */
export function readNaturalItem(text: string): NaturalItem | null {
  const value0 = text.trim().replace(/^(?:ok(?:ay)?|haan|yes|ji|please|plz)\b[\s,]*/i, "");
  let value = " " + value0.replace(/[,;:!?]+/g, " ").replace(/\s+/g, " ") + " ";
  if (!value.trim() || value.length > 240) return null;
  if (/\b(sale|sold|becha|bechi|purchase|khareeda|kharida|payment|receipt|kharcha|expense|income|mila|diya|paid|party|invoice|bill)\b/i.test(value) && !/\b(sale|selling|purchase|cost)\s*(rate|price)\b/i.test(value)) return null;
  const edit: NaturalItem = {};
  const unitWords: string[] = [];
  let unit = "";
  const take = (pattern: RegExp, apply: (m: RegExpMatchArray) => boolean | void) => {
    const m = value.match(pattern);
    if (!m) return false;
    if (apply(m) === false) return false;
    value = value.replace(m[0], " ");
    return true;
  };
  const noteUnit = (word: string | undefined) => {
    if (!word) return;
    const found = looseUnit(word);
    if (found) {
      unit = unit || found;
      unitWords.push(word);
    }
  };

  // Low stock: "low 20", "min stock 10".
  take(new RegExp("\\b(?:low|min|minimum|alert|reorder)\\s*(?:stock|level)?\\s*(?:=|:)?\\s*(\\d+(?:\\.\\d+)?)(?:\\s+([a-z]+))?", "i"), (m) => {
    edit.lowStock = num(m[1]);
  });
  // Purchase rate: "purchase 10", "cost price 300".
  take(new RegExp("\\b(?:purchase|cost|kharid)\\s*(?:rate|price)?\\s*(?:hai|=|:)?\\s*(?:rs\\.?|₹)?\\s*(\\d+(?:\\.\\d+)?)\\s*" + RUPEE + "?", "i"), (m) => {
    edit.purchasePrice = num(m[1]);
  });
  // "per bottlers 12 rupes", "per kg 50", "per bottle rs 12", "each 12".
  take(new RegExp("\\b(?:per|each|prati|har)\\s+([a-z]+)\\s*(?:ka|ki|ke)?\\s*(?:rs\\.?|₹)?\\s*(\\d+(?:\\.\\d+)?)\\s*" + RUPEE + "?", "i"), (m) => {
    edit.salePrice = num(m[2]);
    noteUnit(m[1]);
  });
  if (edit.salePrice === undefined)
    take(new RegExp("\\b(?:per|each)\\s+(?:rs\\.?|₹)?\\s*(\\d+(?:\\.\\d+)?)\\s*" + RUPEE + "?", "i"), (m) => {
      edit.salePrice = num(m[1]);
    });
  // "12 rs per bottle", "50 rupees per kg", "12/bottle".
  if (edit.salePrice === undefined) {
    take(new RegExp("(?:rs\\.?|₹)?\\s*(\\d+(?:\\.\\d+)?)\\s*" + RUPEE + "?\\s*(?:per|\\/)\\s*([a-z]+)", "i"), (m) => {
      if (!looseUnit(m[2]!) && !/^(piece|pc)$/i.test(m[2]!)) return false;
      edit.salePrice = num(m[1]);
      noteUnit(m[2]);
    });
  }
  // "rate 12", "price 250".
  if (edit.salePrice === undefined) {
    take(new RegExp("\\b(?:sale\\s+|selling\\s+)?(?:rate|price|mrp|daam|bhav)\\s*(?:hai|=|:)?\\s*(?:rs\\.?|₹)?\\s*(\\d+(?:\\.\\d+)?)", "i"), (m) => {
      edit.salePrice = num(m[1]);
    });
  }
  // "12 rupes", "350 rupaye ka".
  if (edit.salePrice === undefined) {
    take(new RegExp("(?:rs\\.?|₹)\\s*(\\d+(?:\\.\\d+)?)|(\\d+(?:\\.\\d+)?)\\s*" + RUPEE + "\\b(?:\\s*ka|\\s*ki|\\s*ke)?", "i"), (m) => {
      edit.salePrice = num(m[1] ?? m[2]);
    });
  }
  // Opening stock: "i have 2000 bottols", "mere paas 500 bag", "stock 1000", "2000 bottols hain".
  take(new RegExp("\\b(?:i\\s+have|we\\s+have|have|mere\\s+paas|mere\\s+pass|mere\\s+pas|hamare\\s+paas|stock|opening|qty|quantity)\\s*(?:hai|hain|=|:|of|me|mein)?\\s*(\\d+(?:\\.\\d+)?)\\s*([a-z]+)?", "i"), (m) => {
    edit.opening = num(m[1]);
    noteUnit(m[2]);
  });
  if (edit.opening === undefined) {
    take(/\b(\d+(?:\.\d+)?)\s*([a-z]+)\b/i, (m) => {
      if (!looseUnit(m[2]!)) return false;
      edit.opening = num(m[1]);
      noteUnit(m[2]);
    });
  }
  // A bare number left: rate when no rate yet, else stock.
  const bare = [...value.matchAll(/\b(\d+(?:\.\d+)?)\b/g)];
  for (const m of bare) {
    const n = num(m[1]);
    if (edit.salePrice === undefined && edit.salePrice !== null) edit.salePrice = n;
    else if (edit.opening === undefined) edit.opening = n;
    value = value.replace(m[0], " ");
  }

  const nameWords: string[] = [];
  for (const word of value.trim().split(/\s+/).filter(Boolean)) {
    const lower = word.toLowerCase().replace(/[^\p{L}\p{N}.]/gu, "");
    if (!lower) continue;
    if (FILLER.has(lower)) continue;
    const asUnit = looseUnit(lower);
    if (asUnit) {
      unitWords.push(word);
      // "500 bag cement": bag is the unit. "bottoles": bottles is the item itself.
      if (!CONTAINER_UNIT[asUnit] || nameWords.length === 0) {
        unit = unit || asUnit;
        if (CONTAINER_UNIT[asUnit]) nameWords.push(word);
        continue;
      }
      nameWords.push(word);
      continue;
    }
    nameWords.push(word);
  }
  // "500 bag cement": bag was taken with the stock number, so cement is the name and bag only the unit.
  const meaningful = nameWords.filter((word) => !(nameWords.length > 1 && CONTAINER_UNIT[looseUnit(word)] && looseUnit(word) === unit));
  const name = meaningful.join(" ").trim();
  if (name.length >= 2 && !/^\d+$/.test(name) && name.split(" ").length <= 4) edit.name = cleanName(name, unitWords);
  if (unit) edit.unit = unit;
  if (!edit.name && edit.salePrice === undefined && edit.opening === undefined && edit.purchasePrice === undefined && edit.lowStock === undefined) return null;
  if (edit.name !== undefined && edit.name.length < 2) delete edit.name;
  return edit;
}

/**
 * Whether a reply is a sentence describing the new item ("bottoles hai per bottlers 12 rupes and i have
 * 2000 bottols"), as opposed to a labelled edit ("unit bag", "rate 15"), a pack size ("30 kg ka bag"),
 * a stock movement ("cement 300 kg aaya"), or another command ("cash balance", "add stock cement").
 * Only sentence-style replies go through readNaturalItem; everything else keeps the existing readers.
 */
export function isNaturalItemSentence(text: string): boolean {
  const value = text.trim().replace(/\s+/g, " ");
  if (!value || value.length > 240) return false;
  if (isAffirmativeConfirm(value) || isNegativeCancel(value)) return false;
  // Labelled edits: "unit bag", "rate 15", "stock 500", "name cement", "ok rate 15 kar do".
  if (/^(?:ok(?:ay)?\s+|haan\s+)?(?:item\s+)?(?:ka\s+|iska\s+)?(?:unit|rate|price|mrp|stock|qty|quantity|naam|name|opening|low|min|hsn|gst|purchase|cost|sku|category|pack|alias(?:es)?)\b/i.test(value)) return false;
  // Pack sizes: "30 kg ka bag", "1 bori = 50 kg", "30kg per bag", "per bag 250 rupaye".
  if (/\b\d+(?:\.\d+)?\s*[a-z]*\s+(?:ka|ki|ke|=)\s+(?:ek\s+|1\s+)?[a-z]+\b/i.test(value) && /\b(?:ka|ki|ke|=)\s+(?:ek\s+|1\s+)?(?:bags?|bori|bora|box(?:es)?|packets?|pkt|cartons?|dabbe?|peti|bundles?)\b/i.test(value)) return false;
  if (/\b\d+(?:\.\d+)?\s*(?:kg|kgs|g|gm|ltr|l|ml)\s*(?:per|\/)\s*(?:bags?|bori|box|packet|pkt|carton)\b|\bper\s+(?:bags?|bori|box|packet|pkt|carton)\b/i.test(value)) return false;
  // Stock movements and transactions: "cement 300 kg aaya", "5000 ka maal becha".
  if (/\b(aaya|aaye|aayi|aya|aa gaya|aa gaye|gaya|gaye|gayi|nikla|nikle|nikala|bika|bike|bik gaya|becha|bechi|beche|sold|kharab|damage|toot|return|wapas)\b/i.test(value)) return false;
  // Other topics / commands.
  if (/\b(balance|report|summary|ledger|help|madad|menu|day\s*book|hisab|hisaab|dikhao|batao|bhejo|list|undo)\b/i.test(value)) return false;
  if (readAddIntent(value).add) return false;
  if (/^\s*(?:add|stock|items?|inventory|naya|new)\b/i.test(value) && !/\d/.test(value)) return false;
  const sentence =
    /\b(hai|hain|i\s+have|we\s+have|have|mere\s+paas|mere\s+pass|mere\s+pas|hamare\s+paas|and|aur)\b/i.test(value) ||
    /\b(?:per|each)\s+[a-z]+\s+(?:rs\.?\s*)?\d/i.test(value) ||
    /\b\d+(?:\.\d+)?\s*(?:rs\.?|rupees?|rupes|rupaye?|rupay)\s*(?:per|\/)\s*[a-z]+/i.test(value);
  return sentence;
}

const NAME_LABEL_FILLER = new Set([
  ...FILLER,
  "nam", "naam", "name", "item", "items", "mera", "mere", "meri", "mujhe", "ka", "ki", "ke", "ko", "hai", "hain", "h", "he", "ho",
  "rakho", "rakh", "likho", "likh", "bolo", "bol", "isko", "ye", "yeh", "wo", "woh", "iska", "uska", "k", "ak", "ek",
]);

/**
 * Fallback (AI offline) for the reply to "Item ka naam kya hai?". A container word such as
 * "bottles", "bottle", "box" or "bag" is the item's NAME here, not its unit, and filler words
 * ("mere item ka nam hai") are dropped. Numbers in the same reply are read as rate / stock.
 * Returns null when nothing usable is left, so the caller can ask again.
 */
export function readAwaitedItemName(text: string): SpecEdit | null {
  const value = text.trim().replace(/[,;:!?]+/g, " ").replace(/\s+/g, " ");
  if (!value || value.length > 160) return null;
  if (/^(?:unit|units)\b/i.test(value)) return null;
  const edit: SpecEdit = {};
  const words: string[] = [];
  const numbers: { n: number; unit: string; rate: boolean }[] = [];
  const tokens = value.split(" ");
  for (let i = 0; i < tokens.length; i += 1) {
    const raw = tokens[i]!;
    const lower = raw.toLowerCase().replace(/[^\p{L}\p{N}.]/gu, "");
    if (!lower) continue;
    const m = lower.match(/^(?:rs\.?|₹)?(\d+(?:\.\d+)?)(rs\.?|rupees?|rupaye|rupay)?$/);
    if (m) {
      const next = (tokens[i + 1] ?? "").toLowerCase();
      const rate = Boolean(m[2]) || /^(rs\.?|rupees?|rupaye|rupay|rupiya)$/.test(next) || /^(rs\.?|₹)/.test(raw.toLowerCase());
      const unitAfter = looseUnit(next);
      numbers.push({ n: Number(m[1]), unit: unitAfter, rate });
      continue;
    }
    if (/^(rs\.?|rupees?|rupaye|rupay|rupiya)$/.test(lower)) continue;
    if (NAME_LABEL_FILLER.has(lower)) continue;
    words.push(raw);
  }
  if (!words.length) return null;
  const nameWords: string[] = [];
  let unit = "";
  for (const w of words) {
    const u = looseUnit(w);
    if (u && nameWords.length > 0 && /^(pcs|piece|pieces|nos)$/i.test(u) ) { unit = unit || u; continue; }
    if (u && nameWords.length > 0 && numbers.some((x) => x.unit === u)) { unit = unit || u; continue; }
    nameWords.push(w);
  }
  if (!nameWords.length || nameWords.length > 4) return null;
  const name = nameWords.join(" ");
  if (name.length < 2) return null;
  edit.name = titleCase(name.replace(/[^\p{L}\p{N}&/. +%-]+/gu, " ").trim());
  for (const x of numbers) {
    if (x.rate && edit.salePrice === undefined) edit.salePrice = x.n;
    else if (!x.rate && x.unit && edit.opening === undefined) edit.opening = x.n;
    else if (edit.salePrice === undefined) edit.salePrice = x.n;
    else if (edit.opening === undefined) edit.opening = x.n;
    if (x.unit) unit = unit || x.unit;
  }
  if (unit) edit.unit = unit;
  return edit;
}
