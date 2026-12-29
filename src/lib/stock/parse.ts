import { readRange, type MoneyRange } from "@/lib/money/parse";

import { cleanItemName, normalizeName, unitOf, matchItem, type StockItemLite } from "./match";
import { readNaturalItem } from "./natural";
import { applyPackEdit, readPackEdit, settlePack, takePack, takeRatePer, takeRateUnit } from "./pack";
import { isMeasure, toItemQty } from "./units";

export type ItemSpec = {
  name: string;
  modelName?: string;
  unit: string;
  salePrice: number | null;
  purchasePrice: number | null;
  opening: number | null;
  lowStock: number | null;
  hsn: string;
  gstRate: number | null;
  sku: string;
  category: string;
  aliases: string[];
  /** True only after the user typed the HSN or approved a suggestion. */
  hsnConfirmed?: boolean;
  hsnSkipped?: boolean;
  hsnSuggested?: string;
  hsnPhase?: "" | "ask" | "options" | "category" | "confirm";
  /** A bag / box / carton and how many `unit` it holds. `unit` is what stock is kept in. */
  packUnit?: string;
  packSize?: number | null;
  /** Whether the rates are per "pack" or per "unit". */
  ratePer?: string;
};

export type ItemField = "modelName" | "salePrice" | "purchasePrice" | "lowStock" | "hsn" | "gstRate" | "unit" | "aliases" | "sku" | "category" | "name" | "pack";

export type StockCommand =
  | { kind: "add_item"; spec: ItemSpec }
  | { kind: "add_item_batch"; category: string; specs: ItemSpec[] }
  | { kind: "show"; name: string }
  | { kind: "list" }
  | { kind: "low" }
  | { kind: "value" }
  | { kind: "report"; range: MoneyRange }
  | { kind: "move"; dir: "IN" | "OUT"; name: string; qty: number; unit: string; rate: number | null; reason: string }
  | { kind: "adjust"; name: string; qty: number; unit?: string; reason: string }
  | { kind: "set"; name: string; field: ItemField; value: string | number | string[]; per?: string }
  | { kind: "delete_item"; name: string }
  | { kind: "undo" };

const NUM = "(\\d+(?:\\.\\d+)?)";

function num(value: string | undefined): number | null {
  if (!value) return null;
  const parsed = Number(value.replace(/,/g, ""));
  return Number.isFinite(parsed) ? parsed : null;
}

