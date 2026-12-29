/**
 * The standard chart of accounts every set of books starts with. It follows
 * the group names Indian accountants already know from Tally, so a ledger
 * here lands in the same place it would there.
 */

export type Nature = "ASSET" | "LIABILITY" | "INCOME" | "EXPENSE";

export type StandardGroup = { name: string; nature: Nature; parent?: string };

export const STANDARD_GROUPS: StandardGroup[] = [
  { name: "Capital Account", nature: "LIABILITY" },
  { name: "Reserves & Surplus", nature: "LIABILITY", parent: "Capital Account" },
  { name: "Loans (Liability)", nature: "LIABILITY" },
  { name: "Secured Loans", nature: "LIABILITY", parent: "Loans (Liability)" },
  { name: "Unsecured Loans", nature: "LIABILITY", parent: "Loans (Liability)" },
  { name: "Bank OD A/c", nature: "LIABILITY", parent: "Loans (Liability)" },
  { name: "Current Liabilities", nature: "LIABILITY" },
  { name: "Duties & Taxes", nature: "LIABILITY", parent: "Current Liabilities" },
  { name: "Provisions", nature: "LIABILITY", parent: "Current Liabilities" },
  { name: "Sundry Creditors", nature: "LIABILITY", parent: "Current Liabilities" },
  { name: "Suspense A/c", nature: "LIABILITY" },
  { name: "Fixed Assets", nature: "ASSET" },
  { name: "Investments", nature: "ASSET" },
  { name: "Current Assets", nature: "ASSET" },
  { name: "Cash-in-Hand", nature: "ASSET", parent: "Current Assets" },
  { name: "Bank Accounts", nature: "ASSET", parent: "Current Assets" },
  { name: "Sundry Debtors", nature: "ASSET", parent: "Current Assets" },
  { name: "Stock-in-Hand", nature: "ASSET", parent: "Current Assets" },
  { name: "Deposits (Asset)", nature: "ASSET", parent: "Current Assets" },
  { name: "Loans & Advances (Asset)", nature: "ASSET", parent: "Current Assets" },
  { name: "Sales Accounts", nature: "INCOME" },
  { name: "Direct Incomes", nature: "INCOME" },
  { name: "Indirect Incomes", nature: "INCOME" },
  { name: "Purchase Accounts", nature: "EXPENSE" },
  { name: "Direct Expenses", nature: "EXPENSE" },
  { name: "Indirect Expenses", nature: "EXPENSE" },
];

const BY_KEY = new Map(STANDARD_GROUPS.map((group) => [group.name.toLowerCase(), group]));

export const CASH_GROUP = "Cash-in-Hand";
export const BANK_GROUP = "Bank Accounts";
export const DEBTORS_GROUP = "Sundry Debtors";
export const CREDITORS_GROUP = "Sundry Creditors";
export const PARTY_GROUPS = [DEBTORS_GROUP, CREDITORS_GROUP];

export function nameKey(name: string): string {
  return name.trim().replace(/\s+/g, " ").toLowerCase();
}

export function standardGroup(name: string | undefined | null): StandardGroup | null {
  return name ? BY_KEY.get(name.trim().toLowerCase()) ?? null : null;
}

export function looksLikeBank(name: string): boolean {
  return /\b(bank|hdfc|sbi|icici|axis|kotak|bob|pnb|upi|neft|rtgs|cheque|paytm|phonepe|gpay)\b/i.test(name);
}

export function looksLikeCash(name: string): boolean {
  return /\bcash\b/i.test(name);
}

/**
 * The group a ledger belongs to when the entry that first uses it does not
 * say. A hint from the entry always wins; this is the fallback.
 */
export function inferGroup(ledger: string, side: "DR" | "CR"): string {
  const name = ledger.trim();
  if (looksLikeCash(name) && !looksLikeBank(name)) return CASH_GROUP;
  if (looksLikeBank(name)) return BANK_GROUP;
  if (/\b(cgst|sgst|igst|gst|tds|tcs|cess)\b/i.test(name)) return "Duties & Taxes";
  if (/\bsales? return\b/i.test(name)) return "Sales Accounts";
  if (/\bpurchase return\b/i.test(name)) return "Purchase Accounts";
  if (/\bsales?\b/i.test(name)) return "Sales Accounts";
  if (/\bpurchases?\b/i.test(name)) return "Purchase Accounts";
  if (/\bround(ed)?[ -]?off\b/i.test(name)) return "Indirect Expenses";
  if (/\bcapital|drawings?\b/i.test(name)) return "Capital Account";
  if (/\bloan\b/i.test(name)) return "Loans (Liability)";
  if (/\b(suspense)\b/i.test(name)) return "Suspense A/c";
  // An unknown name debited is most often someone who owes us; credited, someone we owe.
  return side === "DR" ? DEBTORS_GROUP : CREDITORS_GROUP;
}

export function groupFor(ledger: string, side: "DR" | "CR", hint?: string | null): string {
  return standardGroup(hint)?.name ?? inferGroup(ledger, side);
}
