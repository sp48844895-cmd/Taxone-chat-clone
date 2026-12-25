import { sumPricedLines } from "./items";

import type { EntryDraft, EntryKind } from "./nlu";

/**
 * What each kind of voucher fundamentally needs before it can be saved.
 *
 * These were previously implied by a chain of `kind === "sale" || kind === "purchase"`
 * checks spread through nextQuestion. Keeping them in one table means a rule is stated
 * once, the same rule drives both what is asked and how the question is worded, and
 * adding a voucher type is a table entry rather than an edit in several places.
 */

export type RuleField =
  | "party"
  | "amount"
  | "item"
  | "qty"
  | "unit"
  | "rate"
  | "hsn"
  | "gstRate"
  | "mode"
  | "purchasePurpose"
  | "accounts"
  | "journalLines";

export type VoucherRule = {
  /** What to call this voucher when talking to the user. */
  label: string;
  /** Cannot be saved without these. Ordered by what is worth asking first. */
  required: RuleField[];
  /**
   * Only meaningful once the entry names a product. A lump-sum sale with just an amount is
   * a valid voucher, so these are never demanded on their own.
   */
  itemDetail: RuleField[];
  /** Goods move, so the item line (name, quantity, unit, rate) carries the detail. */
  movesStock: boolean;
  /** A tax document: HSN and a GST rate apply. */
  taxable: boolean;
  /** Money changes hands now, so a payment mode applies. */
  needsMode: boolean;
  /** Stated in the question-wording prompt so the tone matches the rule. */
  guidance: string;
};

export type SettledKind = Exclude<EntryKind, "" | "in" | "out">;

export const VOUCHER_RULES: Record<SettledKind, VoucherRule> = {
  sale: {
    label: "Sale",
    required: ["party", "amount", "gstRate", "mode"],
    itemDetail: ["item", "qty", "unit", "rate"],
    movesStock: true,
    taxable: true,
    needsMode: true,
    guidance: "Maal customer ko gaya. Customer, amount ya item+qty+rate, GST% aur cash/bank/udhaar chahiye. HSN confirm card par optional — product naam se mat guess karo.",
  },
  purchase: {
    label: "Purchase",
    required: ["party", "amount", "purchasePurpose", "gstRate", "mode"],
    itemDetail: ["item", "qty", "unit", "rate"],
    movesStock: true,
    taxable: true,
    needsMode: true,
    guidance: "Maal supplier se aaya. Supplier, amount, stock vs office use, GST% aur payment chahiye. HSN baad mein add ho sakta hai.",
  },
  receipt: {
    label: "Receipt",
    required: ["party", "amount", "mode"],
    itemDetail: [],
    movesStock: false,
    taxable: false,
    needsMode: true,
    guidance: "Sirf paisa aaya. Kisse aaya, kitna aaya, aur cash ya bank — bas itna. Item, HSN ya GST mat poocho.",
  },
  payment: {
    label: "Payment",
    required: ["party", "amount", "mode"],
    itemDetail: [],
    movesStock: false,
    taxable: false,
    needsMode: true,
    guidance: "Sirf paisa gaya. Kisko gaya, kitna gaya, aur cash ya bank — bas itna. Item, HSN ya GST mat poocho.",
  },
  contra: {
    label: "Contra",
    required: ["accounts", "amount"],
    itemDetail: [],
    movesStock: false,
    taxable: false,
    needsMode: false,
    guidance: "Apne hi cash aur bank ke beech transfer. Kis account se kis account mein aur kitna — party, GST ya payment mode ka sawaal nahi banta.",
  },
  journal: {
    label: "Journal",
    required: ["journalLines"],
    itemDetail: [],
    movesStock: false,
    taxable: false,
    needsMode: false,
    guidance: "Manual double entry. Kam se kam ek debit aur ek credit ledger line chahiye jo barabar hon.",
  },
  credit_note: {
    label: "Credit Note",
    required: ["party", "amount", "gstRate"],
    itemDetail: [],
    movesStock: false,
    taxable: true,
    needsMode: false,
    guidance: "Sale wapas ya kam hui. Customer ka naam, amount, HSN aur GST% chahiye; payment mode nahi.",
  },
  debit_note: {
    label: "Debit Note",
    required: ["party", "amount", "gstRate"],
    itemDetail: [],
    movesStock: false,
    taxable: true,
    needsMode: false,
    guidance: "Purchase wapas ya kam hui. Supplier ka naam, amount, HSN aur GST% chahiye; payment mode nahi.",
  },
};