/** "Maggi 12 rs 100 pcs hsn 1902 gst 12 low 20 purchase 10" and similar. */
export function readItemSpec(text: string): ItemSpec | null {
  let rest = " " + text.replace(/,/g, " ").replace(/\s+/g, " ").trim() + " ";
  const spec: ItemSpec = { name: "", unit: "", salePrice: null, purchasePrice: null, opening: null, lowStock: null, hsn: "", gstRate: null, sku: "", category: "", aliases: [] };
  let openUnit = "";
  let rateUnit = "";
  let lowUnit = "";
  // The pack word the rate names ("2400 rs per bori") helps read "50 kg bori" when no "per" joins them.
  const hint = [...rest.matchAll(/(?:\bper\b|\/)\s*([a-z]+)/gi)].map((m) => unitOf(m[1] ?? "")).find((unit) => unit && !isMeasure(unit)) ?? "";
  const packTaken = takePack(rest, hint);
  rest = packTaken.rest;
  const ratePer = takeRatePer(rest);
  rest = ratePer.rest;
  if (ratePer.unit) {
    rateUnit = ratePer.unit;
    if (ratePer.purchase) spec.purchasePrice = ratePer.rate;
    else spec.salePrice = ratePer.rate;
  }
  // "Cement 1200kg 30kg per bag": once a pack is known, "1200kg" is a quantity, not part of the name.
  if (packTaken.found || rateUnit) rest = rest.replace(/(\d)([a-z]+)\b/gi, (all, digit: string, word: string) => (unitOf(word) ? digit + " " + word : all));
  const take = (pattern: RegExp, apply: (m: RegExpMatchArray) => void) => {
    const m = rest.match(pattern);
    if (m) {
      apply(m);
      rest = rest.replace(m[0], " ");
    }
  };
  take(/\balias(?:es)?\s*[:=]?\s+([^]+?)(?=\s+(?:hsn|gst|low|sku|category|cat|purchase|cost|sale|mrp|rate|opening)\b|\s*$)/i, (m) => (spec.aliases = m[1]!.split(/\s*(?:\/|\bor\b|;)\s*/i).map((alias) => alias.trim()).filter((alias) => alias.length >= 2)));
  take(/\b(?:category|cat)\s*[:=]?\s+([A-Za-z][\w&-]*(?:\s+[A-Za-z][\w&-]*)?)(?=\s+(?:hsn|gst|low|sku|purchase|cost|sale|mrp|rate|opening|\d)|\s*$)/i, (m) => (spec.category = cleanItemName(m[1]!)));
  take(/\bsku\s*[:=]?\s*([A-Za-z0-9_-]{2,30})/i, (m) => (spec.sku = m[1]!.toUpperCase()));
  take(/\bhsn\s*[:=]?\s*(\d{4,8})\b/i, (m) => (spec.hsn = m[1]!));
  take(new RegExp("\\bgst\\s*@?\\s*" + NUM + "\\s*%?|\\b" + NUM + "\\s*%\\s*(?:gst)?", "i"), (m) => (spec.gstRate = num(m[1] ?? m[2])));
  take(new RegExp("\\b(?:low|alert|min|minimum|reorder)\\s*(?:stock|level)?\\s*[:=]?\\s*" + NUM + "(?:\\s*([a-z]+)\\b)?", "i"), (m) => {
    spec.lowStock = num(m[1]);
    if (m[2] && unitOf(m[2])) lowUnit = unitOf(m[2]);
    else if (m[2]) rest += " " + m[2];
  });
  take(new RegExp("\\b(?:purchase|cost|kharid|buy|p\\.?rate|purchase rate|cost price)\\s*(?:rate|price)?\\s*[:=]?\\s*(?:rs\\.?|₹)?\\s*" + NUM, "i"), (m) => (spec.purchasePrice = num(m[1])));
  take(new RegExp("\\b(?:opening|stock|qty|quantity)\\s*[:=]?\\s*" + NUM + "(?:\\s+([a-z]+))?", "i"), (m) => {
    spec.opening = num(m[1]);
    if (m[2] && unitOf(m[2])) openUnit = unitOf(m[2]);
  });
  take(new RegExp(NUM + "\\s*(?:rs|₹|rupees|rupaye|rupay|/-)(?=\\s)", "i"), (m) => (spec.salePrice = num(m[1])));
  take(new RegExp("(?:\\b(?:sale|selling|mrp|rate|price|bechne)\\s*(?:rate|price)?\\s*[:=]?\\s*(?:rs\\.?|₹)?\\s*|(?:rs\\.?|₹|@)\\s*)" + NUM, "i"), (m) => (spec.salePrice = spec.salePrice ?? num(m[1])));
  // "350 per bag" / "350/bag": the rate for one unit.
  take(new RegExp(NUM + "\\s*(?:per|\\/)\\s*([a-z]+)\\b", "i"), (m) => {
    if (unitOf(m[2] ?? "")) {
      spec.salePrice = spec.salePrice ?? num(m[1]);
      rateUnit = rateUnit || unitOf(m[2] ?? "");
    } else {
      rest = rest.replace(m[0], " " + m[0].replace(/^\s+/, "") + " ");
    }
  });
  // "100 pcs" is the opening stock with its unit.
  for (const m of rest.matchAll(new RegExp(NUM + "\\s+([a-z]+)\\b", "gi"))) {
    if (unitOf(m[2]!) && spec.opening === null) {
      spec.opening = num(m[1]);
      openUnit = openUnit || unitOf(m[2]!);
      rest = rest.replace(m[0], " ");
      break;
    }
  }
  // Left-over "per pc" / "per bag" after cost and sale numbers were taken.
  let leftover = takeRateUnit(rest);
  while (leftover.unit) {
    rateUnit = rateUnit || leftover.unit;
    rest = leftover.rest;
    leftover = takeRateUnit(rest);
  }
  const words = rest.trim().split(/\s+/).filter(Boolean);
  const nameWords: string[] = [];
  const leftovers: string[] = [];
  for (const word of words) {
    const isNumber = /^\d+(\.\d+)?$/.test(word);
    const size = word.match(/^\d+(?:\.\d+)?([a-z]+)$/i);
    if (size && unitOf(size[1]!) && nameWords.length > 0 && leftovers.length === 0) {
      // "Surf Excel 1kg": a pack size written next to the name is part of the name.
      nameWords.push(word);
      continue;
    }
    if (isNumber) {
      leftovers.push(word);
      continue;
    }
    if (unitOf(word) && nameWords.length > 0 && (leftovers.length > 0 || !openUnit)) {
      // "Maggi 12 pcs" or "Maggi pcs": a unit word after the name is the unit, not part of the name.
      const after = words.slice(words.indexOf(word) + 1);
      if (leftovers.length > 0 || after.every((next) => /^\d/.test(next) || unitOf(next))) {
        openUnit = openUnit || unitOf(word);
        continue;
      }
    }
    if (/^(aur|and|or|tatha|with|saath|wala|wali|wale)$/i.test(word)) continue;
    if (leftovers.length === 0 || /^[a-z]/i.test(word)) nameWords.push(word);
  }
  // A lone number left over: price when none was given, else opening stock.
  for (const word of leftovers) {
    const value = num(word);
    if (value === null) continue;
    if (spec.salePrice === null) spec.salePrice = value;
    else if (spec.opening === null) spec.opening = value;
  }
  spec.name = cleanStockProductName(nameWords.join(" "));
  if (spec.name.length < 2) return null;
  settlePack(spec, { pack: packTaken.found, openUnit, rateUnit, lowUnit });
  return spec;
}

const IN_WORDS = /^(aaya|aaye|aayi|aya|aa gaya|aa gaye|aagaya|mila|mile|aaya hai|in|add|jama|aa gya|aya hai|received|recd)$/i;
const OUT_WORDS = /^(gaya|gaye|gayi|nikla|nikle|nikali|nikala|bika|bike|biki|bik gaya|becha|beche|bechi|bech diya|bech di|sold|out|kharab|damage|damaged|toota|toot gaya|tuta|expire|expired|use|used|use hua|gum|lost|chori|return|wapas)$/i;

function reasonOf(word: string, rest: string): string {
  const lower = (word + " " + rest).toLowerCase();
  if (/kharab|damage|toot|tuta/.test(lower)) return "Damaged";
  if (/expire/.test(lower)) return "Expired";
  if (/gum|lost|chori/.test(lower)) return "Lost";
  if (/use/.test(lower)) return "Own use";
  if (/return|wapas/.test(lower)) return "Returned";
  if (/\bbik|\bbech|\bsold/.test(lower)) return "Sold (no invoice)";
  const reason = rest.replace(/^\s*(reason|kyunki|because|for)\s*[:-]?\s*/i, "").trim();
  return reason.slice(0, 120);
}

