import "server-only";

import { prisma } from "@/lib/db";
import { buildLedger, partyKey, summarizeParties, type PartySummary } from "@/lib/desk/party-ledger";
import { clientScope, type Viewer } from "@/server/access";
import { ChatError } from "@/server/errors";

const voucherSelect = { id: true, kind: true, voucherDate: true, voucherNumber: true, partyLedger: true, amount: true, taxable: true, cgst: true, sgst: true, igst: true, status: true, createdAt: true } as const;

async function booksClients(workspaceId: string, viewer: Viewer, clientId?: string) {
  const clients = await prisma.client.findMany({
    where: { ...clientScope(workspaceId, viewer), ...(clientId ? { id: clientId } : {}) },
    orderBy: { name: "asc" },
    select: { id: true, name: true },
  });
  return clients;
}

/** One row per party across the chosen books (or every book the viewer can see). */
export async function partySummaries(workspaceId: string, viewer: Viewer, clientId?: string) {
  const clients = await booksClients(workspaceId, viewer, clientId);
  const ids = clients.map((client) => client.id);
  const [parties, vouchers] = await Promise.all([
    prisma.party.findMany({ where: { clientId: { in: ids } }, orderBy: { name: "asc" }, select: { id: true, clientId: true, name: true, gstin: true, phone: true, email: true } }),
    prisma.voucherDraft.findMany({ where: { clientId: { in: ids } }, select: { ...voucherSelect, clientId: true } }),
  ]);
  const rows: (PartySummary & { clientId: string; clientName: string })[] = [];
  for (const client of clients) {
    const own = summarizeParties(parties.filter((party) => party.clientId === client.id), vouchers.filter((voucher) => voucher.clientId === client.id));
    for (const row of own) rows.push({ ...row, clientId: client.id, clientName: client.name });
  }
  return { clients, parties: rows };
}

/** Ledger of one party. Party id "name:<clientId>:<name>" opens a party that only exists on vouchers. */
export async function partyLedger(workspaceId: string, viewer: Viewer, partyId: string) {
  let clientId = "";
  let party: { id: string; name: string; gstin: string; phone: string; email: string } | null = null;
  if (partyId.startsWith("name:")) {
    const [, cid, ...rest] = partyId.split(":");
    clientId = cid ?? "";
    const name = decodeURIComponent(rest.join(":"));
    party = { id: "", name, gstin: "", phone: "", email: "" };
  } else {
    const found = await prisma.party.findFirst({ where: { id: partyId, workspaceId }, select: { id: true, clientId: true, name: true, gstin: true, phone: true, email: true } });
    if (!found) throw new ChatError("Party not found.", 404);
    clientId = found.clientId;
    party = found;
  }
  const client = await prisma.client.findFirst({ where: { id: clientId, ...clientScope(workspaceId, viewer) }, select: { id: true, name: true, gstin: true } });
  if (!client || !party) throw new ChatError("Party not found.", 404);
  const vouchers = (await prisma.voucherDraft.findMany({ where: { clientId }, select: voucherSelect })).filter((voucher) => partyKey(voucher.partyLedger) === partyKey(party!.name));
  const summary = summarizeParties([party], vouchers)[0]!;
  const ledger = buildLedger(vouchers);
  return { party: { ...summary, id: party.id }, client, rows: ledger.rows, closing: ledger.closing };
}
