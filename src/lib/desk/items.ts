import { unitOf } from "@/lib/stock/match";

import type { EntryDraft } from "./nlu";

export type DraftItem = { name: string; modelName?: string; hsn?: string; qty: number | null; unit: string; rate: number | null; gstRate: number | null; amount: number | null };

const UNIT_WORDS =
  "pcs|pc|pieces|piece|nos|unit|units|qty|kg|kgs|kilo|kilos|kilogram|kilograms|gm|gms|gram|grams|ltr|ltrs|litre|litres|liter|liters|ml|box|boxes|pkt|pkts|packet|packets|dozen|dz|darjan|bag|bags|bori|bora|bore|sack|mtr|mtrs|meter|metre|meters|set|sets|btl|bottle|bottles|ton|tons|tonne|qtl|quintal|roll|rolls|ctn|carton|cartons|peti|pair|pairs|jodi|sqft";

const MONEY_UNITS = /^(k|l|lac|lacs|lakh|lakhs|lk|cr|crore|hazar|hazaar|hajar|thousand)$/i;

/** Words that end an item name. */
const STOP = new Set([
  "kharida", "kharidi", "kharide", "kharid", "khareeda", "khareedi", "khareede", "khareed", "kharede", "purchase", "purchased", "bought", "liya", "liye", "li", "mangaya", "mangwaya",
  "becha", "bechi", "beche", "bech", "becha", "sold", "sell", "sale", "bika", "biki", "bike", "bikri", "diya", "diye", "di",
  "ka", "ki", "ke", "ko", "se", "me", "mein", "mai", "par", "pe", "aur", "and", "hu", "hun", "hoon", "hai", "hain", "tha", "thi", "the", "hua", "hui",
  "per", "rs", "rate", "rupaye", "rupees", "rupya", "at", "gst", "cash", "credit", "udhar", "udhaar", "bank", "upi", "for", "of", "total", "plus", "milake", "each",
  "aaj", "kal", "parso", "bill", "invoice", "wala", "wali",
]);

const titleCase = (name: string) => name.replace(/\s+/g, " ").trim().replace(/(^|\s)(\p{L})/gu, (_m, s: string, c: string) => s + c.toUpperCase());

const key = (value: string) => value.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

