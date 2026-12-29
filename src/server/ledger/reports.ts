import "server-only";

import { prisma } from "@/lib/db";
import { toPaise } from "@/lib/accounting/engine";
import { BANK_GROUP, CASH_GROUP, nameKey, PARTY_GROUPS, type Nature } from "@/lib/ledger/chart";
import {
  balanceSheet,
  closing,
  profitAndLoss,
  runningStatement,
  trialBalance,
  type AccountBalance,
  type BalanceSheet,
  type ProfitAndLoss,
  type StockValues,
  type TrialBalance,
} from "@/lib/ledger/reports";
import { ensureLedgerCurrent } from "@/server/ledger/post";

export type Period = { from?: string; to?: string };

/**
 * Every account's debit and credit totals for a period, read from entry lines.
 * Opening balances are included only when the period starts at the beginning
 * of the books (no `from`), which is what a balance as on a date needs.
 */
export async function accountBalances(clientId: string, period: Period = {}): Promise<AccountBalance[]> {
  await ensureLedgerCurrent(clientId);
  const dateFilter = period.from || period.to ? { entryDate: { ...(period.from ? { gte: period.from } : {}), ...(period.to ? { lte: period.to } : {}) } } : {};
  const [accounts, sums] = await Promise.all([
    prisma.account.findMany({ where: { clientId }, include: { group: { select: { name: true, nature: true } } } }),
    prisma.entryLine.groupBy({ by: ["accountId", "side"], where: { clientId, ...dateFilter }, _sum: { amountPaise: true } }),
  ]);
  const debit = new Map<string, number>();
  const credit = new Map<string, number>();
  for (const row of sums) {
    const paise = Number(row._sum.amountPaise ?? 0);
    (row.side === "DR" ? debit : credit).set(row.accountId, paise);
  }
  return accounts.map((account) => ({
    accountId: account.id,
    account: account.name,
    group: account.group.name,
    nature: account.group.nature as Nature,
    openingPaise: period.from ? 0 : Number(account.openingPaise),
    debitPaise: debit.get(account.id) ?? 0,
    creditPaise: credit.get(account.id) ?? 0,
  }));
}

/**
 * Stock value at cost. `openingPaise` is stock held before the first entry
 * of the range (for the whole books: the opening quantities on the items);
 * `closingPaise` is stock on the `to` date.
 */
export async function stockValues(clientId: string, period: Period = {}): Promise<StockValues> {
  const items = await prisma.stockItem.findMany({
    where: { clientId },
    select: { openingStock: true, purchasePrice: true, salePrice: true, moves: { select: { type: true, qty: true, moveDate: true } } },
  });
  let openingPaise = 0;
  let closingPaise = 0;
  for (const item of items) {
    const rate = Number(item.purchasePrice) || Number(item.salePrice) || 0;
    let atStart = Number(item.openingStock);
    let atEnd = Number(item.openingStock);
    for (const move of item.moves) {
      // Movements are stored signed: a sale or stock-out is already negative.
      const change = Number(move.qty);
      if (period.from && move.moveDate < period.from) atStart += change;
      if (!period.to || move.moveDate <= period.to) atEnd += change;
    }
    openingPaise += toPaise(Math.max(0, atStart) * rate);
    closingPaise += toPaise(Math.max(0, atEnd) * rate);
  }
  return { openingPaise, closingPaise };
}

export async function ledgerTrialBalance(clientId: string, asOn?: string): Promise<TrialBalance> {
  return trialBalance(await accountBalances(clientId, { to: asOn }));
}

export async function ledgerProfitAndLoss(clientId: string, period: Period): Promise<ProfitAndLoss> {
  const [balances, stock] = await Promise.all([accountBalances(clientId, period), stockValues(clientId, period)]);
  return profitAndLoss(balances, stock);
}

export async function ledgerBalanceSheet(clientId: string, asOn?: string): Promise<BalanceSheet> {
  const [balances, stock] = await Promise.all([accountBalances(clientId, { to: asOn }), stockValues(clientId, { to: asOn })]);
  return balanceSheet(balances, stock);
}

