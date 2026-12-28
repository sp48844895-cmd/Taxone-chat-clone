import { toPaise, type DoubleEntryLine } from "@/lib/accounting/engine";
import { BANK_GROUP, CASH_GROUP, CREDITORS_GROUP, DEBTORS_GROUP, looksLikeBank, looksLikeCash } from "@/lib/ledger/chart";

/** One debit or credit, in whole paise, ready to store. */
export type PostingLine = { ledger: string; side: "DR" | "CR"; paise: number; group?: string };

export type Derived = { ok: true; lines: PostingLine[]; from: "stored" | "header" } | { ok: false; reason: string };

export type VoucherHeader = {
  kind: string;
  amount: string | null;
  taxable?: string | null;
  cgst?: string | null;
  sgst?: string | null;
  igst?: string | null;
  partyLedger: string | null;
  accountLedger: string | null;
  ledgerEntries?: unknown;
};

export const ROUND_OFF = "Round Off";

function paiseOf(value: string | number | null | undefined): number {
  if (value === null || value === undefined || value === "") return 0;
  return toPaise(value);
}

function totals(lines: PostingLine[]): { dr: number; cr: number } {
  let dr = 0;
  let cr = 0;
  for (const line of lines) {
    if (line.side === "DR") dr += line.paise;
    else cr += line.paise;
  }
  return { dr, cr };
}

export function isBalanced(lines: PostingLine[]): boolean {
  const { dr, cr } = totals(lines);
  return lines.length >= 2 && dr === cr && dr > 0;
}

/** Reads the lines saved with the voucher, when they are usable. */
function storedLines(raw: unknown): PostingLine[] | null {
  if (!Array.isArray(raw) || raw.length < 2) return null;
  const lines: PostingLine[] = [];
  for (const item of raw as DoubleEntryLine[]) {
    const ledger = String(item?.ledger ?? "").trim();
    const side = item?.side === "DR" || item?.side === "CR" ? item.side : null;
    const paise = typeof item?.amountPaise === "number" && Number.isFinite(item.amountPaise) ? Math.round(item.amountPaise) : toPaise(item?.amount ?? 0);
    if (!ledger || !side || paise < 0) return null;
    if (paise === 0) continue;
    lines.push({ ledger, side, paise, group: item.group });
  }
  return isBalanced(lines) ? lines : null;
}

function moneyAccount(name: string | null): { ledger: string; group: string } {
  const text = (name ?? "").trim();
  if (!text || (looksLikeCash(text) && !looksLikeBank(text))) return { ledger: "Cash", group: CASH_GROUP };
  if (/^(bank|upi|neft|rtgs|cheque|card|transfer)$/i.test(text)) return { ledger: "Bank Account", group: BANK_GROUP };
  if (looksLikeBank(text)) return { ledger: text, group: BANK_GROUP };
  return { ledger: text, group: CASH_GROUP };
}

/**
 * A bill saved as paid in cash or by bank posts the money straight to Cash or
 * Bank. When the same payment was also recorded as its own receipt or payment
 * voucher against the bill, counting both would put the money in the books
 * twice. In that case the bill is posted through the party instead, and the
 * linked receipt or payment is what moves the money.
 */
function throughParty(voucher: VoucherHeader, lines: PostingLine[]): PostingLine[] {
  const party = (voucher.partyLedger ?? "").trim();
  if (!party || (voucher.kind !== "SALES" && voucher.kind !== "PURCHASE")) return lines;
  const moneySide = voucher.kind === "SALES" ? "DR" : "CR";
  return lines.map((line) =>
    line.side === moneySide && (line.group === CASH_GROUP || line.group === BANK_GROUP)
      ? { ledger: party, side: line.side, paise: line.paise, group: voucher.kind === "SALES" ? DEBTORS_GROUP : CREDITORS_GROUP }
      : line,
  );
}

/**
 * Works out the debit and credit lines of a voucher.
 *
 * Lines saved with the voucher are used when they balance. Older vouchers,
 * and ones from register or bank imports, only have header figures; for
 * those the lines are rebuilt from the voucher type, the party, the tax
 * split and the total. A small difference between taxable + tax and the
 * total (invoice rounding) goes to Round Off. Anything larger is reported
 * rather than forced, so a bad voucher never enters the books looking fine.
 */