/** A new stock item is not a voucher, but it follows the same idea: state the rule once. */
export const STOCK_ITEM_RULE = {
  label: "Naya stock item",
  required: ["item", "unit", "qty", "rate"] as RuleField[],
  guidance: "Naya product: naam, unit, opening qty aur rate chahiye. HSN item master par baad mein add kar sakte ho.",
};

export function ruleFor(kind: EntryKind): VoucherRule | null {
  return kind && kind !== "in" && kind !== "out" ? VOUCHER_RULES[kind] : null;
}

export function isTaxableKind(kind: EntryKind): boolean {
  return Boolean(ruleFor(kind)?.taxable);
}

export function movesStockKind(kind: EntryKind): boolean {
  return Boolean(ruleFor(kind)?.movesStock);
}

export function needsModeKind(kind: EntryKind): boolean {
  return Boolean(ruleFor(kind)?.needsMode);
}

export function needsPartyKind(kind: EntryKind): boolean {
  return Boolean(ruleFor(kind)?.required.includes("party"));
}

/**
 * Which required fields this draft still has nothing for. Order follows the rule, so the
 * caller can ask about the first one. This reports what is missing; it does not decide the
 * exact question, which may bundle two fields into one sentence.
 */
export function missingFields(draft: EntryDraft, settledHsn: boolean): RuleField[] {
  const rule = ruleFor(draft.kind);
  if (!rule) return [];
  const lines = draft.items ?? [];
  const multi = lines.length > 1;
  const item = lines.length === 1 ? lines[0]! : null;
  const missing: RuleField[] = [];
  const pricedTotal = multi ? sumPricedLines(lines) : null;
  // Item detail only matters once the entry actually names a product.
  const fields = (item?.name || multi) ? [...rule.required, ...rule.itemDetail] : rule.required;
  for (const field of fields) {
    switch (field) {
      case "party":
        if (!draft.party) missing.push(field);
        break;
      case "amount":
        if (!draft.amount && pricedTotal === null) missing.push(field);
        break;
      case "item":
        if (multi && lines.some((line) => !line.name?.trim())) missing.push(field);
        else if (!multi && !item?.name) missing.push(field);
        break;
      case "qty":
        if (multi && lines.some((line) => line.name && !line.qty)) missing.push(field);
        else if (item && !item.qty) missing.push(field);
        break;
      case "unit":
        if (multi && lines.some((line) => line.qty && !line.unit)) missing.push(field);
        else if (item?.qty && !item.unit) missing.push(field);
        break;
      case "rate":
        if (multi && pricedTotal === null && lines.some((line) => line.qty && !line.rate && !((line.amount ?? 0) > 0))) missing.push(field);
        else if (!draft.amount && item?.qty && !item.rate) missing.push(field);
        break;
      case "hsn":
        break;
      case "gstRate":
        if (draft.gstRate === null && !draft.hsnSkipped) missing.push(field);
        break;
      case "mode":
        if (!draft.mode) missing.push(field);
        break;
      case "purchasePurpose":
        if (draft.purchasePurpose === "") missing.push(field);
        break;
      case "accounts":
        if (!draft.fromAccount || !draft.toAccount) missing.push(field);
        break;
      case "journalLines":
        if (!draft.journalLines || draft.journalLines.length < 2) missing.push(field);
        break;
    }
  }
  return missing;
}