/** "50 Maggi aaya", "Maggi 50 aaya", "20 pcs Maggi kharab", "stock in Maggi 50 @10". */
function readMove(text: string, items: StockItemLite[]): StockCommand | null {
  const value = text.trim();
  const explicit = value.match(new RegExp("^stock\\s+(in|add|aaya|jodo|plus|out|kam|minus|nikala|less|remove)\\s+(.+?)\\s+" + NUM + "(?:\\s*([a-z]+))?(?:\\s*(?:@|rate|rs\\.?)\\s*" + NUM + ")?\\s*(.*)$", "i"));
  if (explicit) {
    const dir = /^(in|add|aaya|jodo|plus)$/i.test(explicit[1]!) ? "IN" : "OUT";
    return { kind: "move", dir, name: explicit[2]!.trim(), qty: num(explicit[3])!, unit: unitOf(explicit[4] ?? ""), rate: num(explicit[5]), reason: dir === "OUT" ? reasonOf("", (unitOf(explicit[4] ?? "") ? "" : explicit[4] ?? "") + " " + explicit[6]) || "Stock out" : explicit[6]!.trim().slice(0, 120) };
  }
  if (!items.length) return null;
  const pre = value.match(new RegExp("^" + NUM + "\\s+(?:([a-z]+)\\s+)?(.+?)\\s+(aa gaya|aa gaye|aa gya|bik gaya|toot gaya|use hua|aaya hai|aya hai|[a-z]+)\\b(.*)$", "i"));
  const post = value.match(new RegExp("^(.+?)\\s+" + NUM + "(?:\\s+([a-z]+))?\\s+(aa gaya|aa gaye|aa gya|bik gaya|toot gaya|use hua|aaya hai|aya hai|[a-z]+)\\b(.*)$", "i"));
  for (const m of [pre ? { qty: pre[1], unit: pre[2], name: pre[3], verb: pre[4], rest: pre[5] } : null, post ? { qty: post[2], unit: post[3], name: post[1], verb: post[4], rest: post[5] } : null]) {
    if (!m || !m.name || !m.verb) continue;
    let name = m.name;
    if (m.unit && !unitOf(m.unit)) name = m.unit + " " + name;
    const verb = m.verb.trim();
    const dir = IN_WORDS.test(verb) ? "IN" : OUT_WORDS.test(verb) ? "OUT" : null;
    if (!dir) continue;
    const found = matchItem(name, items);
    if (found.kind !== "match") continue;
    const rate = (m.rest ?? "").match(new RegExp("(?:@|rate|rs\\.?)\\s*" + NUM, "i"));
    // "10 bori cement aaya Ramesh se 3500" is a purchase from a party, not a manual stock entry.
    const rest = (m.rest ?? "").replace(rate?.[0] ?? "", " ");
    if (/\b(se|ko|from|to|bill|invoice|udhar|party)\b|\d{3,}|₹/i.test(rest) || /\b(se|ko)$/i.test(name.trim())) continue;
    return {
      kind: "move",
      dir,
      name: found.item.name,
      qty: num(m.qty)!,
      unit: unitOf(m.unit ?? ""),
      rate: rate ? num(rate[1]) : null,
      reason: dir === "OUT" ? reasonOf(verb, (m.rest ?? "").replace(rate?.[0] ?? "", "")) || "Stock out" : "",
    };
  }
  return null;
}

/**
 * What a stock message means, or null when it is for the rest of the bot. Only explicit
 * stock / item words, or a quantity of an item the customer already has, are taken.
 */
const emptyItemSpec = (): ItemSpec => ({
  name: "",
  unit: "pcs",
  salePrice: null,
  purchasePrice: null,
  opening: null,
  lowStock: null,
  hsn: "",
  gstRate: null,
  sku: "",
  category: "",
  aliases: [],
});

/** Rate / qty phrases that must never stay in a parsed product name. */
export function cleanStockProductName(value: string): string {
  let name = value.replace(/[₹]/g, " ");
  name = name.replace(/\b(?:per|each|@)\s*(?:pc|pcs|piece|pieces|unit|units)\.?\b/gi, " ");
  name = name.replace(/\b(?:cost|purchase|sale|selling|sell|mrp)\b/gi, " ");
  name = name.replace(/\b(?:per|each)\b/gi, " ");
  name = name.replace(/[@,;:]+/g, " ");
  name = name.replace(/\.+$/g, "");
  name = cleanItemName(name).replace(/\.+$/g, "").trim();
  return name;
}

/** "Office Chair 100 pc, cost 1500 per pc" → "Office Chair". */
export function stockLineNameHint(line: string): string {
  const unmarked = stripStockListMarker(line.trim().replace(/\s+/g, " "));
  const m = unmarked.match(/^([\p{L}][\p{L}\p{N}&.'-]*(?:\s+[\p{L}][\p{L}\p{N}&.'-]*){0,5}?)\s+\d/u);
  return m?.[1] ? cleanStockProductName(m[1]) : "";
}

function specFromProductLine(line: string, category: string): ItemSpec | null {
  const normalized = line.trim().replace(/\s+/g, " ");
  if (!normalized || !/^\d/.test(normalized)) return null;
  const unmarked = stripStockListMarker(normalized);
  const natural = readNaturalItem(unmarked);
  let spec: ItemSpec | null = null;
  if (natural?.name && (natural.salePrice != null || natural.opening != null)) {
    spec = applySpecEdit(emptyItemSpec(), natural);
    spec.name = cleanStockProductName(spec.name);
  }
  const parsed = readItemSpec(unmarked);
  if (parsed?.name && parsed.name.length >= 2) {
    if (!spec || (parsed.salePrice != null && spec.salePrice == null)) spec = { ...emptyItemSpec(), ...parsed, name: cleanStockProductName(parsed.name) };
    else if (spec && parsed.salePrice != null) spec.salePrice = parsed.salePrice;
    if (spec && parsed.opening != null && spec.opening == null) spec.opening = parsed.opening;
  }
  if (spec) {
    const hinted = stockLineNameHint(unmarked);
    spec.name = hinted && hinted.length >= 2 && !isFillerItemName(hinted) ? hinted : cleanStockProductName(spec.name);
  }
  if (!spec?.name || spec.name.length < 2 || isFillerItemName(spec.name)) return null;
  if (category && !spec.category) spec.category = category;
  if (spec.unit === "unit") spec.unit = "pcs";
  return spec;
}

