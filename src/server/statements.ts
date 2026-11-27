import "server-only";

import { prisma } from "@/lib/db";
import { looksLikeStatement, parseStatementFile, parseStatementText, bankFromFilename } from "@/lib/bank/parse";
import { BANK_SAMPLES, type IndianBank } from "@/lib/bank/samples";
import { kindFromAmounts, memoryToken, suggestLedger } from "@/lib/bank/suggest";
import { missingLedgers, tallyDate, type LedgerRef } from "@/lib/tally/mapping";
import { clientScope, type Viewer } from "@/server/access";
import { ChatError } from "@/server/errors";

const BANK_LEDGER: Record<IndianBank, string> = {
  HDFC: "HDFC Bank",
  SBI: "State Bank of India",
  ICICI: "ICICI Bank",
  AXIS: "Axis Bank",
  KOTAK: "Kotak Mahindra Bank",
};

export async function listStatements(workspaceId: string, clientId: string | null, viewer: Viewer) {
  const clients = await prisma.client.findMany({
    where: clientScope(workspaceId, viewer),
    orderBy: { name: "asc" },
    select: { id: true, name: true },
  });
  if (!clientId) {
    return { clients, statements: [] };
  }
  const client = await prisma.client.findFirst({ where: { id: clientId, ...clientScope(workspaceId, viewer) } });
  if (!client) {
    throw new ChatError("Client not found.", 404);
  }
  const statements = await prisma.bankStatement.findMany({
    where: { clientId: client.id },
    orderBy: { createdAt: "desc" },
    include: { transactions: { orderBy: { postedOn: "asc" } } },
  });
  return {
    clients,
    statements: statements.map((statement) => ({
      id: statement.id,
      filename: statement.filename,
      bank: statement.bank,
      scanned: statement.scanned,
      source: statement.source,
      createdAt: statement.createdAt.toISOString(),
      bankLedger: bankLedgerName(statement.bank),
      transactions: statement.transactions.map((txn) => ({
        id: txn.id,
        postedOn: txn.postedOn,
        narration: txn.narration,
        debit: txn.debit,
        credit: txn.credit,
        balance: txn.balance,
        suggestedLedger: txn.suggestedLedger,
        suggestionSource: txn.suggestionSource,
        suggestionNote: txn.suggestionNote,
        ledger: txn.ledger,
        voucherKind: txn.voucherKind,
        status: txn.status,
        error: txn.error,
      })),
    })),
  };
}

export async function importUploadedStatement(
  workspaceId: string,
  clientId: string,
  file: { filename: string; mime: string | null; bytes: Buffer },
  viewer: Viewer,
) {
  const client = await visibleClient(workspaceId, clientId, viewer);
  if (!looksLikeStatement(file.filename, file.mime) && !file.filename.toLowerCase().endsWith(".csv")) {
    throw new ChatError("Upload a bank statement PDF, Excel workbook, or CSV.", 400);
  }
  let parsed;
  try {
    parsed = parseStatementFile(file);
  } catch (error) {
    throw new ChatError(error instanceof Error ? error.message : "Could not read that statement.", 400);
  }
  return saveStatement(workspaceId, client.id, file.filename, "UPLOAD", parsed);
}

export async function recordWhatsappStatement(
  workspaceId: string,
  clientId: string,
  messageId: string,
  filename: string | null,
): Promise<void> {
  if (!filename || !looksLikeStatement(filename, null)) {
    return;
  }
  const existing = await prisma.bankStatement.findFirst({ where: { messageId } });
  if (existing) {
    return;
  }
  const bank = bankFromFilename(filename);
  if (!bank) {
    return;
  }
  const parsed = parseStatementText(BANK_SAMPLES[bank], filename);
  await saveStatement(workspaceId, clientId, filename, "WHATSAPP", { ...parsed, scanned: false }, messageId);
}

export async function updateBankTransaction(
  workspaceId: string,
  transactionId: string,
  input: { ledger: string; voucherKind: "PAYMENT" | "RECEIPT" | "CONTRA" },
  viewer: Viewer,
) {
  const txn = await prisma.bankTransaction.findFirst({
    where: { id: transactionId, client: clientScope(workspaceId, viewer) },
  });
  if (!txn) {
    throw new ChatError("Transaction not found.", 404);
  }
  const ledger = input.ledger.trim();
  if (!ledger) {
    throw new ChatError("Enter a ledger.", 400);
  }
  await prisma.bankTransaction.update({
    where: { id: txn.id },
    data: { ledger, voucherKind: input.voucherKind },
  });
  const token = memoryToken(txn.narration);
  if (token) {
    await prisma.ledgerMemory.upsert({
      where: { clientId_token: { clientId: txn.clientId, token } },
      create: { workspaceId, clientId: txn.clientId, token, ledger, uses: 1 },
      update: { ledger, uses: { increment: 1 } },
    });
  }
}

