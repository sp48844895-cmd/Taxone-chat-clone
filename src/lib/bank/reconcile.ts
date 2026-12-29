import { toPaise } from "@/lib/accounting/engine";
import type { ParsedTransaction } from "@/lib/bank/parse";

/**
 * Matching bank statement lines to entries already in the books.
 *
 * A receipt the owner recorded on WhatsApp on Monday shows up in the bank
 * statement uploaded on Friday. Posting the statement line as well would
 * count the money twice. So before a line is offered for posting it is
 * compared with what the books already hold.
 */

/** A voucher line on a bank account already in the books. Debit is money into the bank. */
export type BookBankEntry = { voucherId: string; date: string; paise: number; moneyIn: boolean; number: string; party: string };

export type LineMatch = { index: number; voucherId: string; number: string; party: string };

function dayNumber(date: string): number {
  const time = Date.parse(date + "T00:00:00Z");
  return Number.isFinite(time) ? Math.round(time / 86_400_000) : Number.NaN;
}

/**
 * Pairs each statement line with at most one book entry: same direction,
 * same amount to the paisa, dated within `windowDays` of each other. A book
 * entry is used once, and the closest date wins, so three equal deposits in
 * a week pair off one for one instead of all claiming the same entry.
 */
export function matchStatementLines(lines: ParsedTransaction[], book: BookBankEntry[], windowDays = 3): LineMatch[] {
  const used = new Set<string>();
  const matches: LineMatch[] = [];
  lines.forEach((line, index) => {
    const credit = toPaise(line.credit || 0);
    const debit = toPaise(line.debit || 0);
    const paise = credit > 0 ? credit : debit;
    if (paise <= 0) return;
    const moneyIn = credit > 0;
    const day = dayNumber(line.postedOn);
    let best: BookBankEntry | null = null;
    let bestGap = Number.POSITIVE_INFINITY;
    for (const entry of book) {
      if (used.has(entry.voucherId) || entry.moneyIn !== moneyIn || entry.paise !== paise) continue;
      const gap = Math.abs(dayNumber(entry.date) - day);
      if (!(gap <= windowDays) || gap >= bestGap) continue;
      best = entry;
      bestGap = gap;
    }
    if (best) {
      used.add(best.voucherId);
      matches.push({ index, voucherId: best.voucherId, number: best.number, party: best.party });
    }
  });
  return matches;
}

export type BalanceCheck = { index: number; expected: string; found: string };

/**
 * Checks the running balance of a statement: each balance should be the one
 * before, less the debit, plus the credit. A line that breaks the chain was
 * misread (or a line is missing above it). Used on statements read from a
 * scan, where a wrong digit is otherwise invisible.
 */
export function checkRunningBalance(lines: ParsedTransaction[]): BalanceCheck[] {
  const problems: BalanceCheck[] = [];
  let previous: number | null = null;
  lines.forEach((line, index) => {
    if (line.balance === "") {
      previous = null;
      return;
    }
    const balance = toPaise(line.balance);
    if (previous !== null) {
      const expected = previous - toPaise(line.debit || 0) + toPaise(line.credit || 0);
      if (expected !== balance) problems.push({ index, expected: (expected / 100).toFixed(2), found: (balance / 100).toFixed(2) });
    }
    previous = balance;
  });
  return problems;
}