function cleanItemWords(words: string[]): string {
  const kept: string[] = [];
  for (const word of words) {
    const bare = word.replace(/[^\p{L}\p{N}.&'-]/gu, "");
    if (!bare) continue;
    if (STOP.has(bare.toLowerCase())) break;
    if (/^\d/.test(bare)) break;
    kept.push(bare);
    if (kept.length >= 4) break;
  }
  return kept.join(" ");
}

const round2 = (value: number) => Math.round(value * 100) / 100;

function withAmount(item: DraftItem): DraftItem {
  if (item.qty && item.rate && !item.amount) item.amount = round2(item.qty * item.rate);
  return item;
}

/** Sum line amounts when every priced line has qty and rate/amount. */
export function sumPricedLines(items: DraftItem[] | undefined): number | null {
  if (!items?.length) return null;
  let total = 0;
  for (const line of items) {
    const amt = line.amount ?? (line.qty && line.rate ? round2(line.qty * line.rate) : null);
    if (amt === null || amt <= 0) return null;
    total += amt;
  }
  return round2(total);
}

function attachPerItemRates(text: string, items: DraftItem[]): void {
  if (items.length < 2) return;
  const cur = "(?:rs\\.?|₹|inr|rupees?|rupaye?|/-)";
  for (const item of items) {
    if (item.rate !== null && item.rate !== undefined) {
      withAmount(item);
      continue;
    }
    if (!item.qty || !item.name) continue;
    const firstWord = item.name.split(/\s+/)[0]!;
    const pos = text.toLowerCase().indexOf(firstWord.toLowerCase());
    const slice = (pos >= 0 ? text.slice(pos, pos + 160) : text).replace(/\s+/g, " ");
    const unit = item.unit.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const patterns = [
      new RegExp(item.qty + "\\s*" + unit + "\\s+[\\p{L}\\p{N} .&'-]{0,40}?(\\d+(?:\\.\\d+)?)\\s*" + cur, "iu"),
      new RegExp(item.qty + "\\s*" + unit + "(?:\\s+[\\p{L}][\\p{L}\\p{N} .&'-]*)?\\s+(\\d+(?:\\.\\d+)?)\\s*(?:" + cur + "|$)", "iu"),
      new RegExp(item.qty + "\\s*" + unit + "[^\\d]{0,24}@" + cur + "?(\\d+(?:\\.\\d+)?)", "iu"),
      new RegExp("@" + cur + "?(\\d+(?:\\.\\d+)?)\\s*(?:/\\s*" + unit + ")?", "iu"),
    ];
    for (const pattern of patterns) {
      const m = slice.match(pattern);
      if (m?.[1]) {
        const rate = Number(m[1]);
        if (rate > 0 && rate !== item.qty) {
          item.rate = rate;
          withAmount(item);
          break;
        }
      }
    }
  }
}

function parseItemLinesFromSegment(segment: string): DraftItem[] {
  const value = " " + segment.replace(/,/g, "").replace(/\s+/g, " ") + " ";
  const items: DraftItem[] = [];
  const qtyFirst = new RegExp("(\\d+(?:\\.\\d+)?)\\s*(" + UNIT_WORDS + ")\\b\\.?\\s+(?:of\\s+)?([\\p{L}][\\p{L}\\p{N} .&'-]*)", "giu");
  for (const m of value.matchAll(qtyFirst)) {
    const unitWord = m[2]!.toLowerCase();
    if (MONEY_UNITS.test(unitWord)) continue;
    const name = cleanItemWords(m[3]!.split(" "));
    if (!name || name.length < 2) continue;
    items.push(withAmount({ name: titleCase(name), qty: Number(m[1]), unit: unitOf(unitWord) || unitWord, rate: null, gstRate: null, amount: null }));
  }
  if (!items.length) {
    const nameFirst = new RegExp("([\\p{L}][\\p{L} .&'-]*?)\\s+(\\d+(?:\\.\\d+)?)\\s*(" + UNIT_WORDS + ")\\b", "giu");
    for (const m of value.matchAll(nameFirst)) {
      const words = m[1]!.trim().split(" ");
      const kept: string[] = [];
      for (let i = words.length - 1; i >= 0 && kept.length < 3; i -= 1) {
        const bare = words[i]!.replace(/[^\p{L}\p{N}.&'-]/gu, "");
        if (!bare || STOP.has(bare.toLowerCase()) || /^(stock|item|add)$/i.test(bare)) break;
        kept.unshift(bare);
      }
      const name = kept.join(" ");
      if (!name || name.length < 2) continue;
      items.push(withAmount({ name: titleCase(name), qty: Number(m[2]), unit: unitOf(m[3]!) || m[3]!.toLowerCase(), rate: null, gstRate: null, amount: null }));
    }
  }
  const rate = parseUnitRate(segment);
  if (rate && items.length === 1 && items[0]!.rate === null) {
    items[0]!.rate = rate.rate;
    if (rate.unit && !items[0]!.unit) items[0]!.unit = rate.unit;
    withAmount(items[0]!);
  }
  if (items.length === 1 && items[0]!.rate === null && items[0]!.qty && items[0]!.unit) {
    const u = items[0]!.unit.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const tail = segment.replace(/\s+/g, " ").trim();
    const m =
      tail.match(new RegExp(items[0]!.qty + "\\s*" + u + "(?:\\s+[\\p{L}][\\p{L}\\p{N} .&'-]*)?\\s+(\\d+(?:\\.\\d+)?)\\s*(?:rs|₹|/-)?\\s*$", "iu")) ??
      tail.match(new RegExp("(\\d+(?:\\.\\d+)?)\\s*(?:rs|₹|/-)\\s*$", "i"));
    if (m?.[1]) {
      const r = Number(m[1]);
      if (r > 0 && r !== items[0]!.qty) {
        items[0]!.rate = r;
        withAmount(items[0]!);
      }
    }
  }
  return items;
}

/** "per kg 50", "50 rs per kg", "@ 50/kg", "50/kg", "rate 50", "kg ka 50". */
export function parseUnitRate(text: string): { rate: number; unit: string } | null {
  const lower = " " + text.toLowerCase().replace(/,/g, "") + " ";
  const num = "(\\d+(?:\\.\\d+)?)";
  const cur = "(?:rs\\.?|₹|inr)?\\s*";
  const tail = "\\s*(?:rs\\.?|₹|rupees|rupaye|rupya|rupay|/-)?";
  const patterns: [RegExp, "unitFirst" | "rateFirst" | "none"][] = [
    [new RegExp("\\b(?:per|pr)\\s+(" + UNIT_WORDS + ")\\s*(?:ka|ke|ki|=|:)?\\s*" + cur + num + tail + "\\b"), "unitFirst"],
    [new RegExp(cur + num + tail + "\\s*(?:per|/)\\s*(" + UNIT_WORDS + ")\\b"), "rateFirst"],
    [new RegExp("@\\s*" + cur + num + "\\s*(?:/\\s*(" + UNIT_WORDS + "))?"), "rateFirst"],
    [new RegExp("\\b(" + UNIT_WORDS + ")\\s+(?:ka|ke|ki)\\s+(?:rate\\s+)?" + cur + num + tail + "\\b"), "unitFirst"],
    [new RegExp("\\brate\\s*(?:hai|=|:)?\\s*" + cur + num + tail + "\\b"), "none"],
  ];
  for (const [pattern, order] of patterns) {
    const m = lower.match(pattern);
    if (!m) continue;
    const rateText = order === "unitFirst" ? m[2] : m[1];
    const unitText = order === "unitFirst" ? m[1] : order === "rateFirst" ? m[2] : "";
    const rate = Number(rateText);
    if (rate > 0) return { rate, unit: unitText ? unitOf(unitText) : "" };
  }
  return null;
}

/**
 * Stock items named with a quantity: "5000kg cement", "10 bag chawal", "500 pcs mobile cover", "cement 500 kg".
 * The noun next to a quantity and unit is a stock item, never a party.
 */
export function parseItemLines(text: string): DraftItem[] {
  const segments = text.split(/\s*,\s*|\s+(?:aur|and)\s+/i).map((s) => s.trim()).filter((s) => s.length >= 3);
  const parts = segments.length > 1 ? segments : [text];
  const items: DraftItem[] = [];
  for (const seg of parts) items.push(...parseItemLinesFromSegment(seg));
  attachPerItemRates(text, items);
  return items;
}

const sameName = (a: string, b: string) => {
  const x = key(a);
  const y = key(b);
  if (!x || !y) return false;
  if (x === y) return true;
  // "Cement bag": the party is the item plus a unit / filler word. A longer firm name ("Sharma Cement Traders") is a real party.
  const [short, long] = x.length <= y.length ? [x, y] : [y, x];
  if (!(" " + long + " ").includes(" " + short + " ")) return false;
  const extra = (" " + long + " ").replace(" " + short + " ", " ").trim().split(/\s+/).filter(Boolean);
  return extra.every((word) => /^(bags?|bori|kg|kgs|pcs|items?|stock|maal|wala|wali)$/.test(word));
};

/** True when a party name is really one of the entry's items, a known stock item, or a quantity phrase. */
export function partyIsItem(party: string, items: DraftItem[] | undefined, knownItems: string[] = []): boolean {
  const p = key(party);
  if (!p) return false;
  if ((items ?? []).some((item) => sameName(item.name, party))) return true;
  if (knownItems.some((item) => key(item) === p)) return true;
  const phrase = party.match(new RegExp("\\d+(?:\\.\\d+)?\\s*(?:" + UNIT_WORDS + ")\\b", "i"));
  return Boolean(phrase);
}

/** Drops a party that is really a stock item, and fills the amount from qty x rate when the item gives it. */
export function settleItems(draft: EntryDraft, knownItems: string[] = []): EntryDraft {
  const next: EntryDraft = { ...draft };
  const bill = next.kind === "sale" || next.kind === "purchase" || next.kind === "credit_note" || next.kind === "debit_note" || next.kind === "in" || next.kind === "out" || next.kind === "";
  if (bill && next.party && partyIsItem(next.party, next.items, knownItems)) {
    if (!(next.items ?? []).length) {
      const name = next.party.replace(new RegExp("\\d+(?:\\.\\d+)?\\s*(?:" + UNIT_WORDS + ")\\b", "i"), "").trim();
      if (name.length >= 2) next.items = [{ name: titleCase(name), qty: null, unit: "", rate: null, gstRate: null, amount: null }];
    }
    next.party = "";
    next.partyId = "";
    next.partyStatus = "";
    next.partyFor = "";
  }
  const items = next.items ?? [];
  const sum = sumPricedLines(items);
  if (sum !== null && items.length > 1) next.amount = sum;
  else if (!next.amount) {
    if (sum !== null) next.amount = sum;
    else if (items.length === 1 && items[0]!.qty && items[0]!.rate) {
      next.amount = round2(items[0]!.qty * items[0]!.rate);
    }
  }
  if ((next.kind === "sale" || next.kind === "purchase") && !next.party && (next.mode === "Cash" || next.mode === "Bank")) {
    next.party = "Cash";
    next.partyStatus = "";
  }
  return next;
}

export function isCashParty(party: string): boolean {
  return /^(cash|cash purchase|cash sale|cash sales)$/i.test(party.trim());
}

/** "skip", "chhod do", "baad me", "leave it": drop the pending entry / question. */
export function isSkipCommand(text: string): boolean {
  return /^\s*(skip|skip karo|skip kar do|skip it|chhodo|chodo|chhod do|chod do|chhod do isko|baad me|baad mein|bad me|leave it|leave it for now|rehne do|rahne do)\s*[.!]*\s*$/i.test(text);
}

export type PendingEdit = { party?: string; item?: string; mode?: "Cash" | "Bank" | "Credit"; gstin?: string; unregistered?: boolean };

/** Labelled corrections while an entry is pending: "party Ramesh", "supplier X", "item cement", "mode cash", "gstin ...". */
export function readPendingEdit(text: string): PendingEdit | null {
  const value = text.trim().replace(/\s+/g, " ");
  const edit: PendingEdit = {};
  const party = value.match(/^(?:party|supplier|customer|vendor|kisse|kisko|dukan)\s*(?:ka naam|naam|name)?\s*(?:hai|=|:|-)?\s*([\p{L}][\p{L}\p{N} .&'-]{1,60})$/iu);
  if (party) edit.party = titleCase(party[1]!.replace(/\s+(hai|h)\s*$/i, "").trim());
  const item = value.match(/^(?:item|stock item|maal)\s*(?:ka naam|naam|name)?\s*(?:hai|=|:|-)?\s*([\p{L}][\p{L}\p{N} .&'-]{1,60})$/iu);
  if (item && !edit.party) edit.item = titleCase(item[1]!.trim());
  const mode = value.match(/^(?:mode|payment mode|payment)\s*(?:hai|=|:|-)?\s*(cash|nakad|nagad|bank|upi|online|gpay|phonepe|credit|udhar|udhaar)\s*$/i);
  if (mode) {
    const m = mode[1]!.toLowerCase();
    edit.mode = /cash|nakad|nagad/.test(m) ? "Cash" : /credit|udhar|udhaar/.test(m) ? "Credit" : "Bank";
  }
  const gstin = value.match(/\b(\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z])\b/i);
  if (gstin && /^(?:gstin|gst no|gst number)\b/i.test(value)) edit.gstin = gstin[1]!.toUpperCase();
  if (/^(?:gstin\s+)?(?:unregistered|unregisterd|nahi hai gstin|gstin nahi)\s*$/i.test(value)) edit.unregistered = true;
  return Object.keys(edit).length ? edit : null;
}

/** Applies a labelled correction to the pending entry. */
export function applyPendingEdit(draft: EntryDraft, edit: PendingEdit): EntryDraft {
  const next: EntryDraft = { ...draft };
  if (edit.party) {
    next.party = edit.party;
    next.partyId = "";
    next.partyStatus = "";
    next.partyFor = "";
  }
  if (edit.item) {
    const items = [...(next.items ?? [])];
    if (items.length) items[0] = { ...items[0]!, name: edit.item };
    else items.push({ name: edit.item, qty: null, unit: "", rate: null, gstRate: null, amount: null });
    next.items = items;
    if (next.party && sameName(next.party, edit.item)) {
      next.party = "";
      next.partyStatus = "";
      next.partyId = "";
      next.partyFor = "";
    }
  }
  if (edit.mode) {
    next.mode = edit.mode;
    if (isCashParty(next.party) && edit.mode === "Credit") next.party = "";
  }
  if (edit.gstin) next.gstin = edit.gstin;
  if (edit.unregistered) next.gstin = "UNREGISTERED";
  return settleItems(next);
}

/** A stock command that starts stock work: add stock / stock add / naya item ... */
export function isStockAddMessage(text: string): boolean {
  const lower = text.toLowerCase();
  return /\b(add|create|bana|banao|jodo|jod|daalo|dalo|naya|nayi|new)\b/.test(lower) && /\b(stock|stocks|items?|products?|inventory|saman|saamaan)\b/.test(lower);
}

/** Reports and summaries asked while an entry is pending. */
export function isReportMessage(text: string): boolean {
  return /\b(day\s*book|daybook|cash\s+balance|cash\s+kitna|bank\s+balance|stock\s+(summary|report|list)|stock\s+dikhao|gst\s+summary|gstr|profit|balance\s*sheet|receivables?|payables?|aaj\s+ka\s+summary|daily\s+summary|report|ledger|hisab|hisaab)\b|^\s*(stock|items)\s*[?.!]*\s*$/i.test(text);
}

/** A brand-new transaction: its own type word plus an amount or a quantity. */
export function isNewTransactionMessage(text: string): boolean {
  const lower = text.toLowerCase().trim();
  if (/^(receipt|purchase|sale|payment|sales)\s+(hai|tha|h)\s*[.!]*$/i.test(lower)) return false;
  const verb = /\b(mila|mile|mili|aaya|aaye|received|receipt|diya|diye|paid|payment|becha|bechi|beche|sold|sale|bika|bikri|kharida|kharidi|khareeda|khareed|purchase|bought|bill banaya|bill bana)\b/.test(lower);
  const quantity = /\d/.test(lower);
  return verb && quantity && lower.split(" ").length >= 3;
}
