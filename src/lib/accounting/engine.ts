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
  amountPaise?: number;
  group?: string;
};

export type GstCalculation = {
  taxable: number;
  taxablePaise: number;
  gstRate: number;
  intraState: boolean;
  cgst: number;
  cgstPaise: number;
  sgst: number;
  sgstPaise: number;
  igst: number;
  igstPaise: number;
  totalTax: number;
  totalTaxPaise: number;
  total: number;
  totalPaise: number;
};

export type DoubleEntryResult = {
  kind: AccountingVoucherKind;
  entries: DoubleEntryLine[];
  totalDebit: number;
  totalCredit: number;
  totalDebitPaise: number;
  totalCreditPaise: number;
  gst?: GstCalculation;
};

/** Exact integer paise conversion (never JS float arithmetic for money). */
export function toPaise(value: number | string): number {
  const num = typeof value === "string" ? Number(value.replace(/,/g, "").trim()) : Number(value);
  if (!Number.isFinite(num)) return 0;
  return Math.round((num + Number.EPSILON) * 100);
}

/** Exact conversion from integer paise back to rupees (at most 2 decimals). */
export function fromPaise(paise: number): number {
  if (!Number.isFinite(paise)) return 0;
  return Math.round(paise) / 100;
}

export function round2(value: number): number {
  return fromPaise(toPaise(value));
}

export function formatInrFromPaise(paise: number): string {
  const rupees = fromPaise(paise);
  const hasDecimals = Math.abs(Math.round(paise)) % 100 !== 0;
  return (
    "₹" +
    rupees.toLocaleString("en-IN", {
      minimumFractionDigits: hasDecimals ? 2 : 0,
      maximumFractionDigits: 2,
    })
  );
}

/**
 * Pure deterministic GST calculation in integer paise (never delegated to AI).
 * Guarantees taxablePaise + cgstPaise + sgstPaise + igstPaise === totalPaise with zero float drift.
 */
export function calculateGst(input: {
  amount: number;
  gstRate: number;
  intraState: boolean;
  inclusive?: boolean;
}): GstCalculation {
  const rate = Math.max(0, Number(input.gstRate) || 0);
  const rawPaise = Math.max(0, toPaise(input.amount));

  let taxablePaise: number;
  let totalPaise: number;
  if (rate === 0) {
    taxablePaise = rawPaise;
    totalPaise = rawPaise;
  } else if (input.inclusive) {
    totalPaise = rawPaise;
    taxablePaise = Math.round((totalPaise * 100) / (100 + rate));
  } else {
    taxablePaise = rawPaise;
    totalPaise = Math.round((taxablePaise * (100 + rate)) / 100);
  }

  const totalTaxPaise = totalPaise - taxablePaise;
  let cgstPaise = 0;
  let sgstPaise = 0;
  let igstPaise = 0;
  if (totalTaxPaise > 0) {
    if (input.intraState) {
      cgstPaise = Math.floor(totalTaxPaise / 2);
      sgstPaise = totalTaxPaise - cgstPaise;
    } else {
      igstPaise = totalTaxPaise;
    }
  }

  return {
    taxable: fromPaise(taxablePaise),
    taxablePaise,
    gstRate: rate,
    intraState: input.intraState,
    cgst: fromPaise(cgstPaise),
    cgstPaise,
    sgst: fromPaise(sgstPaise),
    sgstPaise,
    igst: fromPaise(igstPaise),
    igstPaise,
    totalTax: fromPaise(totalTaxPaise),
    totalTaxPaise,
    total: fromPaise(totalPaise),
    totalPaise,
  };
}

