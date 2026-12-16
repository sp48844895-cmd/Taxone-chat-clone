/** Units, names and matching invoice lines to stock items. */

export type StockItemLite = { id: string; name: string; aliases: string[]; unit: string };

const UNITS: [RegExp, string][] = [
  [/^(pcs|pc|piece|pieces|nos|no|number|numbers|unit|units|qty)$/, "pcs"],
  [/^(kg|kgs|kilo|kilos|kilogram|kilograms)$/, "kg"],
  [/^(g|gm|gms|gram|grams|gramm)$/, "g"],
  [/^(ltr|ltrs|l|lt|litre|litres|liter|liters)$/, "ltr"],
  [/^(ml|mls|millilitre|milliliter)$/, "ml"],
  [/^(box|boxes|dabba|dabbe)$/, "box"],
  [/^(pkt|pkts|packet|packets|pack|packs|pouch)$/, "pkt"],
  [/^(dozen|dozens|dz|darjan|darjen)$/, "dozen"],
  [/^(bag|bags|bori|bora|bore|sack)$/, "bag"],
  [/^(mtr|mtrs|meter|meters|metre|metres|m)$/, "mtr"],
  [/^(set|sets)$/, "set"],
  [/^(btl|bottle|bottles|botal)$/, "bottle"],
  [/^(ton|tons|tonne|tonnes)$/, "ton"],
  [/^(qtl|quintal|quintals)$/, "qtl"],
  [/^(roll|rolls)$/, "roll"],
  [/^(ctn|carton|cartons|peti)$/, "carton"],
  [/^(pair|pairs|jodi)$/, "pair"],
  [/^(sqft)$/, "sqft"],
];

export const UNIT_LIST = ["pcs", "kg", "g", "ltr", "ml", "box", "pkt", "dozen", "bag", "mtr", "set", "bottle", "ton", "qtl", "roll", "carton", "pair", "sqft"];

/** "Pieces" -> "pcs", "KG" -> "kg"; "" when the word is not a unit. */
export function unitOf(word: string): string {
  const key = word.toLowerCase().replace(/[.,]$/, "");
  for (const [pattern, unit] of UNITS) if (pattern.test(key)) return unit;
  return "";
}

export function normalizeName(value: string): string {
  return value.toLowerCase().replace(/[^\p{L}\p{N}.]+/gu, " ").replace(/(?<!\d)\.|\.(?!\d)/g, " ").replace(/\s+/g, " ").trim();
}

export function cleanItemName(value: string): string {
  const name = value.replace(/[^\p{L}\p{N}&/ .+%()-]+/gu, " ").replace(/\s+/g, " ").trim().slice(0, 80);
  // Keep the name exactly as the customer typed it.
  return name;
}

function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  const row = Array.from({ length: b.length + 1 }, (_v, index) => index);
  for (let i = 1; i <= a.length; i += 1) {
    let prev = row[0]!;
    row[0] = i;
    for (let j = 1; j <= b.length; j += 1) {
      const temp = row[j]!;
      row[j] = Math.min(row[j]! + 1, row[j - 1]! + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = temp;
    }
  }
  return row[b.length]!;
}

/** 1 for the same name, about 0.9 when one name contains the other, lower for typos. */
export function nameScore(a: string, b: string): number {
  const x = normalizeName(a);
  const y = normalizeName(b);
  if (!x || !y) return 0;
  if (x === y || x.replace(/ /g, "") === y.replace(/ /g, "")) return 1;
  const single = (word: string) => (word.length > 3 && word.endsWith("s") && !word.endsWith("ss") ? word.slice(0, -1) : word);
  const xs = x.split(" ").map(single);
  const ys = y.split(" ").map(single);
  const shorter = xs.length <= ys.length ? xs : ys;
  const longer = xs.length <= ys.length ? ys : xs;
  if (shorter.join("").length >= 3 && shorter.every((word) => longer.includes(word))) return 0.9 - 0.02 * (longer.length - shorter.length);
  const joinedX = x.replace(/ /g, "");
  const joinedY = y.replace(/ /g, "");
  const ratio = 1 - levenshtein(joinedX, joinedY) / Math.max(joinedX.length, joinedY.length);
  const common = xs.filter((word) => word.length >= 3 && ys.includes(word)).length;
  const overlap = common / Math.max(xs.length, ys.length);
  return Math.max(ratio, overlap * 0.85);
}

