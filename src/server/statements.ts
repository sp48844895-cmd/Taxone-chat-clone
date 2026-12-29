import "server-only";

import { prisma } from "@/lib/db";
import { looksLikeStatement, parseStatementFile, type ParsedStatement } from "@/lib/bank/parse";
import { checkRunningBalance, matchStatementLines, type BookBankEntry } from "@/lib/bank/reconcile";
import { readScannedStatement } from "@/lib/bank/statement-ai";
import { aiSettingsFromEnv, type FetchLike } from "@/lib/desk/nlu-ai";
import { BANK_GROUP } from "@/lib/ledger/chart";
import { ensureLedgerCurrent } from "@/server/ledger/post";
import type { IndianBank } from "@/lib/bank/samples";
import { downloadMedia } from "@/lib/whatsapp/media";
import { kindFromAmounts, memoryToken, suggestLedger } from "@/lib/bank/suggest";
import { bankConfidence, postingKey, shouldAutoPost } from "@/lib/books/helpers";
import { clientScope, type Viewer } from "@/server/access";
import { ChatError } from "@/server/errors";

/** A statement line pairs with a book entry dated within this many days. */
const MATCH_DAYS = 3;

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
        confidence: txn.confidence,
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
  const read = await readStatement(file);
  if (!read.ok) {
    throw new ChatError(read.message, 400);
  }
  return (await saveStatement(workspaceId, client.id, file.filename, "UPLOAD", read.statement)).id;
}

export type StatementSummary = { id: string; bank: string; scanned: boolean; lines: number; matched: number; toReview: number; balanceProblems: number };

/**
 * Reads a statement file. Digital PDFs, Excel and CSV are parsed directly.
 * A scan has no text, so it is transcribed by the vision model when the AI
 * is on; otherwise the caller is told to send a digital copy.
 */
async function readStatement(file: { filename: string; mime: string | null; bytes: Buffer }): Promise<{ ok: true; statement: ParsedStatement } | { ok: false; message: string }> {
  try {
    return { ok: true, statement: parseStatementFile(file) };
  } catch (error) {
    const message = error instanceof Error ? error.message : "Could not read that statement.";
    if (!/scan with no readable text/.test(message)) return { ok: false, message };
    const scan = await readScannedStatement(aiSettingsFromEnv(), globalThis.fetch as unknown as FetchLike, { bytes: file.bytes, mime: file.mime || "application/pdf" });
    if (scan.ok) return { ok: true, statement: scan.statement };
    if (scan.reason === "unreadable") return { ok: false, message: "This scan could not be read clearly. Upload the digital PDF from net banking, or an Excel or CSV export." };
    return { ok: false, message };
  }
}

/**
 * Imports a bank statement a customer sent on WhatsApp, from the real file.
 * Nothing is posted: lines are matched against the books and the rest wait
 * for review. Returns a summary to tell the sender, or null when the file
 * was not a statement or could not be read.
 */
export async function recordWhatsappStatement(
  workspaceId: string,
  clientId: string,
  messageId: string,
  filename: string | null,
  mediaId: string | null,
): Promise<StatementSummary | null> {
  if (!filename || !mediaId || !looksLikeStatement(filename, null)) {
    return null;
  }
  const existing = await prisma.bankStatement.findFirst({ where: { messageId } });
  if (existing) {
    return null;
  }
  const media = await downloadMedia(mediaId);
  if (!media) {
    return null;
  }
  const read = await readStatement({ filename, mime: media.mime, bytes: media.bytes });
  if (!read.ok) {
    return null;
  }
  return saveStatement(workspaceId, clientId, filename, "WHATSAPP", read.statement, messageId);
}