/** Verifies fundamental double-entry invariant in integer paise: Total Debit === Total Credit. Throws on mismatch. */
export function assertBalanced(entries: DoubleEntryLine[]): {
  totalDebit: number;
  totalCredit: number;
  totalDebitPaise: number;
  totalCreditPaise: number;
} {
  if (entries.length < 2) {
    throw new Error("Double-entry voucher must contain at least two ledger lines.");
  }
  let totalDebitPaise = 0;
  let totalCreditPaise = 0;
  for (const entry of entries) {
    if (!entry.ledger || !entry.ledger.trim()) {
      throw new Error("Every double-entry line must specify a ledger name.");
    }
    const paise = typeof entry.amountPaise === "number" ? Math.round(entry.amountPaise) : toPaise(entry.amount);
    if (!Number.isFinite(paise) || paise <= 0) {
      throw new Error("Every double-entry line must have a positive amount.");
    }
    if (entry.side === "DR") totalDebitPaise += paise;
    else totalCreditPaise += paise;
  }
  if (totalDebitPaise !== totalCreditPaise) {
    throw new Error(
      "Unbalanced voucher: Total Debit (" +
        fromPaise(totalDebitPaise) +
        ") !== Total Credit (" +
        fromPaise(totalCreditPaise) +
        ").",
    );
  }
  return {
    totalDebit: fromPaise(totalDebitPaise),
    totalCredit: fromPaise(totalCreditPaise),
    totalDebitPaise,
    totalCreditPaise,
  };
}

function isCashOrBankLedger(name: string): boolean {
  return /\b(cash|bank|hdfc|sbi|icici|axis|kotak|bob|pnb|upi|petty cash)\b/i.test(name);
}

function line(ledger: string, side: LedgerSide, amountPaise: number, group?: string): DoubleEntryLine {
  return { ledger, side, amount: fromPaise(amountPaise), amountPaise, group };
}

export type BuildDoubleEntryInput =
  | { kind: "RECEIPT"; party: string; amount: number; mode: "cash" | "bank"; bankName?: string }
  | { kind: "PAYMENT"; partyOrExpense: string; isExpense?: boolean; amount: number; mode: "cash" | "bank"; bankName?: string }
  | { kind: "CONTRA"; fromAccount: string; toAccount: string; amount: number }
  | { kind: "SALES"; party: string; amount: number; gstRate: number; inclusive?: boolean; mode: "cash" | "bank" | "credit"; bankName?: string; businessState?: string; partyState?: string }
  | { kind: "PURCHASE"; party: string; amount: number; gstRate: number; inclusive?: boolean; mode: "cash" | "bank" | "credit"; bankName?: string; businessState?: string; partyState?: string; assetLedger?: string }
  | { kind: "CREDIT_NOTE"; party: string; amount: number; gstRate: number; inclusive?: boolean; businessState?: string; partyState?: string }
  | { kind: "DEBIT_NOTE"; party: string; amount: number; gstRate: number; inclusive?: boolean; businessState?: string; partyState?: string }
  | { kind: "JOURNAL"; lines: DoubleEntryLine[] };