export function deriveLines(voucher: VoucherHeader, options: { hasSettlements?: boolean } = {}): Derived {
  const stored = storedLines(voucher.ledgerEntries);
  if (stored) return { ok: true, lines: options.hasSettlements ? throughParty(voucher, stored) : stored, from: "stored" };

  const total = paiseOf(voucher.amount);
  if (total <= 0) return { ok: false, reason: "no amount" };
  const party = (voucher.partyLedger ?? "").trim();
  const account = (voucher.accountLedger ?? "").trim();
  const cgst = paiseOf(voucher.cgst);
  const sgst = paiseOf(voucher.sgst);
  const igst = paiseOf(voucher.igst);
  const tax = cgst + sgst + igst;
  let taxable = paiseOf(voucher.taxable);
  if (taxable <= 0 || taxable > total) taxable = total - tax;
  if (taxable < 0) return { ok: false, reason: "tax is more than the total" };
  const roundOff = total - taxable - tax;
  // Invoice rounding is under a rupee. A bigger gap means the figures disagree.
  if (Math.abs(roundOff) >= 100) {
    // Many imports store the same figure in taxable and total when tax is zero or unknown.
    if (tax === 0) taxable = total;
    else return { ok: false, reason: "taxable + tax differs from the total by more than rounding" };
  }
  const round = tax === 0 ? 0 : total - taxable - tax;

  const lines: PostingLine[] = [];
  const add = (ledger: string, side: "DR" | "CR", paise: number, group: string) => {
    if (paise > 0) lines.push({ ledger, side, paise, group });
  };
  const flip = (side: "DR" | "CR") => (side === "DR" ? "CR" : "DR");
  const addRound = (creditSide: "DR" | "CR") => {
    // creditSide is the side tax sits on; positive rounding goes the same way.
    if (round > 0) add(ROUND_OFF, creditSide, round, "Indirect Expenses");
    if (round < 0) add(ROUND_OFF, flip(creditSide), -round, "Indirect Expenses");
  };

  switch (voucher.kind) {
    case "SALES":
    case "CREDIT_NOTE": {
      if (!party) return { ok: false, reason: "no party" };
      const partySide = voucher.kind === "SALES" ? "DR" : "CR";
      const other = flip(partySide);
      add(party, partySide, total, DEBTORS_GROUP);
      add(voucher.kind === "SALES" ? "Sales Accounts" : "Sales Return", other, taxable, "Sales Accounts");
      add("Output CGST", other, cgst, "Duties & Taxes");
      add("Output SGST", other, sgst, "Duties & Taxes");
      add("Output IGST", other, igst, "Duties & Taxes");
      addRound(other);
      break;
    }
    case "PURCHASE":
    case "DEBIT_NOTE": {
      if (!party) return { ok: false, reason: "no party" };
      const partySide = voucher.kind === "PURCHASE" ? "CR" : "DR";
      const other = flip(partySide);
      const fixedAsset = voucher.kind === "PURCHASE" && account && !/^purchase/i.test(account) && !looksLikeCash(account) && !looksLikeBank(account);
      add(party, partySide, total, CREDITORS_GROUP);
      if (voucher.kind === "PURCHASE") add(fixedAsset ? account : "Purchase Accounts", other, taxable, fixedAsset ? "Fixed Assets" : "Purchase Accounts");
      else add("Purchase Return", other, taxable, "Purchase Accounts");
      add("Input CGST", other, cgst, "Duties & Taxes");
      add("Input SGST", other, sgst, "Duties & Taxes");
      add("Input IGST", other, igst, "Duties & Taxes");
      addRound(other);
      break;
    }
    case "RECEIPT": {
      if (!party) return { ok: false, reason: "no party" };
      const money = moneyAccount(account);
      add(money.ledger, "DR", total, money.group);
      add(party, "CR", total, DEBTORS_GROUP);
      break;
    }
    case "PAYMENT": {
      if (!party) return { ok: false, reason: "no party" };
      const money = moneyAccount(account);
      add(party, "DR", total, CREDITORS_GROUP);
      add(money.ledger, "CR", total, money.group);
      break;
    }
    case "CONTRA": {
      const from = moneyAccount(account);
      const to = moneyAccount(party);
      if (from.ledger.toLowerCase() === to.ledger.toLowerCase()) return { ok: false, reason: "contra needs two different accounts" };
      add(to.ledger, "DR", total, to.group);
      add(from.ledger, "CR", total, from.group);
      break;
    }
    default:
      return { ok: false, reason: "journal has no saved lines" };
  }
  return isBalanced(lines) ? { ok: true, lines, from: "header" } : { ok: false, reason: "lines do not balance" };
}

export type MoneyHeader = { type: string; amount: string | number | { toString(): string }; category: string; mode: string | null; bankName?: string | null };

/** Lines for a cash-book income or expense entry. */
export function deriveMoneyLines(entry: MoneyHeader): Derived {
  const paise = toPaise(typeof entry.amount === "object" ? entry.amount.toString() : entry.amount);
  if (paise <= 0) return { ok: false, reason: "no amount" };
  const category = entry.category.trim() || (entry.type === "INCOME" ? "Other Income" : "Other Expense");
  const isBank = /bank|upi|card|cheque|neft|rtgs|imps|transfer/i.test(entry.mode ?? "");
  const money = isBank ? { ledger: (entry.bankName ?? "").trim() || "Bank Account", group: BANK_GROUP } : { ledger: "Cash", group: CASH_GROUP };
  const lines: PostingLine[] =
    entry.type === "INCOME"
      ? [
          { ledger: money.ledger, side: "DR", paise, group: money.group },
          { ledger: category, side: "CR", paise, group: "Indirect Incomes" },
        ]
      : [
          { ledger: category, side: "DR", paise, group: "Indirect Expenses" },
          { ledger: money.ledger, side: "CR", paise, group: money.group },
        ];
  return { ok: true, lines, from: "header" };
}