/** Lines on bank accounts already in the books and not yet paired with a statement line. */
async function unmatchedBookBankEntries(clientId: string, from: string, to: string): Promise<BookBankEntry[]> {
  await ensureLedgerCurrent(clientId);
  const lines = await prisma.entryLine.findMany({
    where: { clientId, voucherId: { not: null }, entryDate: { gte: from, lte: to }, account: { group: { name: BANK_GROUP } } },
    include: { voucher: { select: { id: true, voucherNumber: true, partyLedger: true, status: true } } },
  });
  const paired = new Set(
    (await prisma.bankTransaction.findMany({ where: { clientId, voucherDraftId: { not: null } }, select: { voucherDraftId: true } })).map((row) => row.voucherDraftId as string),
  );
  return lines
    .filter((line) => line.voucher && line.voucher.status !== "CANCELLED" && !paired.has(line.voucher.id))
    .map((line) => ({
      voucherId: line.voucher!.id,
      date: line.entryDate,
      paise: Number(line.amountPaise),
      moneyIn: line.side === "DR",
      number: line.voucher!.voucherNumber,
      party: line.voucher!.partyLedger,
    }));
}

function shiftDate(date: string, days: number): string {
  const time = Date.parse(date + "T00:00:00Z");
  return Number.isFinite(time) ? new Date(time + days * 86_400_000).toISOString().slice(0, 10) : date;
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
  const account = bankLedger.trim();
  if (!account) {
    throw new ChatError("Enter the bank account name.", 400);
  }
  const txns = await prisma.bankTransaction.findMany({
    where: { id: { in: transactionIds }, clientId: client.id, status: { in: ["PENDING", "FAILED"] } },
  });
  if (txns.length === 0) {
    throw new ChatError("Choose at least one transaction that has not been posted.", 400);
  }
  for (const txn of txns) {
    const existing = txn.dedupeKey
      ? await prisma.voucherDraft.findFirst({ where: { workspaceId, dedupeKey: txn.dedupeKey } })
      : null;
    if (existing && (existing.status === "PUSHED" || existing.status === "QUEUED")) {
      await prisma.bankTransaction.update({
        where: { id: txn.id },
        data: { status: "PUSHED", voucherDraftId: existing.id, error: null },
      });
      continue;
    }
    const draft = existing
      ? await prisma.voucherDraft.update({ where: { id: existing.id }, data: { status: "PUSHED", error: null } })
      : await prisma.voucherDraft.create({
          data: {
            workspaceId,
            clientId: client.id,
            kind: txn.voucherKind,
            voucherDate: txn.postedOn,
            voucherNumber: "BNK-" + txn.postedOn.replaceAll("-", "") + "-" + txn.id.slice(-4).toUpperCase(),
            partyLedger: txn.ledger,
            accountLedger: account,
            amount: txn.debit || txn.credit,
            narration: txn.narration,
            dedupeKey: txn.dedupeKey || null,
            source: "BANK",
            status: "PUSHED",
            lines: { create: [{ description: txn.narration.slice(0, 80), amount: txn.debit || txn.credit }] },
          },
        });
    await prisma.bankTransaction.update({
      where: { id: txn.id },
      data: { status: "PUSHED", voucherDraftId: draft.id, error: null },
    });
  }
}

