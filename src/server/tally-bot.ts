import "server-only";

import { prisma } from "@/lib/db";
import {
  balanceLine,
  drCr,
  findLedgers,
  inrText,
  outstandingText,
  readTallyQuestion,
  TALLY_HELP,
  type BookLedger,
} from "@/lib/tally/books";
import { botReply } from "@/server/bot-reply";

type Target = { id: string; workspaceId: string; phone: string };

function syncedText(at: Date | null | undefined): string {
  if (!at) return "Tally se abhi sync nahi hua.";
  const when = at.toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: true });
  return "_Tally sync: " + when + "_";
}

/** Answers "tally ..." questions from the books the connector pulled. Returns false when the message is not about Tally. */
export async function handleTallyText(client: Target, body: string): Promise<boolean> {
  const question = readTallyQuestion(body);
  if (!question) {
    return false;
  }
  const link = await prisma.tallyLink.findUnique({ where: { clientId: client.id } });
  if (!link) {
    await botReply(client, "Aapka Tally abhi Taxone se juda nahi hai. Office se Tally company link karwa lijiye, phir yahan balance dekh payenge.");
    return true;
  }
  const where = { workspaceId: client.workspaceId, companyName: link.companyName };
  const sync = await prisma.tallySync.findUnique({ where: { workspaceId_companyName: where } });
  const footer = syncedText(sync?.lastPullAt);
  if (question.kind === "help") {
    await botReply(client, TALLY_HELP + "\n\n" + footer);
    return true;
  }
  if (question.kind === "stock") {
    const items = await prisma.tallyStockItem.findMany({ where, orderBy: { name: "asc" } });
    const picked = question.name ? findLedgers(question.name, items, 8) : items.slice(0, 15);
    if (picked.length === 0) {
      await botReply(client, (question.name ? "Tally me \"" + question.name + "\" naam ka item nahi mila." : "Tally me koi stock item nahi mila.") + "\n" + footer);
      return true;
    }
    const lines = picked.map((item) => "• " + item.name + ": " + Number(item.closingQty) + " " + item.unit + (Number(item.closingValue) ? " (" + inrText(Number(item.closingValue)) + ")" : ""));
    await botReply(client, "*Tally stock*\n" + lines.join("\n") + "\n\n" + footer);
    return true;
  }
  const rows = await prisma.tallyLedger.findMany({ where: { ...where, guid: { not: null } }, orderBy: { name: "asc" } });
  const ledgers: BookLedger[] = rows.map((row) => ({ name: row.name, parent: row.parent, category: row.primaryGroup, closing: Number(row.closingBalance) }));
  if (ledgers.length === 0) {
    await botReply(client, "Tally ka data abhi Taxone me nahi aaya. Connector chalu hone ke baad thodi der me dobara poochiye.\n" + footer);
    return true;
  }
  if (question.kind === "outstanding") {
    await botReply(client, outstandingText(ledgers, question.side) + "\n\n" + footer);
    return true;
  }
  if (question.kind === "cash" || question.kind === "bank") {
    const groups = question.kind === "cash" ? ["Cash-in-Hand"] : ["Bank Accounts", "Bank OD A/c"];
    const picked = ledgers.filter((ledger) => groups.includes(ledger.category));
    if (picked.length === 0) {
      await botReply(client, "Tally me " + (question.kind === "cash" ? "cash" : "bank") + " ka koi ledger nahi mila.\n" + footer);
      return true;
    }
    const total = picked.reduce((sum, ledger) => sum + ledger.closing, 0);
    const lines = picked.map((ledger) => "• " + ledger.name + ": " + drCr(ledger.closing));
    await botReply(client, "*" + (question.kind === "cash" ? "Cash" : "Bank") + " balance: " + drCr(total) + "*\n" + lines.join("\n") + "\n\n" + footer);
    return true;
  }
  const matches = findLedgers(question.name, ledgers);
  if (matches.length === 0) {
    await botReply(client, "Tally me \"" + question.name + "\" naam ka ledger nahi mila. Naam thoda alag likh kar dekhiye.\n" + footer);
    return true;
  }
  if (matches.length === 1 && matches[0]) {
    await botReply(client, balanceLine(matches[0]) + "\n\n" + footer);
    return true;
  }
  await botReply(client, "Ye ledger mile:\n" + matches.map((ledger) => "• " + ledger.name + ": " + drCr(ledger.closing)).join("\n") + "\n\nPoora naam likh kar poochiye.\n" + footer);
  return true;
}