export type ItemMatch<T extends StockItemLite> = { kind: "match"; item: T; score: number } | { kind: "ambiguous"; items: T[] } | { kind: "none" };

/**
 * Finds the item a message names. Only the same name (ignoring case, spacing and a plural s) or a
 * saved alias counts as a match. A name that is only similar is returned as a choice to ask about,
 * never swapped in silently.
 */
export function matchItem<T extends StockItemLite>(name: string, items: T[], threshold = 0.78): ItemMatch<T> {
  const scored = items
    .map((item) => ({ item, score: Math.max(nameScore(name, item.name), ...item.aliases.map((alias) => nameScore(name, alias))) }))
    .filter((entry) => entry.score >= threshold)
    .sort((a, b) => b.score - a.score);
  if (!scored.length) return { kind: "none" };
  const same = scored.filter((entry) => entry.score === 1);
  if (same.length === 1) return { kind: "match", item: same[0]!.item, score: 1 };
  return { kind: "ambiguous", items: scored.slice(0, 4).map((entry) => entry.item) };
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^\u0024{}()|[\]\\]/g, "\\$&");
}

/**
 * Known items written in an invoice message with a quantity: "10 Maggi", "10 pcs Maggi",
 * "Maggi 10 pcs", "Maggi x 10", "10 Maggi @12". A bare number after the name with no unit is not taken.
 */
export function itemsInText<T extends StockItemLite>(text: string, items: T[]): { item: T; qty: number; rate: number | null; unit: string }[] {
  const lower = " " + normalizeName(text.replace(/@/g, " at ").replace(/(\d)(x)(\s)/gi, "$1 x$3")) + " ";
  const found: { item: T; qty: number; rate: number | null; unit: string; at: number }[] = [];
  const names = items
    .flatMap((item) => [item.name, ...item.aliases].map((name) => ({ item, key: normalizeName(name) })))
    .filter((entry) => entry.key.length >= 2)
    .sort((a, b) => b.key.length - a.key.length);
  const taken: [number, number][] = [];
  for (const { item, key } of names) {
    if (found.some((entry) => entry.item.id === item.id)) continue;
    const pattern = new RegExp(
      "(?<= )(?:(\\d+(?:\\.\\d+)?) (?:([a-z]+) )?)?" + escapeRegex(key).replace(/ /g, " ") + "(?: (?:x )?(\\d+(?:\\.\\d+)?) ([a-z]+))?(?: (?:at|rate) (\\d+(?:\\.\\d+)?))?(?= )",
      "g",
    );
    for (const m of lower.matchAll(pattern)) {
      const start = m.index ?? 0;
      const end = start + m[0].length;
      if (taken.some(([a, b]) => start < b && end > a)) continue;
      const before = m[1] && (!m[2] || unitOf(m[2])) ? Number(m[1]) : null;
      const after = m[3] && m[4] && (unitOf(m[4]) || m[4] === "x") ? Number(m[3]) : null;
      const qty = before ?? after;
      const unit = before !== null ? unitOf(m[2] ?? "") : unitOf(m[4] ?? "");
      if (!qty || qty <= 0 || qty > 1e7) continue;
      taken.push([start, end]);
      found.push({ item, qty, rate: m[5] ? Number(m[5]) : null, unit, at: start });
      break;
    }
  }
  return found.sort((a, b) => a.at - b.at).map(({ item, qty, rate, unit }) => ({ item, qty, rate, unit }));
}