/** Builds validated, balanced double-entry Debit/Credit lines for all 8 accounting voucher types using integer paise. */
export function buildDoubleEntry(input: BuildDoubleEntryInput): DoubleEntryResult {
  const entries: DoubleEntryLine[] = [];
  let gst: GstCalculation | undefined;

  if (input.kind === "RECEIPT") {
    const amtPaise = toPaise(input.amount);
    const dest = input.mode === "bank" ? (input.bankName?.trim() || "Bank Account") : "Cash";
    entries.push(line(dest, "DR", amtPaise, input.mode === "bank" ? "Bank Accounts" : "Cash-in-Hand"));
    entries.push(line(input.party.trim(), "CR", amtPaise, "Sundry Debtors"));
  } else if (input.kind === "PAYMENT") {
    const amtPaise = toPaise(input.amount);
    const src = input.mode === "bank" ? (input.bankName?.trim() || "Bank Account") : "Cash";
    entries.push(
      line(input.partyOrExpense.trim(), "DR", amtPaise, input.isExpense ? "Indirect Expenses" : "Sundry Creditors"),
    );
    entries.push(line(src, "CR", amtPaise, input.mode === "bank" ? "Bank Accounts" : "Cash-in-Hand"));
  } else if (input.kind === "CONTRA") {
    const amtPaise = toPaise(input.amount);
    const from = input.fromAccount.trim();
    const to = input.toAccount.trim();
    if (!isCashOrBankLedger(from) || !isCashOrBankLedger(to)) {
      throw new Error("Contra voucher sirf Cash aur Bank ledgers ke beech ho sakta hai.");
    }
    if (from.toLowerCase() === to.toLowerCase()) {
      throw new Error("Contra me source aur destination account alag hone chahiye.");
    }
    entries.push(line(to, "DR", amtPaise, /cash/i.test(to) ? "Cash-in-Hand" : "Bank Accounts"));
    entries.push(line(from, "CR", amtPaise, /cash/i.test(from) ? "Cash-in-Hand" : "Bank Accounts"));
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
    entries.push(line(drLedger, "DR", gst.totalPaise, drGroup));
    entries.push(line("Sales Accounts", "CR", gst.taxablePaise, "Sales Accounts"));
    if (gst.cgstPaise > 0) entries.push(line("Output CGST", "CR", gst.cgstPaise, "Duties & Taxes"));
    if (gst.sgstPaise > 0) entries.push(line("Output SGST", "CR", gst.sgstPaise, "Duties & Taxes"));
    if (gst.igstPaise > 0) entries.push(line("Output IGST", "CR", gst.igstPaise, "Duties & Taxes"));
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
    const drLedger = input.assetLedger?.trim() || "Purchase Accounts";
    entries.push(line(drLedger, "DR", gst.taxablePaise, input.assetLedger?.trim() ? "Fixed Assets" : "Purchase Accounts"));
    if (gst.cgstPaise > 0) entries.push(line("Input CGST", "DR", gst.cgstPaise, "Duties & Taxes"));
    if (gst.sgstPaise > 0) entries.push(line("Input SGST", "DR", gst.sgstPaise, "Duties & Taxes"));
    if (gst.igstPaise > 0) entries.push(line("Input IGST", "DR", gst.igstPaise, "Duties & Taxes"));
    entries.push(line(crLedger, "CR", gst.totalPaise, crGroup));
  } else if (input.kind === "CREDIT_NOTE") {
    const intra = isIntraState(input.businessState, input.partyState);
    gst = calculateGst({ amount: input.amount, gstRate: input.gstRate, intraState: intra, inclusive: input.inclusive });
    entries.push(line("Sales Return", "DR", gst.taxablePaise, "Sales Accounts"));
    if (gst.cgstPaise > 0) entries.push(line("Output CGST", "DR", gst.cgstPaise, "Duties & Taxes"));
    if (gst.sgstPaise > 0) entries.push(line("Output SGST", "DR", gst.sgstPaise, "Duties & Taxes"));
    if (gst.igstPaise > 0) entries.push(line("Output IGST", "DR", gst.igstPaise, "Duties & Taxes"));
    entries.push(line(input.party.trim(), "CR", gst.totalPaise, "Sundry Debtors"));
  } else if (input.kind === "DEBIT_NOTE") {
    const intra = isIntraState(input.businessState, input.partyState);
    gst = calculateGst({ amount: input.amount, gstRate: input.gstRate, intraState: intra, inclusive: input.inclusive });
    entries.push(line(input.party.trim(), "DR", gst.totalPaise, "Sundry Creditors"));
    entries.push(line("Purchase Return", "CR", gst.taxablePaise, "Purchase Accounts"));
    if (gst.cgstPaise > 0) entries.push(line("Input CGST", "CR", gst.cgstPaise, "Duties & Taxes"));
    if (gst.sgstPaise > 0) entries.push(line("Input SGST", "CR", gst.sgstPaise, "Duties & Taxes"));
    if (gst.igstPaise > 0) entries.push(line("Input IGST", "CR", gst.igstPaise, "Duties & Taxes"));
  } else if (input.kind === "JOURNAL") {
    for (const item of input.lines) {
      const paise = typeof item.amountPaise === "number" ? Math.round(item.amountPaise) : toPaise(item.amount);
      entries.push(line(item.ledger.trim(), item.side, paise, item.group));
    }
  }

  const { totalDebit, totalCredit, totalDebitPaise, totalCreditPaise } = assertBalanced(entries);
  return { kind: input.kind, entries, totalDebit, totalCredit, totalDebitPaise, totalCreditPaise, gst };
}

