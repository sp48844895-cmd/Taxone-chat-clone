import { BANK_GROUP, CASH_GROUP, PARTY_GROUPS, type Nature } from "@/lib/ledger/chart";

/**
 * Report maths over ledger balances. Everything is whole paise, and a debit
 * balance is positive. Nothing here invents a figure to make two sides
 * agree: when books do not tie, the difference is returned so it can be shown.
 */

export type AccountBalance = {
  accountId: string;
  account: string;
  group: string;
  nature: Nature;
  /** Opening balance, debit positive. */
  openingPaise: number;
  debitPaise: number;
  creditPaise: number;
};

export function closing(row: AccountBalance): number {
  return row.openingPaise + row.debitPaise - row.creditPaise;
}

export type TrialBalanceRow = { account: string; group: string; debitPaise: number; creditPaise: number };

export type TrialBalance = {
  rows: TrialBalanceRow[];
  totalDebitPaise: number;
  totalCreditPaise: number;
  /** Zero when the books tie. Non-zero only from unbalanced opening balances. */
  differencePaise: number;
};

export function trialBalance(balances: AccountBalance[]): TrialBalance {
  const rows: TrialBalanceRow[] = [];
  let totalDebitPaise = 0;
  let totalCreditPaise = 0;
  for (const row of balances) {
    const net = closing(row);
    if (net === 0) continue;
    const debitPaise = net > 0 ? net : 0;
    const creditPaise = net < 0 ? -net : 0;
    totalDebitPaise += debitPaise;
    totalCreditPaise += creditPaise;
    rows.push({ account: row.account, group: row.group, debitPaise, creditPaise });
  }
  rows.sort((a, b) => a.group.localeCompare(b.group) || a.account.localeCompare(b.account));
  return { rows, totalDebitPaise, totalCreditPaise, differencePaise: totalDebitPaise - totalCreditPaise };
}

export type Section = { group: string; paise: number; accounts: { account: string; paise: number }[] };

function sections(balances: AccountBalance[], nature: Nature, sign: 1 | -1): Section[] {
  const byGroup = new Map<string, Section>();
  for (const row of balances) {
    if (row.nature !== nature) continue;
    const paise = sign * closing(row);
    if (paise === 0) continue;
    const section = byGroup.get(row.group) ?? { group: row.group, paise: 0, accounts: [] };
    section.paise += paise;
    section.accounts.push({ account: row.account, paise });
    byGroup.set(row.group, section);
  }
  return [...byGroup.values()].sort((a, b) => a.group.localeCompare(b.group));
}

function sum(list: Section[]): number {
  return list.reduce((total, section) => total + section.paise, 0);
}

export type StockValues = { openingPaise: number; closingPaise: number };

export type ProfitAndLoss = {
  income: Section[];
  expenses: Section[];
  salesPaise: number;
  purchasesPaise: number;
  openingStockPaise: number;
  closingStockPaise: number;
  /** Sales + direct incomes − (opening stock + purchases + direct expenses − closing stock). */
  grossProfitPaise: number;
  totalIncomePaise: number;
  totalExpensePaise: number;
  netProfitPaise: number;
};

/**
 * Profit and loss from the income and expense balances of a period.
 * `balances` must hold only the period's movements (opening balances of
 * income and expense accounts are not carried between years).
 */
export function profitAndLoss(balances: AccountBalance[], stock: StockValues): ProfitAndLoss {
  const movement = balances.map((row) => ({ ...row, openingPaise: 0 }));
  const income = sections(movement, "INCOME", -1);
  const expenses = sections(movement, "EXPENSE", 1);
  const of = (list: Section[], group: string) => list.find((section) => section.group === group)?.paise ?? 0;
  const salesPaise = of(income, "Sales Accounts");
  const purchasesPaise = of(expenses, "Purchase Accounts");
  const totalIncomePaise = sum(income);
  const totalExpensePaise = sum(expenses);
  const grossProfitPaise =
    salesPaise + of(income, "Direct Incomes") - (stock.openingPaise + purchasesPaise + of(expenses, "Direct Expenses") - stock.closingPaise);
  const netProfitPaise = totalIncomePaise - totalExpensePaise - stock.openingPaise + stock.closingPaise;
  return {
    income,
    expenses,
    salesPaise,
    purchasesPaise,
    openingStockPaise: stock.openingPaise,
    closingStockPaise: stock.closingPaise,
    grossProfitPaise,
    totalIncomePaise,
    totalExpensePaise,
    netProfitPaise,
  };
}