/** Multi-line "add item" with a header (category) and qty/rate lines below. */
export function readMultiLineAddItems(text: string): { category: string; specs: ItemSpec[] } | null {
  if (!/\n/.test(text)) return null;
  const lines = text.split(/\n/).map((line) => line.trim()).filter(Boolean);
  if (lines.length < 2) return null;
  const firstIntent = readAddIntent(lines[0]!.replace(/\s+/g, " "));
  if (!firstIntent.add && !readAddIntent(lines.join(" ").replace(/\s+/g, " ")).add) return null;
  const productLines = firstIntent.add ? lines.slice(1) : lines;
  if (!productLines.length) return null;
  const category = firstIntent.add && firstIntent.rest ? cleanItemName(firstIntent.rest) : "";
  const specs: ItemSpec[] = [];
  for (const line of productLines) {
    const spec = specFromProductLine(line, category);
    if (spec) specs.push(spec);
  }
  if (!specs.length) return null;
  if (specs.length === 1 && !firstIntent.add) return null;
  return { category, specs };
}

/** "1. Office Chair 100 pc" → "Office Chair 100 pc" so numbered WhatsApp lists parse as names. */
export function stripStockListMarker(line: string): string {
  return line.replace(/^\d{1,3}[\.)]\s+/, "").trim();
}

type MultiStockReader = (text: string) => { category: string; specs: ItemSpec[] } | null;

let multiStockReader: MultiStockReader | null = null;

/** Wired from multi-add.ts so parse.ts never `require()`s a sibling ESM module. */
export function setMultiStockReader(reader: MultiStockReader): void {
  multiStockReader = reader;
}

export function readStockCommand(text: string, items: StockItemLite[], now: Date): StockCommand | null {
  const multi = multiStockReader?.(text);
  if (multi && multi.specs.length >= 2) {
    return { kind: "add_item_batch", category: multi.category, specs: multi.specs };
  }
  const batch = readMultiLineAddItems(text);
  if (batch && batch.specs.length >= 1 && (batch.specs.length > 1 || /\n/.test(text.trim()))) {
    return { kind: "add_item_batch", category: batch.category, specs: batch.specs };
  }
  const value = text.trim().replace(/\s+/g, " ");
  if (!value || value.length > 1200) return null;
  const lower = value.toLowerCase();
  if (/^(undo stock|stock undo)$/.test(lower)) return { kind: "undo" };
  const created = readAddIntent(value);
  if (created.add && !QUERY_AFTER_NOUN.test(created.rest) && !/\b(?:report|value|list|adjust|delete|hatao|remove|undo)\b|\b(?:low stock|stock low)\b/i.test(created.rest)) {
    const spec = created.rest ? readItemSpec(created.rest) : null;
    if (spec) return { kind: "add_item", spec };
    return { kind: "add_item", spec: { name: "", unit: "pcs", salePrice: null, purchasePrice: null, opening: null, lowStock: null, hsn: "", gstRate: null, sku: "", category: "", aliases: [] } };
  }
  if (/^(stock|items?|item list|items list|stock list|stock dikhao|stock batao|maal list|saara stock|sara stock|all stock|inventory|stock items)\s*[?.!]*$/.test(lower)) return { kind: "list" };
  if (/^(low stock|stock low|kam stock|stock kam|low|khatam|kya khatam ho raha hai|reorder|low items|stock khatam)\s*[?.!]*$/.test(lower) || /^(kaunsa|kya|kon sa|which)\s.*(khatam|kam|low)/.test(lower)) return { kind: "low" };
  if (/^(stock|maal|inventory)\s+(value|valuation|ki value|ka value|kitne ka hai|worth|amount|kitne ka)\s*[?.!]*$/.test(lower) || /^(stock|maal) (kitne|kitna) (ka|ki)/.test(lower)) return { kind: "value" };
  const report = value.match(/^(?:stock|inventory|maal)\s+(?:report|summary|movement|movements|hisab|hisaab)\b(.*)$/i) ?? value.match(/^(?:fast|slow)\s+(?:moving|movers?|items?)\b(.*)$/i);
  if (report) return { kind: "report", range: readRange(report[1] || "is mahine", now) };
  const adjust = value.match(new RegExp("^(?:stock|item)\\s+(?:adjust|set|sahi|correct|update|theek|fix)\\s+(.+?)\\s+(?:=|to\\s+)?" + NUM + "(?:\\s*([a-z]+))?\\s*(.*)$", "i"));
  if (adjust) {
    const unit = unitOf(adjust[3] ?? "");
    return { kind: "adjust", name: adjust[1]!.trim(), qty: num(adjust[2])!, ...(unit ? { unit } : {}), reason: ((unit ? "" : (adjust[3] ?? "") + " ") + adjust[4]!).trim().slice(0, 120) || "Physical count" };
  }
  const rate = value.match(new RegExp("^item\\s+(purchase rate|purchase price|purchase|cost price|cost|kharid rate|buy rate|sale rate|sale price|selling price|selling|mrp|rate|price)\\s+(.+?)\\s+(?:rs\\.?|₹)?\\s*" + NUM + "\\s*(?:rs|₹|/-)?(?:\\s*(?:per|/)\\s*([a-z]+))?$", "i"));
  if (rate && (!rate[4] || unitOf(rate[4]))) {
    const field = /purchase|cost|kharid|buy/i.test(rate[1]!) ? "purchasePrice" : "salePrice";
    return { kind: "set", name: rate[2]!.trim(), field, value: num(rate[3])!, ...(rate[4] ? { per: unitOf(rate[4]) } : {}) };
  }
  const packSet = value.match(/^item\s+(?:pack|bag|size)\s+(.+?)\s+((?:\d.*|(?:[a-z]+)\s+\d.*))$/i);
  if (packSet) {
    const edit = readPackEdit(packSet[2]!);
    if (edit) return { kind: "set", name: packSet[1]!.trim(), field: "pack", value: edit.packUnit + "|" + edit.packSize + "|" + edit.unit };
  }
  const set = value.match(/^item\s+(low|alert|min|minimum|reorder|hsn|gst|unit|alias|aliases|sku|category|rename|naam)\s+(.+?)\s+(?:to\s+|=\s*)?([^\s].*)$/i);
  if (set) {
    const word = set[1]!.toLowerCase();
    const raw = set[3]!.trim();
    if (/^(low|alert|min|minimum|reorder)$/.test(word) && num(raw.replace(/\s*[a-z]+$/i, "")) !== null) return { kind: "set", name: set[2]!, field: "lowStock", value: num(raw.replace(/\s*[a-z]+$/i, ""))! };
    if (word === "hsn" && /^\d{4,8}$/.test(raw)) return { kind: "set", name: set[2]!, field: "hsn", value: raw };
    if (word === "gst" && num(raw.replace(/%$/, "")) !== null) return { kind: "set", name: set[2]!, field: "gstRate", value: num(raw.replace(/%$/, ""))! };
    if (word === "unit" && unitOf(raw)) return { kind: "set", name: set[2]!, field: "unit", value: unitOf(raw) };
    if (word.startsWith("alias")) return { kind: "set", name: set[2]!, field: "aliases", value: raw.split(/\s*(?:,|\/|;)\s*/).filter((alias) => alias.length >= 2) };
    if (word === "sku") return { kind: "set", name: set[2]!, field: "sku", value: raw.toUpperCase().slice(0, 30) };
    if (word === "category") return { kind: "set", name: set[2]!, field: "category", value: cleanItemName(raw) };
    if (word === "rename" || word === "naam") return { kind: "set", name: set[2]!, field: "name", value: cleanItemName(raw) };
  }
  const del = value.match(/^item\s+(?:delete|hatao|remove|mitao|hata do)\s+(.+)$/i) ?? value.match(/^(?:delete|remove) item\s+(.+)$/i);
  if (del) return { kind: "delete_item", name: del[1]!.trim() };
  const move = readMove(value, items);
  if (move) return move;
  const natural = readItemSetNatural(value, items);
  if (natural) return natural;
  const free = readFreeItem(value);
  if (free) return { kind: "add_item", spec: free };
  const show = value.match(/^(?:stock|item)\s+(?:of\s+|check\s+|kitna\s+)?(.+?)\s*[?.!]*$/i);
  if (show && !/^(report|value|list|low)\b/i.test(show[1]!)) return { kind: "show", name: show[1]! };
  const asked = value.match(/^(.+?)\s+(?:ka|ki|ke)\s+(?:stock|maal)\s*(?:kitna|kitni|kitne|batao|hai|dikhao)?\s*(?:hai)?\s*[?.!]*$/i) ?? value.match(/^(.+?)\s+(?:kitna|kitni|kitne)\s+(?:bacha|bachi|bache|hai|pada|padi)\b.*$/i);
  if (asked && matchItem(asked[1]!, items).kind !== "none") return { kind: "show", name: asked[1]! };
  return null;
}