/** Builds a balanced reversal (opposite DR/CR) for immutable ledger undo instead of hard-deleting. */
export function buildReversalEntries(originalEntries: DoubleEntryLine[]): DoubleEntryResult {
  const flipped: DoubleEntryLine[] = originalEntries.map((entry) => {
    const paise = typeof entry.amountPaise === "number" ? Math.round(entry.amountPaise) : toPaise(entry.amount);
    return line(entry.ledger.trim(), entry.side === "DR" ? "CR" : "DR", paise, entry.group);
  });
  const { totalDebit, totalCredit, totalDebitPaise, totalCreditPaise } = assertBalanced(flipped);
  return { kind: "JOURNAL", entries: flipped, totalDebit, totalCredit, totalDebitPaise, totalCreditPaise };
}

/** IST YYYY-MM-DD helper (safe regardless of server timezone). */
export function istDateString(now: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}

/** Indian Financial Year bounds (April 1 to March 31) in IST for a given reference date. */
export function currentIndianFinancialYear(now: Date = new Date()): { start: string; end: string; label: string } {
  const today = istDateString(now);
  const [yStr, mStr] = today.split("-");
  const year = Number(yStr);
  const month = Number(mStr);
  const fyStartYear = month >= 4 ? year : year - 1;
  const fyEndYear = fyStartYear + 1;
  return {
    start: fyStartYear + "-04-01",
    end: fyEndYear + "-03-31",
    label: "FY " + fyStartYear + "-" + String(fyEndYear).slice(-2),
  };
}

export type FinancialYearValidation = {
  validFormat: boolean;
  inCurrentFy: boolean;
  isFuture: boolean;
  fyLabel: string;
  warning?: string;
};

export function validateFinancialYearDate(dateStr: string, now: Date = new Date()): FinancialYearValidation {
  const fy = currentIndianFinancialYear(now);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
    return { validFormat: false, inCurrentFy: false, isFuture: false, fyLabel: fy.label, warning: "Date format YYYY-MM-DD hona chahiye." };
  }
  const [y, m, d] = dateStr.split("-").map(Number);
  const probe = new Date(Date.UTC(y, m - 1, d));
  if (probe.getUTCFullYear() !== y || probe.getUTCMonth() !== m - 1 || probe.getUTCDate() !== d) {
    return { validFormat: false, inCurrentFy: false, isFuture: false, fyLabel: fy.label, warning: "Ye valid calendar date nahi hai." };
  }
  const todayIst = istDateString(now);
  const isFuture = dateStr > todayIst;
  const inCurrentFy = dateStr >= fy.start && dateStr <= fy.end;
  if (isFuture) {
    return {
      validFormat: true,
      inCurrentFy,
      isFuture: true,
      fyLabel: fy.label,
      warning: "Date (" + dateStr + ") aaj (" + todayIst + ") ke baad ki hai — confirm kar lein.",
    };
  }
  if (!inCurrentFy) {
    return {
      validFormat: true,
      inCurrentFy: false,
      isFuture: false,
      fyLabel: fy.label,
      warning: "Date (" + dateStr + ") current " + fy.label + " (" + fy.start + " se " + fy.end + ") ke bahar hai.",
    };
  }
  return { validFormat: true, inCurrentFy: true, isFuture: false, fyLabel: fy.label };
}

export type InvariantSeverity = "error" | "warning";

export type InvariantCode =
  | "INVALID_AMOUNT"
  | "UNBALANCED"
  | "INVALID_DATE"
  | "PERIOD_LOCKED"
  | "OUTSIDE_FY"
  | "FUTURE_DATE"
  | "POSSIBLE_DUPLICATE"
  | "ANOMALY_10X"
  | "NEGATIVE_CASH"
  | "NEGATIVE_STOCK"
  | "HIGH_VALUE";

export type InvariantIssue = {
  code: InvariantCode;
  severity: InvariantSeverity;
  message: string;
};

export type ExistingDayEntry = {
  kind: AccountingVoucherKind;
  party: string;
  amountPaise: number;
  date: string;
};

export type StockAvailabilityCheck = {
  itemName: string;
  requestedQty: number;
  availableQty: number;
  unit?: string;
};

export type VoucherInvariantInput = {
  result: DoubleEntryResult;
  party: string;
  voucherDate: string;
  mode?: "cash" | "bank" | "credit";
  now?: Date;
  lockedThroughDate?: string | null;
  sameDayEntries?: ExistingDayEntry[];
  partyAvgAmountPaise?: number | null;
  cashBalancePaise?: number | null;
  stockChecks?: StockAvailabilityCheck[];
  highValueThresholdPaise?: number;
};

