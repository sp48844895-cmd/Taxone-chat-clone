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
    required: ["party", "amount", "hsn", "gstRate", "mode"],
    itemDetail: ["item", "qty", "unit", "rate"],
    movesStock: true,
    taxable: true,
    needsMode: true,
    guidance: "Maal customer ko gaya. Customer ka naam, item, quantity, unit, per-unit rate, HSN, GST% aur payment cash/bank/udhaar — ye sab chahiye.",
  },
  purchase: {
    label: "Purchase",
    required: ["party", "amount", "purchasePurpose", "hsn", "gstRate", "mode"],
    itemDetail: ["item", "qty", "unit", "rate"],
    movesStock: true,
    taxable: true,
    needsMode: true,
    guidance: "Maal supplier se aaya. Supplier ka naam, item, quantity, unit, rate, HSN, GST% aur payment ke alawa ye bhi chahiye ki maal bechne ke liye hai (stock) ya business use ke liye (fixed asset).",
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
    required: ["party", "amount", "hsn", "gstRate"],
    itemDetail: [],
    movesStock: false,
    taxable: true,
    needsMode: false,
    guidance: "Sale wapas ya kam hui. Customer ka naam, amount, HSN aur GST% chahiye; payment mode nahi.",
  },
  debit_note: {
    label: "Debit Note",
    required: ["party", "amount", "hsn", "gstRate"],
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
  required: ["item", "unit", "qty", "rate", "hsn"] as RuleField[],
  guidance: "Naya product banate waqt naam, unit, opening quantity, rate aur HSN chahiye. HSN se GST% khud aa jaata hai.",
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
  const item = draft.items?.length === 1 ? draft.items[0]! : null;
  const missing: RuleField[] = [];
  // Item detail only matters once the entry actually names a product.
  const fields = item?.name ? [...rule.required, ...rule.itemDetail] : rule.required;
  for (const field of fields) {
    switch (field) {
      case "party":
        if (!draft.party) missing.push(field);
        break;
      case "amount":
        if (!draft.amount) missing.push(field);
        break;
      case "item":
        if (!item?.name) missing.push(field);
        break;
      case "qty":
        if (item && !item.qty) missing.push(field);
        break;
      case "unit":
        if (item?.qty && !item.unit) missing.push(field);
        break;
      case "rate":
        if (!draft.amount && item?.qty && !item.rate) missing.push(field);
        break;
      case "hsn":
        if (!settledHsn) missing.push(field);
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