// ---------- natural "add item" wording ----------

const NOUN = /^(items?|products?|product|saman|saamaan)$/i;
const STOCK_WORD = /^(stock|stocks|inventory)$/i;
const VERB1 = /^(add|adds|create|creates|bana|banao|banaa|banana|banani|banaye|banayein|banaiye|banaen|bnana|bnao|bnado|jodo|jode|jod|jodiye|jodna|daalo|dalo|daal|dal|daalna|dalna|daaliye|daliye|daale|dale|daalen|insert)$/i;
const VERB2 = /^(do|de|dena|dijiye|dijie|dijiyega|dejiye|lo|lena|hai|hain|karo|kar|kardo|krdo|karna|kijiye|kare|dein|den)$/i;
const HELPER = /^(karo|kar|kardo|krdo|karna|karni|karne|kijiye|kariye|kare|kar\s?do|do|de|dena|dijiye|dijie|lo|lena|please|plz|pls|zara|jara|bhai|yaar|ji|sir|ek|ak|ekk|one|na|bhi|ab|abhi|to|toh|mujhe|muje|mera|meri|hamara|humara|hum|ham|naya|nayi|naye|a|an|the|kuch|haan|han|ha|woh|wo|ye|yeh|arre|are|sun|koi|thoda|tha|thi|the|hai|hain|he|ho|h)$/i;
/** Hindi / Hinglish pronouns and request words that are never an item name ("stock add karna hai mere ko"). */
const PRONOUN_FILLER = /^(mere|mereko|mujhko|mujh|muje|mujhe|humko|hume|humein|hamein|hamko|apne|apna|apni|aap|aapko|aapka|karni|karne|krni|chahiye|chahie|chaiye|chahta|chahti|chahte|bro|maal|dalna|daalna|rakhna|banana|bnana|jodna)$/i;
const LINK = /^(me|mein|main|mai|m|k|ka|ki|ke|ko|par|pe|andar|andher|list|mee)$/i;
const POLITE = /^(please|plz|pls|zara|jara|bhai|yaar|ji|sir)$/i;
const QUERY_AFTER_NOUN = /^(report|value|list|low|kitna|kitni|kitne|dikhao|batao|check|dekho|adjust|in|out|delete|hatao|remove|undo)\b/i;

function tokensOf(text: string): string[] {
  return text.replace(/[,:;!?]+/g, " ").replace(/\s+/g, " ").trim().split(" ").filter(Boolean);
}

