export type LedgerRef = {
  name: string;
  parent: string;
};

export type VoucherKind = "SALES" | "PURCHASE" | "PAYMENT" | "RECEIPT" | "CONTRA" | "CREDIT_NOTE" | "DEBIT_NOTE" | "JOURNAL";

export type ParsedVoucherRow = {
  voucherDate: string;
  voucherNumber: string;
  partyLedger: string;
  accountLedger: string;
  amount: string;
  kind: VoucherKind;
};

export type LedgerMatch = {
  name: string;
  parent: string;
  create: boolean;
};

const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

export function parseVoucherCsv(csv: string): ParsedVoucherRow[] {
  const lines = csv
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  const rows: ParsedVoucherRow[] = [];
  lines.forEach((line, index) => {
    const cells = splitCsvLine(line);
    if (index === 0 && cells[0]?.toLowerCase() === "date") {
      return;
    }
    if (cells.length < 5) {
      throw new Error(`Row ${index + 1} needs date, number, party, ledger, and amount.`);
    }
    const date = cells[0]?.trim() ?? "";
    const voucherNumber = cells[1]?.trim() ?? "";
    const partyLedger = cells[2]?.trim() ?? "";
    const accountLedger = cells[3]?.trim() ?? "";
    const amount = normalizeAmount(cells[4] ?? "");
    const kind = parseKind(cells[5]);
    if (!DATE_PATTERN.test(date)) {
      throw new Error(`Row ${index + 1} date must be YYYY-MM-DD.`);
    }
    if (!voucherNumber || !partyLedger || !accountLedger) {
      throw new Error(`Row ${index + 1} is missing a voucher number, party, or ledger.`);
    }
    if (!amount) {
      throw new Error(`Row ${index + 1} amount must be a positive number.`);
    }
    rows.push({ voucherDate: date, voucherNumber, partyLedger, accountLedger, amount, kind });
  });
  if (rows.length === 0) {
    throw new Error("Paste at least one voucher row.");
  }
  return rows;
}

export function tallyDate(isoDate: string): string {
  return isoDate.replaceAll("-", "");
}

export function matchLedger(wanted: string, ledgers: LedgerRef[], fallbackParent: string): LedgerMatch {
  const target = normalizeName(wanted);
  const exact = ledgers.find((ledger) => normalizeName(ledger.name) === target);
  if (exact) {
    return { name: exact.name, parent: exact.parent, create: false };
  }
  if (target.length >= 4) {
    const partial = ledgers.find((ledger) => {
      const name = normalizeName(ledger.name);
      return name.includes(target) || target.includes(name);
    });
    if (partial) {
      return { name: partial.name, parent: partial.parent, create: false };
    }
  }
  return { name: wanted.trim(), parent: fallbackParent, create: true };
}

export function partyParent(kind: VoucherKind): string {
  switch (kind) {
    case "SALES":
      return "Sundry Debtors";
    case "PURCHASE":
      return "Sundry Creditors";
    case "PAYMENT":
      return "Indirect Expenses";
    case "RECEIPT":
      return "Indirect Incomes";
    case "CONTRA":
      return "Cash-in-Hand";
    case "CREDIT_NOTE":
      return "Sundry Debtors";
    case "DEBIT_NOTE":
      return "Sundry Creditors";
    case "JOURNAL":
      return "Suspense A/c";
    default: {
      const exhaustive: never = kind;
      return exhaustive;
    }
  }
}

export function accountParent(kind: VoucherKind): string {
  switch (kind) {
    case "SALES":
      return "Sales Accounts";
    case "PURCHASE":
      return "Purchase Accounts";
    case "PAYMENT":
    case "RECEIPT":
    case "CONTRA":
      return "Bank Accounts";
    case "CREDIT_NOTE":
      return "Sales Accounts";
    case "DEBIT_NOTE":
      return "Purchase Accounts";
    case "JOURNAL":
      return "Suspense A/c";
    default: {
      const exhaustive: never = kind;
      return exhaustive;
    }
  }
}

export function missingLedgers(
  rows: { partyLedger: string; accountLedger: string; kind: VoucherKind }[],
  ledgers: LedgerRef[],
): LedgerMatch[] {
  const missing = new Map<string, LedgerMatch>();
  for (const row of rows) {
    const party = matchLedger(row.partyLedger, ledgers, partyParent(row.kind));
    const account = matchLedger(row.accountLedger, ledgers, accountParent(row.kind));
    if (party.create) {
      missing.set(normalizeName(party.name), party);
    }
    if (account.create) {
      missing.set(normalizeName(account.name), account);
    }
  }
  return [...missing.values()];
}

export function findForeignIdentifiers(
  body: string,
  others: { phone: string; gstin: string | null }[],
): "gstin" | "phone" | null {
  for (const other of others) {
    if (other.gstin && body.includes(other.gstin)) {
      return "gstin";
    }
    if (other.phone && body.includes(other.phone)) {
      return "phone";
    }
  }
  return null;
}

function parseKind(cell: string | undefined): VoucherKind {
  const value = cell?.trim().toLowerCase() ?? "";
  if (value === "purchase" || value === "purchases") {
    return "PURCHASE";
  }
  return "SALES";
}

function normalizeAmount(input: string): string | null {
  const cleaned = input.replace(/,/g, "").replace(/₹/g, "").trim();
  if (!/^\d+(\.\d{1,2})?$/.test(cleaned)) {
    return null;
  }
  const value = Number(cleaned);
  if (!Number.isFinite(value) || value <= 0) {
    return null;
  }
  return value.toFixed(2);
}

function normalizeName(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, " ");
}

function splitCsvLine(line: string): string[] {
  const cells: string[] = [];
  let current = "";
  let quoted = false;
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index];
    if (char === '"') {
      quoted = !quoted;
      continue;
    }
    if (char === "," && !quoted) {
      cells.push(current.trim());
      current = "";
      continue;
    }
    current += char ?? "";
  }
  cells.push(current.trim());
  return cells;
}