export async function ledgerCashAndBank(clientId: string, asOn?: string): Promise<{ cashPaise: number; bankPaise: number }> {
  const balances = await accountBalances(clientId, { to: asOn });
  let cashPaise = 0;
  let bankPaise = 0;
  for (const row of balances) {
    if (row.group === CASH_GROUP) cashPaise += closing(row);
    else if (row.group === BANK_GROUP) bankPaise += closing(row);
  }
  return { cashPaise, bankPaise };
}

export type PartyBalance = { accountId: string; party: string; paise: number };

/** Party balances: positive is owed to the business, negative is owed by it. */
export async function ledgerPartyBalances(clientId: string, asOn?: string): Promise<PartyBalance[]> {
  const balances = await accountBalances(clientId, { to: asOn });
  return balances
    .filter((row) => PARTY_GROUPS.includes(row.group))
    .map((row) => ({ accountId: row.accountId, party: row.account, paise: closing(row) }))
    .filter((row) => row.paise !== 0)
    .sort((a, b) => Math.abs(b.paise) - Math.abs(a.paise));
}

/** Finds an account by exact name first, then by a name that contains the text. */
export async function findAccount(clientId: string, text: string, onlyParties = false) {
  await ensureLedgerCurrent(clientId);
  const groupFilter = onlyParties ? { group: { name: { in: PARTY_GROUPS } } } : {};
  const exact = await prisma.account.findFirst({ where: { clientId, nameKey: nameKey(text), ...groupFilter } });
  if (exact) return exact;
  return prisma.account.findFirst({ where: { clientId, nameKey: { contains: nameKey(text) }, ...groupFilter }, orderBy: { name: "asc" } });
}

/** One account's entries with a running balance. */
export async function ledgerStatement(clientId: string, accountId: string, period: Period = {}) {
  await ensureLedgerCurrent(clientId);
  const account = await prisma.account.findFirst({ where: { id: accountId, clientId } });
  if (!account) return null;
  let openingPaise = Number(account.openingPaise);
  if (period.from) {
    const before = await prisma.entryLine.groupBy({ by: ["side"], where: { clientId, accountId, entryDate: { lt: period.from } }, _sum: { amountPaise: true } });
    for (const row of before) openingPaise += (row.side === "DR" ? 1 : -1) * Number(row._sum.amountPaise ?? 0);
  }
  const lines = await prisma.entryLine.findMany({
    where: { clientId, accountId, entryDate: { ...(period.from ? { gte: period.from } : {}), ...(period.to ? { lte: period.to } : {}) } },
    orderBy: [{ entryDate: "asc" }, { createdAt: "asc" }, { lineNo: "asc" }],
    include: {
      voucher: { select: { voucherNumber: true, kind: true, narration: true, partyLedger: true } },
      moneyEntry: { select: { type: true, category: true, notes: true, party: true } },
    },
  });
  const statement = runningStatement(
    openingPaise,
    lines.map((line) => ({
      date: line.entryDate,
      voucher: line.voucher ? line.voucher.kind + " " + line.voucher.voucherNumber : line.moneyEntry ? line.moneyEntry.type + " " + line.moneyEntry.category : "",
      narration: line.voucher?.narration || line.moneyEntry?.notes || "",
      side: line.side,
      paise: Number(line.amountPaise),
    })),
  );
  return { account: account.name, ...statement };
}

export type LedgerHealth = { debitPaise: number; creditPaise: number; balanced: boolean; unposted: { id: string; number: string; reason: string }[] };

/** Checks the books tie, and lists vouchers that could not be posted. */
export async function ledgerHealth(clientId: string): Promise<LedgerHealth> {
  await ensureLedgerCurrent(clientId);
  const [sums, unposted] = await Promise.all([
    prisma.entryLine.groupBy({ by: ["side"], where: { clientId }, _sum: { amountPaise: true } }),
    prisma.voucherDraft.findMany({
      where: { clientId, ledgerIssue: { not: "" }, status: { not: "CANCELLED" } },
      select: { id: true, voucherNumber: true, ledgerIssue: true },
    }),
  ]);
  const debitPaise = Number(sums.find((row) => row.side === "DR")?._sum.amountPaise ?? 0);
  const creditPaise = Number(sums.find((row) => row.side === "CR")?._sum.amountPaise ?? 0);
  return {
    debitPaise,
    creditPaise,
    balanced: debitPaise === creditPaise,
    unposted: unposted.map((row) => ({ id: row.id, number: row.voucherNumber, reason: row.ledgerIssue })),
  };
}