const bare = (word: string) => word.replace(/[^\p{L}\p{N}.@%₹/-]/gu, "");

export type AddIntent = { add: boolean; rest: string; hasNoun: boolean; strong: boolean };

/**
 * Whether a message asks to add / make a new item, in any word order, and what is left of it
 * once the command and filler words are removed.
 */
export function readAddIntent(text: string): AddIntent {
  const tokens = tokensOf(text).map(bare).filter(Boolean);
  const drop = new Array<boolean>(tokens.length).fill(false);
  let hasNoun = false;
  let hasStockWord = false;
  let verb = false;
  let strong = false;
  for (let i = 0; i < tokens.length; i += 1) {
    const word = tokens[i]!.toLowerCase();
    if (NOUN.test(word)) {
      hasNoun = true;
      drop[i] = true;
    } else if (STOCK_WORD.test(word)) {
      hasStockWord = true;
      drop[i] = true;
    }
  }
  // "stock in / stock out / stock add Maggi 50" moves an existing item; only "stock add" with an item word is a new item.
  const joined = tokens.join(" ");
  // "stock add cement" / "stock add karo cement" / "stock add karo": adding a new item, not a stock-in movement.
  const stockAddNew = /^(stock|inventory)\s+(add|jodo)\b/i.test(joined) && !/\d/.test(joined);
  const stockMove = !hasNoun && !stockAddNew && /^(stock|inventory)\s+(in|out|add|kam|minus|plus|nikala|less|remove)\b/i.test(joined);
  for (let i = 0; i < tokens.length; i += 1) {
    if (drop[i]) continue;
    const word = tokens[i]!.toLowerCase();
    const next = (tokens[i + 1] ?? "").toLowerCase();
    if (VERB1.test(word)) {
      if (stockMove && /^(in|out|add)$/.test(word)) continue;
      verb = true;
      drop[i] = true;
      if (/^(daalo|dalo|daal|dal|daalna|dalna|daaliye|daliye|daale|dale|daalen|insert)$/.test(word)) strong = true;
      if (next && VERB2.test(next) && !drop[i + 1]) {
        drop[i + 1] = true;
        const third = (tokens[i + 2] ?? "").toLowerCase();
        if (/^(hai|hain)$/.test(next) === false && /^(hai|hain)$/.test(third)) drop[i + 2] = true;
      }
    } else if (/^(naya|nayi|naye|new)$/.test(word) && (NOUN.test(next) || STOCK_WORD.test(next) || /^(naya|nayi|naye)$/.test(word))) {
      // "naya item" / "new item": the word marks a new item. "New Balance" stays a name.
      verb = true;
      drop[i] = true;
    }
  }
  const rest: string[] = [];
  for (let i = 0; i < tokens.length; i += 1) {
    if (drop[i]) continue;
    const word = tokens[i]!.toLowerCase();
    const packWord = LINK.test(word) && Boolean(unitOf((tokens[i - 1] ?? "").replace(/^\d+(?:\.\d+)?/, ""))) && Boolean(unitOf(tokens[i + 1] ?? ""));
    if ((hasNoun || hasStockWord) && !packWord && (HELPER.test(word) || PRONOUN_FILLER.test(word) || LINK.test(word) || POLITE.test(word))) continue;
    if (/^per$/i.test(word) && !unitOf(tokens[i + 1] ?? "")) continue;
    rest.push(tokens[i]!);
  }
  const add = verb && (hasNoun || hasStockWord) && !stockMove;
  return { add, rest: rest.join(" "), hasNoun, strong };
}

/** Removes command and filler words from a name typed as a correction. */
export function cleanNameWords(text: string): string {
  const words = tokensOf(text).map(bare).filter(Boolean);
  const filler = (word: string) => {
    const w = word.toLowerCase();
    return NOUN.test(w) || STOCK_WORD.test(w) || HELPER.test(w) || PRONOUN_FILLER.test(w) || /^(karo|kar|kardo|krdo|karna|add|bana|banao|naya|new|nahi|nahin|nhi|wo|woh|ye|yeh|naam|name|iska|uska|hai|hain|bol|bolo|likho|likh|rakho|rakh|the|a|naam\?)$/.test(w) || /^(me|mein|ka|ki|ke|ko)$/.test(w);
  };
  let start = 0;
  let end = words.length;
  while (start < end && filler(words[start]!)) start += 1;
  while (end > start && filler(words[end - 1]!)) end -= 1;
  return words.slice(start, end).join(" ");
}

export type SpecEdit = Partial<Pick<ItemSpec, "name" | "unit" | "salePrice" | "purchasePrice" | "opening" | "lowStock" | "hsn" | "gstRate" | "sku" | "category" | "packUnit" | "packSize">> & {
  /** What a rate in this edit is per ("rate 260 per bag"). */
  rateUnit?: string;
  /** What the stock number in this edit is in ("stock 40 bag"). */
  openUnit?: string;
};

const NUMRE = "(\\d+(?:\\.\\d+)?)";