export type VoucherInvariantReport = {
  ok: boolean;
  requiresExtraConfirm: boolean;
  errors: InvariantIssue[];
  warnings: InvariantIssue[];
};

export const DEFAULT_HIGH_VALUE_PAISE = 5_000_000;

/** Pure deterministic accounting invariant & sanity checker. */
export function validateVoucherInvariants(input: VoucherInvariantInput): VoucherInvariantReport {
  const errors: InvariantIssue[] = [];
  const warnings: InvariantIssue[] = [];
  const now = input.now ?? new Date();
  const amountPaise = input.result.totalDebitPaise;

  if (!Number.isFinite(amountPaise) || amountPaise <= 0) {
    errors.push({ code: "INVALID_AMOUNT", severity: "error", message: "Entry ka amount ₹0 se zyada hona chahiye." });
  }
  if (input.result.totalDebitPaise !== input.result.totalCreditPaise) {
    errors.push({ code: "UNBALANCED", severity: "error", message: "Journal unbalanced hai: Total Debit aur Total Credit barabar nahi hain." });
  }

  const fyCheck = validateFinancialYearDate(input.voucherDate, now);
  if (!fyCheck.validFormat) {
    errors.push({ code: "INVALID_DATE", severity: "error", message: fyCheck.warning || "Invalid voucher date." });
  } else {
    if (fyCheck.isFuture) {
      warnings.push({ code: "FUTURE_DATE", severity: "warning", message: fyCheck.warning! });
    } else if (!fyCheck.inCurrentFy) {
      warnings.push({ code: "OUTSIDE_FY", severity: "warning", message: fyCheck.warning! });
    }
  }

  const lockDate = (input.lockedThroughDate ?? "").trim();
  if (lockDate && /^\d{4}-\d{2}-\d{2}$/.test(lockDate) && fyCheck.validFormat && input.voucherDate <= lockDate) {
    errors.push({
      code: "PERIOD_LOCKED",
      severity: "error",
      message: lockDate + " tak ka period locked hai (CA closed). Purani tareekh (" + input.voucherDate + ") me entry nahi daal sakte.",
    });
  }

  const normParty = input.party.trim().toLowerCase();
  if (normParty && input.sameDayEntries?.length) {
    const dup = input.sameDayEntries.find(
      (e) =>
        e.kind === input.result.kind &&
        e.date === input.voucherDate &&
        e.amountPaise === amountPaise &&
        e.party.trim().toLowerCase() === normParty,
    );
    if (dup) {
      warnings.push({
        code: "POSSIBLE_DUPLICATE",
        severity: "warning",
        message: "Chetavani: Aaj (" + input.voucherDate + ") " + input.party + " ke liye " + formatInrFromPaise(amountPaise) + " ki same entry pehle se hai — kahin duplicate toh nahi?",
      });
    }
  }

  if (input.partyAvgAmountPaise && input.partyAvgAmountPaise > 0 && amountPaise >= input.partyAvgAmountPaise * 10) {
    warnings.push({
      code: "ANOMALY_10X",
      severity: "warning",
      message: "Chetavani: " + formatInrFromPaise(amountPaise) + " is party ki aam entry (" + formatInrFromPaise(input.partyAvgAmountPaise) + ") se 10x ya zyada hai — amount dobara check kar lein.",
    });
  }

  if (typeof input.cashBalancePaise === "number") {
    const cashOutflowPaise = input.result.entries
      .filter((e) => e.side === "CR" && /^cash$/i.test(e.ledger.trim()))
      .reduce((sum, e) => sum + (e.amountPaise ?? toPaise(e.amount)), 0);
    if (cashOutflowPaise > 0 && input.cashBalancePaise - cashOutflowPaise < 0) {
      warnings.push({
        code: "NEGATIVE_CASH",
        severity: "warning",
        message: "Chetavani: Is entry ke baad Cash balance negative (" + formatInrFromPaise(input.cashBalancePaise - cashOutflowPaise) + ") ho jayega. Kahin koi receipt entry chhoot toh nahi gayi?",
      });
    }
  }

  if (input.stockChecks?.length) {
    for (const sc of input.stockChecks) {
      if (sc.requestedQty > 0 && sc.availableQty - sc.requestedQty < 0) {
        const unit = sc.unit ? " " + sc.unit : "";
        warnings.push({
          code: "NEGATIVE_STOCK",
          severity: "warning",
          message: "Chetavani: " + sc.itemName + " ka stock sirf " + sc.availableQty + unit + " hai, par " + sc.requestedQty + unit + " nikal raha hai (stock negative ho jayega).",
        });
      }
    }
  }

  const threshold = input.highValueThresholdPaise ?? DEFAULT_HIGH_VALUE_PAISE;
  let requiresExtraConfirm = false;
  if (threshold > 0 && amountPaise >= threshold) {
    requiresExtraConfirm = true;
    warnings.push({
      code: "HIGH_VALUE",
      severity: "warning",
      message: "Badi entry (" + formatInrFromPaise(amountPaise) + " >= " + formatInrFromPaise(threshold) + "): Save karne se pehle party aur amount dhyan se verify kar lein.",
    });
  }

  return { ok: errors.length === 0, requiresExtraConfirm, errors, warnings };
}