export type BalanceSheet = {
  cashPaise: number;
  bankPaise: number;
  receivablesPaise: number;
  payablesPaise: number;
  closingStockPaise: number;
  /** Stock on hand before the first entry, treated as capital brought in. */
  openingStockCapitalPaise: number;
  netProfitPaise: number;
  assets: Section[];
  liabilities: Section[];
  totalAssetsPaise: number;
  totalLiabilitiesPaise: number;
  /** Zero when the books tie. Shown, never hidden, when they do not. */
  differencePaise: number;
};

/**
 * Balance sheet as on a date. `balances` holds every account's movement from
 * the start of the books to that date. `stock.openingPaise` is stock held
 * before the first entry; `stock.closingPaise` is stock on the date.
 *
 * Party accounts are shown by the side of their balance: a party that owes
 * the business is a receivable whichever group its ledger sits in, and one
 * the business owes is a payable. Tax ledgers are netted into one payable or
 * receivable figure.
 */
export function balanceSheet(balances: AccountBalance[], stock: StockValues): BalanceSheet {
  const assets = new Map<string, Section>();
  const liabilities = new Map<string, Section>();
  const put = (map: Map<string, Section>, group: string, account: string, paise: number) => {
    const section = map.get(group) ?? { group, paise: 0, accounts: [] };
    section.paise += paise;
    section.accounts.push({ account, paise });
    map.set(group, section);
  };

  let cashPaise = 0;
  let bankPaise = 0;
  let receivablesPaise = 0;
  let payablesPaise = 0;
  let taxNet = 0;
  let incomeLessExpense = 0;

  for (const row of balances) {
    const net = closing(row);
    if (row.nature === "INCOME" || row.nature === "EXPENSE") {
      incomeLessExpense -= net;
      continue;
    }
    if (net === 0) continue;
    if (PARTY_GROUPS.includes(row.group)) {
      if (net > 0) {
        receivablesPaise += net;
        put(assets, "Sundry Debtors", row.account, net);
      } else {
        payablesPaise += -net;
        put(liabilities, "Sundry Creditors", row.account, -net);
      }
      continue;
    }
    if (row.group === "Duties & Taxes") {
      taxNet += net;
      continue;
    }
    if (row.group === CASH_GROUP) cashPaise += net;
    if (row.group === BANK_GROUP) bankPaise += net;
    if (row.nature === "ASSET") put(assets, row.group, row.account, net);
    else put(liabilities, row.group, row.account, -net);
  }

  if (taxNet > 0) put(assets, "Duties & Taxes", "GST and tax receivable", taxNet);
  if (taxNet < 0) put(liabilities, "Duties & Taxes", "GST and tax payable", -taxNet);
  if (stock.closingPaise !== 0) put(assets, "Stock-in-Hand", "Closing stock", stock.closingPaise);
  if (stock.openingPaise !== 0) put(liabilities, "Capital Account", "Opening stock brought in", stock.openingPaise);

  const netProfitPaise = incomeLessExpense - stock.openingPaise + stock.closingPaise;
  if (netProfitPaise !== 0) put(liabilities, "Profit & Loss A/c", netProfitPaise >= 0 ? "Net profit" : "Net loss", netProfitPaise);

  const assetList = [...assets.values()].sort((a, b) => a.group.localeCompare(b.group));
  const liabilityList = [...liabilities.values()].sort((a, b) => a.group.localeCompare(b.group));
  const totalAssetsPaise = sum(assetList);
  const totalLiabilitiesPaise = sum(liabilityList);
  return {
    cashPaise,
    bankPaise,
    receivablesPaise,
    payablesPaise,
    closingStockPaise: stock.closingPaise,
    openingStockCapitalPaise: stock.openingPaise,
    netProfitPaise,
    assets: assetList,
    liabilities: liabilityList,
    totalAssetsPaise,
    totalLiabilitiesPaise,
    differencePaise: totalAssetsPaise - totalLiabilitiesPaise,
  };
}

export type StatementLine = { date: string; voucher: string; narration: string; debitPaise: number; creditPaise: number; balancePaise: number };

/** A ledger statement with a running balance, oldest first. */
export function runningStatement(
  openingPaise: number,
  lines: { date: string; voucher: string; narration: string; side: "DR" | "CR"; paise: number }[],
): { openingPaise: number; lines: StatementLine[]; closingPaise: number } {
  let balance = openingPaise;
  const out: StatementLine[] = [];
  for (const line of lines) {
    balance += line.side === "DR" ? line.paise : -line.paise;
    out.push({
      date: line.date,
      voucher: line.voucher,
      narration: line.narration,
      debitPaise: line.side === "DR" ? line.paise : 0,
      creditPaise: line.side === "CR" ? line.paise : 0,
      balancePaise: balance,
    });
  }
  return { openingPaise, lines: out, closingPaise: balance };
}