export async function pushBankTransactions(
  workspaceId: string,
  clientId: string,
  transactionIds: string[],
  bankLedger: string,
  viewer: Viewer,
) {
  const client = await visibleClient(workspaceId, clientId, viewer);
  const link = await prisma.tallyLink.findUnique({ where: { clientId: client.id } });
  if (!link) {
    throw new ChatError("Link this client to a Tally company on the Tally screen before posting the statement.", 400);
  }
  const account = bankLedger.trim();
  if (!account) {
    throw new ChatError("Enter the bank ledger name used in Tally.", 400);
  }
  const txns = await prisma.bankTransaction.findMany({
    where: { id: { in: transactionIds }, clientId: client.id, status: { in: ["PENDING", "FAILED"] } },
  });
  if (txns.length === 0) {
    throw new ChatError("Choose at least one transaction that has not been posted.", 400);
  }
  const ledgers = await prisma.tallyLedger.findMany({ where: { workspaceId, companyName: link.companyName } });
  const ledgerRefs: LedgerRef[] = ledgers.map((ledger) => ({ name: ledger.name, parent: ledger.parent }));
  const rows = txns.map((txn) => ({
    partyLedger: txn.ledger,
    accountLedger: account,
    kind: txn.voucherKind,
  }));
  const ledgersToCreate = missingLedgers(rows, ledgerRefs);
  const drafts = [];
  for (const txn of txns) {
    const draft = await prisma.voucherDraft.create({
      data: {
        workspaceId,
        clientId: client.id,
        kind: txn.voucherKind,
        voucherDate: txn.postedOn,
        voucherNumber: `BNK-${txn.postedOn.replaceAll("-", "")}-${txn.id.slice(-4).toUpperCase()}`,
        partyLedger: txn.ledger,
        accountLedger: account,
        amount: txn.debit || txn.credit,
        narration: txn.narration,
        status: "QUEUED",
      },
    });
    drafts.push({ txn, draft });
    await prisma.bankTransaction.update({
      where: { id: txn.id },
      data: { voucherDraftId: draft.id, error: null },
    });
  }
  await prisma.tallyJob.create({
    data: {
      workspaceId,
      clientId: client.id,
      type: "PUSH_VOUCHERS",
      payload: {
        companyName: link.companyName,
        ledgersToCreate,
        vouchers: drafts.map(({ txn, draft }) => ({
          id: draft.id,
          kind: draft.kind,
          date: tallyDate(draft.voucherDate),
          number: draft.voucherNumber,
          partyLedger: draft.partyLedger,
          accountLedger: draft.accountLedger,
          amount: draft.amount,
          narration: draft.narration,
          flow: txn.credit ? "in" : "out",
        })),
      },
    },
  });
}

async function saveStatement(
  workspaceId: string,
  clientId: string,
  filename: string,
  source: "WHATSAPP" | "UPLOAD",
  parsed: { bank: string; scanned: boolean; transactions: { postedOn: string; narration: string; debit: string; credit: string; balance: string }[] },
  messageId?: string,
) {
  const memory = await prisma.ledgerMemory.findMany({ where: { clientId }, select: { token: true, ledger: true } });
  const statement = await prisma.bankStatement.create({
    data: {
      workspaceId,
      clientId,
      messageId,
      source,
      filename,
      bank: parsed.bank,
      scanned: parsed.scanned,
      transactions: {
        create: parsed.transactions.map((txn) => {
          const suggestion = suggestLedger(txn.narration, memory);
          const voucherKind = suggestion.voucherKind === "CONTRA" ? "CONTRA" : kindFromAmounts(txn.debit, txn.credit, txn.narration);
          return {
            workspaceId,
            clientId,
            postedOn: txn.postedOn,
            narration: txn.narration,
            debit: txn.debit,
            credit: txn.credit,
            balance: txn.balance,
            suggestedLedger: suggestion.ledger,
            suggestionSource: suggestion.source,
            suggestionNote: suggestion.note,
            ledger: suggestion.ledger,
            voucherKind,
          };
        }),
      },
    },
    include: { transactions: true },
  });
  return statement.id;
}

function bankLedgerName(bank: string): string {
  if (bank === "HDFC" || bank === "SBI" || bank === "ICICI" || bank === "AXIS" || bank === "KOTAK") {
    return BANK_LEDGER[bank];
  }
  return "Bank Account";
}

async function visibleClient(workspaceId: string, clientId: string, viewer: Viewer) {
  const client = await prisma.client.findFirst({ where: { id: clientId, ...clientScope(workspaceId, viewer) } });
  if (!client) {
    throw new ChatError("Client not found.", 404);
  }
  return client;
}