/** A correction to a pending new-item draft: "naam Cement", "Karo cement nahi Cement hai wo", "rate 260", "stock 1000", "unit bag". */
export function readSpecEdit(text: string): SpecEdit | null {
  let value = text.trim().replace(/\s+/g, " ").replace(/[.!]+$/, "");
  if (!value) return null;
  // A sale, purchase, payment or kharcha message is a new entry, not a correction.
  if (/\b(sale|sold|purchase|becha|bechi|khareeda|kharida|payment|receipt|kharcha|expense|income|mila|mile|diya|diye|bheja|paid|party|client|invoice|bill)\b/i.test(value) && !/^\s*(purchase|cost|kharid)\s*(rate|price)/i.test(value)) return null;
  const edit: SpecEdit = {};
  const named = value.match(/^(?:item\s+)?(?:ka\s+|iska\s+)?(?:naam|name)\s*(?:hai|hoga|rakho|rakhiye|:|=|-)?\s+(.+)$/i) ?? value.match(/^(.+?)\s+(?:naam|name)(?:\s+(?:hai|rakho|rakh do|rakhiye))?$/i) ?? value.match(/^(?:rename|naam badlo|naam badal do|naam change)\s*(?:to|karo)?\s+(.+)$/i);
  if (named) {
    const name = cleanItemName(cleanNameWords(named[1]!));
    if (name.length >= 2 && !/^\d+$/.test(name)) return { name };
  }
  const corrected = value.match(/^(.*?)\s*\b(?:nahi|nahin|nhi|nai|not)\b\s*[,:]?\s*(.+)$/i);
  if (corrected) {
    let right = corrected[2]!.replace(/\b(?:hai|hain|he|wo|woh|ye|yeh|naam|name|likho|rakho|karo|bol|bolo)\b/gi, " ");
    const name = cleanItemName(cleanNameWords(right));
    right = right.trim();
    if (name.length >= 2 && !/\d/.test(right) && !/\b(rate|stock|unit|price|gst|hsn)\b/i.test(right)) return { name };
  }
  const packEdit = readPackEdit(value);
  if (packEdit) {
    edit.packUnit = packEdit.packUnit;
    edit.packSize = packEdit.packSize;
    edit.unit = packEdit.unit;
    value = packEdit.rest.replace(/\s+/g, " ").trim();
    if (!value) return edit;
  }
  const perRate = takeRatePer(" " + value + " ");
  if (perRate.unit && perRate.rate !== null) {
    if (perRate.purchase) edit.purchasePrice = perRate.rate;
    else edit.salePrice = perRate.rate;
    edit.rateUnit = perRate.unit;
    value = perRate.rest.replace(/\s+/g, " ").trim();
    if (!value) return edit;
  } else {
    const perUnit = takeRateUnit(" " + value + " ");
    if (perUnit.unit) {
      edit.rateUnit = perUnit.unit;
      value = perUnit.rest.replace(/\s+/g, " ").trim();
    }
  }
  const field = (pattern: RegExp) => value.match(pattern);
  const purchase = field(new RegExp("\\b(?:purchase|cost|kharid)\\s*(?:rate|price)?\\s*(?:hai|=|:)?\\s*(?:rs\\.?|₹)?\\s*" + NUMRE, "i"));
  if (purchase) edit.purchasePrice = num(purchase[1]);
  const rate = !purchase && field(new RegExp("(?:\\b(?:sale\\s+)?(?:rate|price|mrp|daam|dam|bhav|kimat|keemat)\\s*(?:hai|=|:)?\\s*(?:rs\\.?|₹)?\\s*|(?:rs\\.?|₹)\\s*)" + NUMRE + "|" + NUMRE + "\\s*(?:rs\\.?|rupees|rupaye|₹)(?=\\s|$)", "i"));
  if (rate) edit.salePrice = num(rate[1] ?? rate[2]);
  const opening = field(new RegExp("\\b(?:opening\\s+)?(?:stock|qty|quantity|opening)\\s*(?:hai|=|:)?\\s*" + NUMRE + "(?:\\s*([a-z]+)\\b)?|\\b" + NUMRE + "\\s+(?:pcs|kg|bag|box|ltr|piece|pieces)?\\s*(?:stock|hai stock)\\b", "i"));
  if (opening) {
    edit.opening = num(opening[1] ?? opening[3]);
    const word = opening[2] ?? "";
    if (word && unitOf(word) && !/^(unit|units|qty|no|nos|hai)$/i.test(word)) edit.openUnit = unitOf(word);
  }
  const low = field(new RegExp("\\b(?:low|alert|minimum|min)\\s*(?:stock|level)?\\s*(?:hai|=|:)?\\s*" + NUMRE, "i"));
  if (low) {
    edit.lowStock = num(low[1]);
    delete edit.opening;
  }
  const unit = field(/\b(?:unit|units)\s*(?:hai|=|:)?\s*([a-z]+)\b|\b(?:unit|units)\b/i) ?? null;
  if (unit) {
    const word = unit[1] && unitOf(unit[1]) ? unit[1] : (value.match(/\b([a-z]+)\s+unit\b/i)?.[1] ?? "");
    if (unitOf(word)) edit.unit = unitOf(word);
  } else {
    const only = value.match(/^(?:ye\s+|iska\s+)?([a-z]+)\s*(?:me|mein|hai|me hai|mein hai)?$/i);
    if (only && unitOf(only[1]!) && !/^(no|nos)$/i.test(only[1]!)) edit.unit = unitOf(only[1]!);
  }
  const hsn = field(/\bhsn\s*(?:hai|=|:)?\s*(\d{4,8})\b/i);
  if (hsn) edit.hsn = hsn[1]!;
  const gst = field(new RegExp("\\bgst\\s*(?:hai|=|:|@)?\\s*" + NUMRE + "\\s*%?|" + NUMRE + "\\s*%\\s*gst", "i"));
  if (gst) edit.gstRate = num(gst[1] ?? gst[2]);
  if (Object.keys(edit).length) return edit;
  // A bare number while the draft waits: the rate when none was given.
  const lone = value.match(new RegExp("^(?:rs\\.?\\s*)?" + NUMRE + "$"));
  if (lone) return { salePrice: num(lone[1]) };
  return null;
}

