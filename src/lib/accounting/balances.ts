import { round2 } from "@/lib/accounting/engine";

/**
 * Which vouchers count towards balances and reports.
 *
 * Undo marks the original voucher CANCELLED and records a reversal voucher
 * that points back at it. Until entry lines live in their own table, both
 * halves of that pair are left out, so an undone entry nets to nothing.
 * Counting only one half was the bug that left cash short after an undo.
 */
export const LIVE_VOUCHER = { status: { not: "CANCELLED" as const }, reversesId: null };

export type BalanceVoucher = {
  kind: string;
  amount: string | number | null;
  accountLedger: string | null;
  partyLedger: string | null;
  ledgerEntries: unknown;
  status?: string | null;
  reversesId?: string | null;
};

export type BalanceMoney = { type: string; amount: string | number | { toString(): string } | null; mode: string | null };

export function isLiveVoucher(voucher: { status?: string | null; reversesId?: string | null }): boolean {
  return voucher.status !== "CANCELLED" && !voucher.reversesId;
}

export function cashAndBankFrom(allVouchers: BalanceVoucher[], money: BalanceMoney[]): { cash: number; bank: number } {
  const vouchers = allVouchers.filter(isLiveVoucher);
  let cash = 0;
  let bank = 0;

  for (const v of vouchers) {
    const amt = Number(v.amount || 0);
    if (!Number.isFinite(amt) || amt <= 0) continue;

    // Prefer exact double-entry lines when recorded
    if (Array.isArray(v.ledgerEntries) && v.ledgerEntries.length > 0) {
      for (const rawLine of v.ledgerEntries as Array<{ ledger?: string; side?: string; amount?: number }>) {
        const ledger = String(rawLine.ledger ?? "").toLowerCase();
        const val = Number(rawLine.amount ?? 0);
        const sign = rawLine.side === "DR" ? 1 : -1;
        if (/cash/.test(ledger)) cash += sign * val;
        else if (/bank|hdfc|sbi|icici|axis|kotak|upi/.test(ledger)) bank += sign * val;
      }
      continue;
    }

    const acct = (v.accountLedger || "").toLowerCase();
    const isBank = /bank|upi|neft|rtgs|cheque/.test(acct);
    const isCash = /cash/.test(acct);
    if (v.kind === "RECEIPT") {
      if (isBank) bank += amt;
      else cash += amt;
    } else if (v.kind === "PAYMENT") {
      if (isBank) bank -= amt;
      else cash -= amt;
    } else if (v.kind === "CONTRA") {
      const to = (v.partyLedger || "").toLowerCase();
      if (/cash/.test(to) && isBank) {
        cash += amt;
        bank -= amt;
      } else if (/bank/.test(to) && isCash) {
        bank += amt;
        cash -= amt;
      }
    }
  }

  for (const m of money) {
    const amt = Number(m.amount || 0);
    const sign = m.type === "INCOME" ? 1 : -1;
    if (/bank|upi/i.test(m.mode || "")) bank += sign * amt;
    else cash += sign * amt;
  }

  return { cash: round2(cash), bank: round2(bank) };
}
