import { isIntraState } from "./states";

export type AccountingVoucherKind =
  | "RECEIPT"
  | "PAYMENT"
  | "CONTRA"
  | "SALES"
  | "PURCHASE"
  | "CREDIT_NOTE"
  | "DEBIT_NOTE"
  | "JOURNAL";

export type LedgerSide = "DR" | "CR";

export type DoubleEntryLine = {
  ledger: string;
  side: LedgerSide;
  amount: number;
  group?: string;
};

export type GstCalculation = {
  taxable: number;
  gstRate: number;
  intraState: boolean;
  cgst: number;
  sgst: number;
  igst: number;
  totalTax: number;
  total: number;
};

export type DoubleEntryResult = {
  kind: AccountingVoucherKind;
  entries: DoubleEntryLine[];
  totalDebit: number;
  totalCredit: number;
  gst?: GstCalculation;
};

export function round2(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

/**
 * Pure code GST calculation (never delegated to AI).
 * Guarantees taxable + cgst + sgst + igst === total (exact to 2 decimal places).
 */
export function calculateGst(input: {
  amount: number;
  gstRate: number;
  intraState: boolean;
  inclusive?: boolean;
}): GstCalculation {
  const rate = Math.max(0, Number(input.gstRate) || 0);
  const rawAmount = Math.max(0, Number(input.amount) || 0);

  let taxable: number;
  let total: number;
  if (rate === 0) {
    taxable = round2(rawAmount);
    total = taxable;
  } else if (input.inclusive) {
    total = round2(rawAmount);
    taxable = round2(total / (1 + rate / 100));
  } else {
    taxable = round2(rawAmount);
    total = round2(taxable * (1 + rate / 100));
  }

  const totalTax = round2(total - taxable);
  let cgst = 0;
  let sgst = 0;
  let igst = 0;
  if (totalTax > 0) {
    if (input.intraState) {
      cgst = round2(totalTax / 2);
      sgst = round2(totalTax - cgst);
    } else {
      igst = totalTax;
    }
  }

  return {
    taxable,
    gstRate: rate,
    intraState: input.intraState,
    cgst,
    sgst,
    igst,
    totalTax,
    total,
  };
}

/** Verifies fundamental double-entry invariant: Total Debit === Total Credit. Throws on mismatch. */
export function assertBalanced(entries: DoubleEntryLine[]): { totalDebit: number; totalCredit: number } {
  if (!entries.length) {
    throw new Error("Double-entry voucher must contain at least two ledger lines.");
  }
  let totalDebit = 0;
  let totalCredit = 0;
  for (const entry of entries) {
    if (!entry.ledger || !entry.ledger.trim()) {
      throw new Error("Every double-entry line must specify a ledger name.");
    }
    if (!Number.isFinite(entry.amount) || entry.amount <= 0) {
      throw new Error("Every double-entry line must have a positive amount.");
    }
    if (entry.side === "DR") totalDebit += entry.amount;
    else totalCredit += entry.amount;
  }
  totalDebit = round2(totalDebit);
  totalCredit = round2(totalCredit);
  if (totalDebit !== totalCredit) {
    throw new Error("Unbalanced voucher: Total Debit (" + totalDebit + ") !== Total Credit (" + totalCredit + ").");
  }
  return { totalDebit, totalCredit };
}

function isCashOrBankLedger(name: string): boolean {
  return /\b(cash|bank|hdfc|sbi|icici|axis|kotak|bob|pnb|upi|petty cash)\b/i.test(name);
}

export type BuildDoubleEntryInput =
  | { kind: "RECEIPT"; party: string; amount: number; mode: "cash" | "bank"; bankName?: string }
  | { kind: "PAYMENT"; partyOrExpense: string; isExpense?: boolean; amount: number; mode: "cash" | "bank"; bankName?: string }
  | { kind: "CONTRA"; fromAccount: string; toAccount: string; amount: number }
  | { kind: "SALES"; party: string; amount: number; gstRate: number; inclusive?: boolean; mode: "cash" | "bank" | "credit"; bankName?: string; businessState?: string; partyState?: string }
  | { kind: "PURCHASE"; party: string; amount: number; gstRate: number; inclusive?: boolean; mode: "cash" | "bank" | "credit"; bankName?: string; businessState?: string; partyState?: string }
  | { kind: "CREDIT_NOTE"; party: string; amount: number; gstRate: number; inclusive?: boolean; businessState?: string; partyState?: string }
  | { kind: "DEBIT_NOTE"; party: string; amount: number; gstRate: number; inclusive?: boolean; businessState?: string; partyState?: string }
  | { kind: "JOURNAL"; lines: DoubleEntryLine[] };

/** Builds validated, balanced double-entry Debit/Credit lines for all 8 accounting voucher types. */
export function buildDoubleEntry(input: BuildDoubleEntryInput): DoubleEntryResult {
  const entries: DoubleEntryLine[] = [];
  let gst: GstCalculation | undefined;

  if (input.kind === "RECEIPT") {
    const amt = round2(input.amount);
    const dest = input.mode === "bank" ? (input.bankName?.trim() || "Bank Account") : "Cash";
    entries.push({ ledger: dest, side: "DR", amount: amt, group: input.mode === "bank" ? "Bank Accounts" : "Cash-in-Hand" });
    entries.push({ ledger: input.party.trim(), side: "CR", amount: amt, group: "Sundry Debtors" });
  } else if (input.kind === "PAYMENT") {
    const amt = round2(input.amount);
    const src = input.mode === "bank" ? (input.bankName?.trim() || "Bank Account") : "Cash";
    entries.push({
      ledger: input.partyOrExpense.trim(),
      side: "DR",
      amount: amt,
      group: input.isExpense ? "Indirect Expenses" : "Sundry Creditors",
    });
    entries.push({ ledger: src, side: "CR", amount: amt, group: input.mode === "bank" ? "Bank Accounts" : "Cash-in-Hand" });
  } else if (input.kind === "CONTRA") {
    const amt = round2(input.amount);
    const from = input.fromAccount.trim();
    const to = input.toAccount.trim();
    if (!isCashOrBankLedger(from) || !isCashOrBankLedger(to)) {
      throw new Error("Contra voucher sirf Cash aur Bank ledgers ke beech ho sakta hai.");
    }
    if (from.toLowerCase() === to.toLowerCase()) {
      throw new Error("Contra me source aur destination account alag hone chahiye.");
    }
    entries.push({ ledger: to, side: "DR", amount: amt, group: /cash/i.test(to) ? "Cash-in-Hand" : "Bank Accounts" });
    entries.push({ ledger: from, side: "CR", amount: amt, group: /cash/i.test(from) ? "Cash-in-Hand" : "Bank Accounts" });
  } else if (input.kind === "SALES") {
    const intra = isIntraState(input.businessState, input.partyState);
    gst = calculateGst({ amount: input.amount, gstRate: input.gstRate, intraState: intra, inclusive: input.inclusive });
    const drLedger =
      input.mode === "cash"
        ? "Cash"
        : input.mode === "bank"
          ? (input.bankName?.trim() || "Bank Account")
          : input.party.trim();
    const drGroup = input.mode === "cash" ? "Cash-in-Hand" : input.mode === "bank" ? "Bank Accounts" : "Sundry Debtors";
    entries.push({ ledger: drLedger, side: "DR", amount: gst.total, group: drGroup });
    entries.push({ ledger: "Sales Accounts", side: "CR", amount: gst.taxable, group: "Sales Accounts" });
    if (gst.cgst > 0) entries.push({ ledger: "Output CGST", side: "CR", amount: gst.cgst, group: "Duties & Taxes" });
    if (gst.sgst > 0) entries.push({ ledger: "Output SGST", side: "CR", amount: gst.sgst, group: "Duties & Taxes" });
    if (gst.igst > 0) entries.push({ ledger: "Output IGST", side: "CR", amount: gst.igst, group: "Duties & Taxes" });
  } else if (input.kind === "PURCHASE") {
    const intra = isIntraState(input.businessState, input.partyState);
    gst = calculateGst({ amount: input.amount, gstRate: input.gstRate, intraState: intra, inclusive: input.inclusive });
    const crLedger =
      input.mode === "cash"
        ? "Cash"
        : input.mode === "bank"
          ? (input.bankName?.trim() || "Bank Account")
          : input.party.trim();
    const crGroup = input.mode === "cash" ? "Cash-in-Hand" : input.mode === "bank" ? "Bank Accounts" : "Sundry Creditors";
    entries.push({ ledger: "Purchase Accounts", side: "DR", amount: gst.taxable, group: "Purchase Accounts" });
    if (gst.cgst > 0) entries.push({ ledger: "Input CGST", side: "DR", amount: gst.cgst, group: "Duties & Taxes" });
    if (gst.sgst > 0) entries.push({ ledger: "Input SGST", side: "DR", amount: gst.sgst, group: "Duties & Taxes" });
    if (gst.igst > 0) entries.push({ ledger: "Input IGST", side: "DR", amount: gst.igst, group: "Duties & Taxes" });
    entries.push({ ledger: crLedger, side: "CR", amount: gst.total, group: crGroup });
  } else if (input.kind === "CREDIT_NOTE") {
    const intra = isIntraState(input.businessState, input.partyState);
    gst = calculateGst({ amount: input.amount, gstRate: input.gstRate, intraState: intra, inclusive: input.inclusive });
    entries.push({ ledger: "Sales Return", side: "DR", amount: gst.taxable, group: "Sales Accounts" });
    if (gst.cgst > 0) entries.push({ ledger: "Output CGST", side: "DR", amount: gst.cgst, group: "Duties & Taxes" });
    if (gst.sgst > 0) entries.push({ ledger: "Output SGST", side: "DR", amount: gst.sgst, group: "Duties & Taxes" });
    if (gst.igst > 0) entries.push({ ledger: "Output IGST", side: "DR", amount: gst.igst, group: "Duties & Taxes" });
    entries.push({ ledger: input.party.trim(), side: "CR", amount: gst.total, group: "Sundry Debtors" });
  } else if (input.kind === "DEBIT_NOTE") {
    const intra = isIntraState(input.businessState, input.partyState);
    gst = calculateGst({ amount: input.amount, gstRate: input.gstRate, intraState: intra, inclusive: input.inclusive });
    entries.push({ ledger: input.party.trim(), side: "DR", amount: gst.total, group: "Sundry Creditors" });
    entries.push({ ledger: "Purchase Return", side: "CR", amount: gst.taxable, group: "Purchase Accounts" });
    if (gst.cgst > 0) entries.push({ ledger: "Input CGST", side: "CR", amount: gst.cgst, group: "Duties & Taxes" });
    if (gst.sgst > 0) entries.push({ ledger: "Input SGST", side: "CR", amount: gst.sgst, group: "Duties & Taxes" });
    if (gst.igst > 0) entries.push({ ledger: "Input IGST", side: "CR", amount: gst.igst, group: "Duties & Taxes" });
  } else if (input.kind === "JOURNAL") {
    for (const line of input.lines) {
      entries.push({ ledger: line.ledger.trim(), side: line.side, amount: round2(line.amount), group: line.group });
    }
  }

  const { totalDebit, totalCredit } = assertBalanced(entries);
  return { kind: input.kind, entries, totalDebit, totalCredit, gst };
}

export type PendingBill = {
  id?: string;
  voucherNumber: string;
  voucherDate: string;
  pendingAmount: number;
};

export type BillAllocationResult = {
  allocations: { id?: string; voucherNumber: string; amount: number }[];
  advance: number;
  summaryText: string;
};

/**
 * Bill-wise FIFO allocation (oldest pending bill first, or user-specified bill first).
 * Any remaining amount after settling pending bills becomes Advance.
 */
export function allocateBillsFifo(
  amount: number,
  pendingBills: PendingBill[],
  preferredBillNo?: string | null,
): BillAllocationResult {
  let remaining = round2(Math.max(0, amount));
  const sorted = [...pendingBills]
    .filter((b) => b.pendingAmount > 0.005)
    .sort((a, b) => a.voucherDate.localeCompare(b.voucherDate));

  if (preferredBillNo && preferredBillNo.trim()) {
    const norm = (v: string) => v.toUpperCase().replace(/[^A-Z0-9]/g, "");
    const wanted = norm(preferredBillNo);
    const idx = sorted.findIndex(
      (b) => norm(b.voucherNumber) === wanted || norm(b.voucherNumber).endsWith(wanted),
    );
    if (idx > 0) {
      const [picked] = sorted.splice(idx, 1);
      sorted.unshift(picked);
    }
  }

  const allocations: { id?: string; voucherNumber: string; amount: number }[] = [];
  for (const bill of sorted) {
    if (remaining <= 0.005) break;
    const take = round2(Math.min(remaining, bill.pendingAmount));
    if (take > 0) {
      allocations.push({ id: bill.id, voucherNumber: bill.voucherNumber, amount: take });
      remaining = round2(remaining - take);
    }
  }

  const advance = remaining > 0.005 ? remaining : 0;
  const parts = allocations.map((a) => a.voucherNumber + " me Rs " + a.amount.toLocaleString("en-IN"));
  if (advance > 0) {
    parts.push("Advance Rs " + advance.toLocaleString("en-IN"));
  }
  return {
    allocations,
    advance,
    summaryText: parts.length ? parts.join(" aur ") + (allocations.length ? " me adjust" : "") : "On Account",
  };
}

export function formatDoubleEntryLines(entries: DoubleEntryLine[]): string {
  return entries
    .map((e) => e.side + " " + e.ledger + ": Rs " + e.amount.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 }))
    .join(" | ");
}