/** Plain-language Hinglish/Hindi "Kyun?" explanation of a double-entry voucher. */
export function explainVoucherInPlainHindi(input: {
  result: DoubleEntryResult;
  party?: string;
  mode?: "cash" | "bank" | "credit";
  bankName?: string;
}): string {
  const { result } = input;
  const totalStr = formatInrFromPaise(result.totalDebitPaise);
  const party = (input.party || "").trim() || "Party";
  const account = input.mode === "bank" ? (input.bankName?.trim() || "Bank Account") : "Cash";

  if (result.kind === "RECEIPT") {
    const dr = result.entries.find((e) => e.side === "DR")?.ledger || account;
    const cr = result.entries.find((e) => e.side === "CR")?.ledger || party;
    return cr + " ka baaki (lena) " + totalStr + " kam hoga, aur " + dr + " mein " + totalStr + " badhega. (Dr " + dr + ", Cr " + cr + ")";
  }
  if (result.kind === "PAYMENT") {
    const dr = result.entries.find((e) => e.side === "DR");
    const cr = result.entries.find((e) => e.side === "CR")?.ledger || account;
    if (dr?.group === "Indirect Expenses") {
      return dr.ledger + " kharche mein " + totalStr + " judega, aur " + cr + " se " + totalStr + " kam hoga. (Dr " + dr.ledger + ", Cr " + cr + ")";
    }
    const pName = dr?.ledger || party;
    return pName + " ko dena (baaki) " + totalStr + " kam hoga, aur " + cr + " se " + totalStr + " kam hoga. (Dr " + pName + ", Cr " + cr + ")";
  }
  if (result.kind === "CONTRA") {
    const dr = result.entries.find((e) => e.side === "DR")?.ledger || "Destination";
    const cr = result.entries.find((e) => e.side === "CR")?.ledger || "Source";
    return cr + " se " + totalStr + " nikal kar " + dr + " mein jayega — ye internal transfer hai, profit/loss par asar nahi padega.";
  }
  if (result.kind === "SALES") {
    const gstPart =
      result.gst && result.gst.totalTaxPaise > 0
        ? result.gst.intraState
          ? " (Taxable " + formatInrFromPaise(result.gst.taxablePaise) + " + CGST " + formatInrFromPaise(result.gst.cgstPaise) + " + SGST " + formatInrFromPaise(result.gst.sgstPaise) + ")"
          : " (Taxable " + formatInrFromPaise(result.gst.taxablePaise) + " + IGST " + formatInrFromPaise(result.gst.igstPaise) + ")"
        : "";
    if (input.mode === "credit") {
      return "Sales mein " + totalStr + gstPart + " judega, aur " + party + " par " + totalStr + " udhaar (baaki lena) badhega.";
    }
    const dr = result.entries.find((e) => e.side === "DR")?.ledger || account;
    return "Sales mein " + totalStr + gstPart + " judega, aur " + dr + " mein " + totalStr + " turant aayega.";
  }
  if (result.kind === "PURCHASE") {
    const gstPart =
      result.gst && result.gst.totalTaxPaise > 0
        ? result.gst.intraState
          ? " (Taxable " + formatInrFromPaise(result.gst.taxablePaise) + " + Input CGST " + formatInrFromPaise(result.gst.cgstPaise) + " + SGST " + formatInrFromPaise(result.gst.sgstPaise) + ")"
          : " (Taxable " + formatInrFromPaise(result.gst.taxablePaise) + " + Input IGST " + formatInrFromPaise(result.gst.igstPaise) + ")"
        : "";
    if (input.mode === "credit") {
      return "Purchase mein " + totalStr + gstPart + " judega, aur " + party + " ko " + totalStr + " udhaar (dena) badhega.";
    }
    const cr = result.entries.find((e) => e.side === "CR")?.ledger || account;
    return "Purchase mein " + totalStr + gstPart + " judega, aur " + cr + " se " + totalStr + " kam hoga.";
  }
  if (result.kind === "CREDIT_NOTE") {
    return party + " ka maal wapas (Sales Return) " + totalStr + " darj hoga, aur " + party + " ka baaki (lena) " + totalStr + " kam hoga.";
  }
  if (result.kind === "DEBIT_NOTE") {
    return party + " ko maal wapas (Purchase Return) " + totalStr + " darj hoga, aur " + party + " ko dena " + totalStr + " kam hoga.";
  }
  const drList = result.entries.filter((e) => e.side === "DR").map((e) => e.ledger + " (" + formatInrFromPaise(e.amountPaise ?? toPaise(e.amount)) + ")").join(", ");
  const crList = result.entries.filter((e) => e.side === "CR").map((e) => e.ledger + " (" + formatInrFromPaise(e.amountPaise ?? toPaise(e.amount)) + ")").join(", ");
  return "Journal entry: Debit " + drList + " aur Credit " + crList + " — dono taraf " + totalStr + " barabar hai.";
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

export function allocateBillsFifo(
  amount: number,
  pendingBills: PendingBill[],
  preferredBillNo?: string | null,
): BillAllocationResult {
  let remainingPaise = Math.max(0, toPaise(amount));
  const sorted = [...pendingBills]
    .filter((b) => toPaise(b.pendingAmount) > 0)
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
    if (remainingPaise <= 0) break;
    const takePaise = Math.min(remainingPaise, toPaise(bill.pendingAmount));
    if (takePaise > 0) {
      allocations.push({ id: bill.id, voucherNumber: bill.voucherNumber, amount: fromPaise(takePaise) });
      remainingPaise -= takePaise;
    }
  }

  const advance = remainingPaise > 0 ? fromPaise(remainingPaise) : 0;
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


export type InvoiceLineInput = {
  /** Taxable value of the line in rupees (or the tax-inclusive value when `inclusive` is set). */
  amount: number;
  gstRate: number;
};

export type InvoiceEntryInput = {
  kind: "SALES" | "PURCHASE" | "CREDIT_NOTE" | "DEBIT_NOTE";
  party: string;
  lines: InvoiceLineInput[];
  intraState: boolean;
  inclusive?: boolean;
  mode?: "cash" | "bank" | "credit";
  bankName?: string;
  /** Round the invoice total to the nearest rupee, posting the difference to Round Off. */
  roundToRupee?: boolean;
  /** Ledger debited for a purchase when it is not stock for resale (a fixed asset). */
  assetLedger?: string;
};

export type InvoiceRateSummary = { gstRate: number; taxablePaise: number; cgstPaise: number; sgstPaise: number; igstPaise: number };

export type InvoiceEntryResult = DoubleEntryResult & {
  rates: InvoiceRateSummary[];
  taxablePaise: number;
  taxPaise: number;
  roundOffPaise: number;
  totalPaise: number;
};

/**
 * Builds the entry for an invoice whose lines carry different GST rates.
 *
 * Tax is worked out per rate on the total taxable value at that rate (the
 * way a return reports it), not per line, so rounding does not drift with
 * the number of lines. The optional round-off brings the invoice total to a
 * whole rupee and is posted to its own ledger so the entry still balances
 * to the paisa.
 */
export function buildInvoiceEntry(input: InvoiceEntryInput): InvoiceEntryResult {
  const byRate = new Map<number, number>();
  for (const item of input.lines) {
    const rate = Math.max(0, Number(item.gstRate) || 0);
    const raw = Math.max(0, toPaise(item.amount));
    const taxable = input.inclusive && rate > 0 ? Math.round((raw * 100) / (100 + rate)) : raw;
    byRate.set(rate, (byRate.get(rate) ?? 0) + taxable);
  }
  const rates: InvoiceRateSummary[] = [];
  let taxablePaise = 0;
  let cgstPaise = 0;
  let sgstPaise = 0;
  let igstPaise = 0;
  for (const [gstRate, taxable] of [...byRate.entries()].sort((a, b) => a[0] - b[0])) {
    const tax = Math.round((taxable * gstRate) / 100);
    const cgst = input.intraState ? Math.floor(tax / 2) : 0;
    const sgst = input.intraState ? tax - cgst : 0;
    const igst = input.intraState ? 0 : tax;
    rates.push({ gstRate, taxablePaise: taxable, cgstPaise: cgst, sgstPaise: sgst, igstPaise: igst });
    taxablePaise += taxable;
    cgstPaise += cgst;
    sgstPaise += sgst;
    igstPaise += igst;
  }
  const taxPaise = cgstPaise + sgstPaise + igstPaise;
  const exact = taxablePaise + taxPaise;
  const totalPaise = input.roundToRupee ? Math.round(exact / 100) * 100 : exact;
  const roundOffPaise = totalPaise - exact;

  const outward = input.kind === "SALES" || input.kind === "CREDIT_NOTE";
  // The side the party (or cash/bank) sits on: debit for a sale and a debit note.
  const partySide: LedgerSide = input.kind === "SALES" || input.kind === "DEBIT_NOTE" ? "DR" : "CR";
  const otherSide: LedgerSide = partySide === "DR" ? "CR" : "DR";
  const mode = input.kind === "SALES" || input.kind === "PURCHASE" ? input.mode ?? "credit" : "credit";
  const partyLedger = mode === "cash" ? "Cash" : mode === "bank" ? input.bankName?.trim() || "Bank Account" : input.party.trim();
  const partyGroup = mode === "cash" ? "Cash-in-Hand" : mode === "bank" ? "Bank Accounts" : outward ? "Sundry Debtors" : "Sundry Creditors";
  const valueLedger =
    input.kind === "SALES" ? "Sales Accounts" : input.kind === "CREDIT_NOTE" ? "Sales Return" : input.kind === "DEBIT_NOTE" ? "Purchase Return" : input.assetLedger?.trim() || "Purchase Accounts";
  const valueGroup = outward ? "Sales Accounts" : input.kind === "PURCHASE" && input.assetLedger?.trim() ? "Fixed Assets" : "Purchase Accounts";
  const taxPrefix = outward ? "Output" : "Input";

  const entries: DoubleEntryLine[] = [];
  const push = (ledger: string, side: LedgerSide, paise: number, group: string) => {
    if (paise > 0) entries.push(line(ledger, side, paise, group));
  };
  push(partyLedger, partySide, totalPaise, partyGroup);
  push(valueLedger, otherSide, taxablePaise, valueGroup);
  push(taxPrefix + " CGST", otherSide, cgstPaise, "Duties & Taxes");
  push(taxPrefix + " SGST", otherSide, sgstPaise, "Duties & Taxes");
  push(taxPrefix + " IGST", otherSide, igstPaise, "Duties & Taxes");
  if (roundOffPaise > 0) push("Round Off", otherSide, roundOffPaise, "Indirect Expenses");
  if (roundOffPaise < 0) push("Round Off", partySide, -roundOffPaise, "Indirect Expenses");

  const { totalDebit, totalCredit, totalDebitPaise, totalCreditPaise } = assertBalanced(entries);
  return { kind: input.kind, entries, totalDebit, totalCredit, totalDebitPaise, totalCreditPaise, rates, taxablePaise, taxPaise, roundOffPaise, totalPaise };
}
