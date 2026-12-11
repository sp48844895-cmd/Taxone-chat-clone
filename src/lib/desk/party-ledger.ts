/** Party-wise history: one row per party with totals, and a chronological ledger with running balance. Pure, shared by the panel and the WhatsApp hisab. */

export type LedgerVoucher = {
  id: string;
  kind: string;
  voucherDate: string;
  voucherNumber: string;
  partyLedger: string;
  amount: string;
  taxable: string;
  cgst: string;
  sgst: string;
  igst: string;
  status: string;
  createdAt?: Date | string;
};

export type PartyInfo = { id: string; name: string; gstin: string; phone: string; email: string };

export type PartySummary = PartyInfo & {
  sales: number;
  purchases: number;
  payments: number;
  receipts: number;
  /** Positive: lena hai (party owes us). Negative: dena hai (we owe the party). */
  net: number;
  entries: number;
  lastDate: string;
};

export type LedgerRow = {
  id: string;
  date: string;
  kind: string;
  number: string;
  debit: number;
  credit: number;
  gst: number;
  balance: number;
  status: string;
};

const num = (value: unknown) => Number(String(value ?? "").replace(/[,₹\s]/g, "")) || 0;
const round2 = (value: number) => Math.round(value * 100) / 100;
export const partyKey = (name: string) => name.trim().toLowerCase().replace(/\s+/g, " ");

/** Debit raises what the party owes us (sale, payment to party); credit lowers it (receipt, purchase). */
export function debitCredit(kind: string, amount: number): { debit: number; credit: number } {
  if (kind === "SALES" || kind === "PAYMENT") return { debit: amount, credit: 0 };
  if (kind === "PURCHASE" || kind === "RECEIPT") return { debit: 0, credit: amount };
  return { debit: 0, credit: 0 };
}

export function summarizeParties(parties: PartyInfo[], vouchers: LedgerVoucher[]): PartySummary[] {
  const map = new Map<string, PartySummary>();
  for (const party of parties) {
    map.set(partyKey(party.name), { ...party, sales: 0, purchases: 0, payments: 0, receipts: 0, net: 0, entries: 0, lastDate: "" });
  }
  for (const voucher of vouchers) {
    const key = partyKey(voucher.partyLedger);
    if (!key) continue;
    let row = map.get(key);
    if (!row) {
      row = { id: "", name: voucher.partyLedger.trim(), gstin: "", phone: "", email: "", sales: 0, purchases: 0, payments: 0, receipts: 0, net: 0, entries: 0, lastDate: "" };
      map.set(key, row);
    }
    const amount = num(voucher.amount);
    if (voucher.kind === "SALES") row.sales += amount;
    if (voucher.kind === "PURCHASE") row.purchases += amount;
    if (voucher.kind === "PAYMENT") row.payments += amount;
    if (voucher.kind === "RECEIPT") row.receipts += amount;
    row.entries += 1;
    if (voucher.voucherDate > row.lastDate) row.lastDate = voucher.voucherDate;
  }
  return [...map.values()].map((row) => ({
    ...row,
    sales: round2(row.sales),
    purchases: round2(row.purchases),
    payments: round2(row.payments),
    receipts: round2(row.receipts),
    net: round2(row.sales - row.receipts - row.purchases + row.payments),
  }));
}

export function buildLedger(vouchers: LedgerVoucher[]): { rows: LedgerRow[]; closing: number } {
  const sorted = [...vouchers].sort((a, b) => a.voucherDate.localeCompare(b.voucherDate) || String(a.createdAt ?? "").localeCompare(String(b.createdAt ?? "")) || a.voucherNumber.localeCompare(b.voucherNumber));
  let balance = 0;
  const rows = sorted.map((voucher) => {
    const { debit, credit } = debitCredit(voucher.kind, num(voucher.amount));
    balance = round2(balance + debit - credit);
    return {
      id: voucher.id,
      date: voucher.voucherDate,
      kind: voucher.kind,
      number: voucher.voucherNumber,
      debit,
      credit,
      gst: round2(num(voucher.cgst) + num(voucher.sgst) + num(voucher.igst)),
      balance,
      status: voucher.status,
    };
  });
  return { rows, closing: balance };
}

export function balanceLabel(net: number): string {
  if (net > 0.004) return "Lena hai";
  if (net < -0.004) return "Dena hai";
  return "Settled";
}