async function saveStatement(
  workspaceId: string,
  clientId: string,
  filename: string,
  source: "WHATSAPP" | "UPLOAD",
  parsed: { bank: string; scanned: boolean; transactions: { postedOn: string; narration: string; debit: string; credit: string; balance: string }[] },
  messageId?: string,
): Promise<StatementSummary> {
  const memory = await prisma.ledgerMemory.findMany({ where: { clientId }, select: { token: true, ledger: true } });
  const dates = parsed.transactions.map((txn) => txn.postedOn).filter(Boolean).sort();
  const book = dates.length ? await unmatchedBookBankEntries(clientId, shiftDate(dates[0]!, -MATCH_DAYS), shiftDate(dates[dates.length - 1]!, MATCH_DAYS)) : [];
  const matches = new Map(matchStatementLines(parsed.transactions, book, MATCH_DAYS).map((match) => [match.index, match]));
  // The same statement uploaded twice: a line that an earlier upload already
  // tied to a voucher is that same voucher again.
  const keys = parsed.transactions.map((txn) => postingKey([txn.postedOn, txn.narration, txn.debit, txn.credit]));
  const earlier = await prisma.bankTransaction.findMany({
    where: { clientId, dedupeKey: { in: keys }, voucherDraftId: { not: null } },
    select: { dedupeKey: true, voucherDraftId: true, ledger: true },
  });
  const earlierVouchers = new Map(
    (await prisma.voucherDraft.findMany({ where: { id: { in: earlier.map((row) => row.voucherDraftId as string) }, status: { not: "CANCELLED" } }, select: { id: true, voucherNumber: true, partyLedger: true } })).map((voucher) => [voucher.id, voucher]),
  );
  keys.forEach((key, index) => {
    if (matches.has(index)) return;
    const seen = earlier.find((row) => row.dedupeKey === key && earlierVouchers.has(row.voucherDraftId as string));
    const voucher = seen ? earlierVouchers.get(seen.voucherDraftId as string) : null;
    if (voucher) matches.set(index, { index, voucherId: voucher.id, number: voucher.voucherNumber, party: voucher.partyLedger });
  });
  // On a scan a wrong digit is invisible; the statement's own running balance exposes it.
  const balanceProblems = new Map((parsed.scanned ? checkRunningBalance(parsed.transactions) : []).map((problem) => [problem.index, problem]));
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
        create: parsed.transactions.map((txn, index) => {
          const suggestion = suggestLedger(txn.narration, memory);
          const voucherKind = suggestion.voucherKind === "CONTRA" ? "CONTRA" : kindFromAmounts(txn.debit, txn.credit, txn.narration);
          const match = matches.get(index);
          const problem = balanceProblems.get(index);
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
            suggestionNote: match ? "Already in the books as " + match.number + (match.party ? " (" + match.party + ")" : "") : suggestion.note,
            ledger: match?.party || suggestion.ledger,
            voucherKind,
            confidence: bankConfidence(suggestion.source, suggestion.ledger),
            dedupeKey: postingKey([txn.postedOn, txn.narration, txn.debit, txn.credit]),
            ...(match ? { status: "MATCHED" as const, voucherDraftId: match.voucherId } : {}),
            ...(problem ? { error: "Check this line: the running balance should be " + problem.expected + " but the scan reads " + problem.found + "." } : {}),
          };
        }),
      },
    },
    include: { transactions: true },
  });
  const open = statement.transactions.filter((txn) => txn.status === "PENDING");
  const summary: StatementSummary = {
    id: statement.id,
    bank: parsed.bank,
    scanned: parsed.scanned,
    lines: statement.transactions.length,
    matched: statement.transactions.length - open.length,
    toReview: open.length,
    balanceProblems: balanceProblems.size,
  };
  // Posting without a person looking is only for a statement uploaded on the
  // desk, read from a digital file. One sent on WhatsApp, or read from a
  // scan, always waits for review.
  if (source !== "UPLOAD" || parsed.scanned) return summary;
  const client = await prisma.client.findUnique({ where: { id: clientId } });
  if (client) {
    const ready = open.filter((txn) => shouldAutoPost(client.tallyMode, txn.confidence, client.tallyConfidence));
    if (ready.length > 0) {
      try {
        await pushBankTransactions(workspaceId, clientId, ready.map((txn) => txn.id), bankLedgerName(statement.bank), {
          userId: "auto",
          role: "ADMIN",
        });
      } catch (error) {
        await prisma.bankTransaction.updateMany({
          where: { id: { in: ready.map((txn) => txn.id) }, status: "PENDING" },
          data: { error: error instanceof Error ? error.message : "Automatic posting did not start." },
        });
      }
    }
  }
  return summary;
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