export function applySpecEdit(spec: ItemSpec, edit: SpecEdit): ItemSpec {
  const { rateUnit, openUnit, packUnit, packSize, unit, ...scalars } = edit;
  let next: ItemSpec = { ...spec };
  for (const [key, value] of Object.entries(scalars)) {
    if (value !== null && value !== undefined && value !== "") (next as Record<string, unknown>)[key] = value;
  }
  const info = () => ({ unit: next.unit || "pcs", packUnit: next.packUnit ?? "", packSize: next.packSize ?? 0 });
  if (openUnit && scalars.opening !== undefined && next.opening !== null) next.opening = toItemQty(next.opening, openUnit, info()) ?? next.opening;
  if (packUnit && packSize) {
    next = applyPackEdit(next, { packUnit, packSize, unit });
  } else if (unit) {
    if (next.packUnit && next.packSize && unit === next.packUnit) next.ratePer = "pack";
    else if (next.packUnit && next.packSize && unit === next.unit) next.ratePer = "unit";
    else next.unit = unit;
  }
  if (rateUnit) next = applyPackEdit(next, { rateUnit, salePrice: scalars.salePrice, purchasePrice: scalars.purchasePrice });
  return next;
}

export function sameName(a: string, b: string): boolean {
  return normalizeName(a) === normalizeName(b);
}

// ---------- free-form wording ----------

/**
 * "cement 30 kg ka bag", "cement bag 50 kg", "cement rate 260 per bag": a pack size or a per-unit rate
 * for an item the customer already has.
 */
function readItemSetNatural(text: string, items: StockItemLite[]): StockCommand | null {
  if (!items.length) return null;
  const tidy = text.replace(/[,;]+/g, " ").replace(/\s+/g, " ").trim();
  const names = items.flatMap((item) => [item.name, ...item.aliases].map((name) => ({ item, name }))).sort((a, b) => b.name.length - a.name.length);
  for (const { item, name } of names) {
    const index = tidy.toLowerCase().indexOf(name.toLowerCase());
    if (index < 0 || name.length < 2) continue;
    const rest = (tidy.slice(0, index) + " " + tidy.slice(index + name.length)).replace(/\s+/g, " ").trim();
    const pack = readPackEdit(rest);
    if (pack && !/\d/.test(pack.rest)) {
      return { kind: "set", name: item.name, field: "pack", value: pack.packUnit + "|" + pack.packSize + "|" + pack.unit };
    }
    const rate = rest.match(new RegExp("^(?:(sale|purchase|cost)\\s+)?(?:rate|price|bhav|daam)\\s*(?:hai|=|:)?\\s*(?:rs\\.?|₹)?\\s*" + NUM + "\\s*(?:rs|₹|/-)?\\s*(?:per|/)\\s*([a-z]+)$", "i"));
    if (rate && unitOf(rate[3]!)) return { kind: "set", name: item.name, field: /purchase|cost/i.test(rate[1] ?? "") ? "purchasePrice" : "salePrice", value: num(rate[2])!, per: unitOf(rate[3]!) };
  }
  return null;
}

const MONEYISH = /\b(sale|sold|purchase|becha|bechi|beche|khareeda|kharida|payment|receipt|kharcha|expense|income|mila|mile|diya|diye|bheja|paid|party|client|invoice|bill|udhar|ko|se|aaya|gaya)\b/i;

/**
 * A message that is an item written loosely, with no "item add": "Cement 1200kg, 30kg per bag, per bag 250 rupaye".
 * Only taken when it holds a pack size, which a sale or expense message never does.
 */
export function readFreeItem(text: string): ItemSpec | null {
  const value = text.trim().replace(/\s+/g, " ");
  if (!value || value.length > 200 || MONEYISH.test(value)) return null;
  const spaced = " " + value.replace(/[,;]+/g, " ").replace(/\s+/g, " ") + " ";
  const hint = [...spaced.matchAll(/(?:\bper\b|\/)\s*([a-z]+)/gi)].map((m) => unitOf(m[1] ?? "")).find((unit) => unit && !isMeasure(unit)) ?? "";
  const withPack = takePack(spaced, hint).found !== null;
  // No pack: a name, a quantity with its unit and a rate per unit ("Rice 50 kg 40 rs per kg") is still an item.
  const rateEach = /\b\d+(?:\.\d+)?\s*(?:rs\.?|₹|rupees|rupaye|rupay)\s*(?:per|\/)\s*[a-z]+\b/i;
  const quantity = /\b\d+(?:\.\d+)?\s*([a-z]+)\b/gi;
  const perUnit = rateEach.test(spaced) && [...spaced.replace(rateEach, " ").matchAll(quantity)].some((m) => Boolean(unitOf(m[1] ?? "")));
  if (!withPack && !perUnit) return null;
  const spec = readItemSpec(value);
  if (!spec || spec.name.split(" ").length > 4 || /\d/.test(spec.name) || spec.opening === null) return null;
  if (withPack && (!spec.packUnit || !spec.packSize)) return null;
  return spec;
}

/** Words that are never an item name on their own ("bottle mere item ka nam hai" must not give "Nam"). */
export const NAME_FILLER = /^(nam|naam|name|item|mera|mere|meri|mujhe|ka|ki|ke|ko|hai|hain|h|he|ho|tha|the)$/i;

/** Returns true when a candidate item name is empty or only Hinglish/English filler/pronoun words (e.g. ak, ek, mere, mujhe, k). */
export function isFillerItemName(raw: string): boolean {
  const cleaned = raw.trim().replace(/[.,!?;:'"()]+/g, " ").replace(/\s+/g, " ").trim();
  if (!cleaned || cleaned.length < 2) return true;
  const tokens = cleaned.toLowerCase().split(/\s+/).filter(Boolean);
  if (!tokens.length) return true;
  return tokens.every((w) => NOUN.test(w) || STOCK_WORD.test(w) || VERB1.test(w) || VERB2.test(w) || HELPER.test(w) || PRONOUN_FILLER.test(w) || LINK.test(w) || POLITE.test(w) || /^(a|an|the|my|me|i|we|one|ak|ek|k|ko|item|items|stock|stocks|naya|new|kuch|koi)$/i.test(w) || NAME_FILLER.test(w));
}
