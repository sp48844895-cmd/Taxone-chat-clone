import "server-only";

import { deriveBalanceStatus, derivePartyKind, ledgerPartyId, type BalanceStatus, type PartyKind } from "@/lib/desk/party-kind";
import { partyKey } from "@/lib/desk/party-ledger";
import { formatPhone } from "@/lib/phone";
import type { ClientProfileView, UnifiedPartyRow } from "@/lib/types";
import type { Viewer } from "@/server/access";
import { getThread, listClients } from "@/server/chat";
import { ChatError } from "@/server/errors";
import { partyLedger, partySummaries } from "@/server/party-ledger";

function maxIso(a: string | null | undefined, b: string | null | undefined): string | null {
  if (!a) return b ?? null;
  if (!b) return a;
  const ad = a.length === 10 ? `${a}T00:00:00.000Z` : a;
  const bd = b.length === 10 ? `${b}T00:00:00.000Z` : b;
  return ad > bd ? a : b;
}

/** Workspace-wide parties + WhatsApp desk contacts in one list. */
export async function listUnifiedParties(workspaceId: string, viewer: Viewer): Promise<{ rows: UnifiedPartyRow[] }> {
  const [clients, summary] = await Promise.all([listClients(workspaceId, viewer), partySummaries(workspaceId, viewer)]);
  const clientById = new Map(clients.map((client) => [client.id, client]));
  const rows: UnifiedPartyRow[] = [];
  const clientMergedAsParty = new Set<string>();

  for (const party of summary.parties) {
    const desk = clientById.get(party.clientId);
    const sameNameAsDesk = desk ? partyKey(desk.name) === partyKey(party.name) : false;
    if (sameNameAsDesk) clientMergedAsParty.add(party.clientId);

    const phone = party.phone || (sameNameAsDesk ? desk!.phone : "");
    const gstin = party.gstin || (sameNameAsDesk && desk!.gstin ? desk!.gstin : "");
    const partyKind = derivePartyKind(party.sales, party.purchases, party.entries);
    const lastActivityAt = maxIso(party.lastDate, sameNameAsDesk ? desk!.lastMessageAt : null);

    rows.push({
      rowKey: `${party.clientId}:${partyKey(party.name)}`,
      clientId: party.clientId,
      partyId: party.id,
      ledgerId: ledgerPartyId(party.clientId, party.id, party.name),
      name: party.name,
      phone,
      phoneDisplay: phone ? formatPhone(phone) : "",
      gstin,
      email: party.email ?? "",
      state: "",
      partyKind,
      sales: party.sales,
      purchases: party.purchases,
      net: party.net,
      balanceStatus: deriveBalanceStatus(party.net),
      lastActivityAt,
      isWhatsAppContact: sameNameAsDesk,
      bookName: party.clientName,
      unreadCount: sameNameAsDesk ? desk!.unreadCount : 0,
      voucherEntries: party.entries,
    });
  }

  for (const desk of clients) {
    if (clientMergedAsParty.has(desk.id)) continue;
    rows.push({
      rowKey: `contact:${desk.id}`,
      clientId: desk.id,
      partyId: "",
      ledgerId: `contact:${desk.id}`,
      name: desk.name,
      phone: desk.phone,
      phoneDisplay: desk.phoneDisplay,
      gstin: desk.gstin ?? "",
      email: "",
      state: "",
      partyKind: "CONTACT",
      sales: 0,
      purchases: 0,
      net: 0,
      balanceStatus: "settled",
      lastActivityAt: desk.lastMessageAt,
      isWhatsAppContact: true,
      bookName: desk.name,
      unreadCount: desk.unreadCount,
      voucherEntries: 0,
    });
  }

  rows.sort((a, b) => {
    const at = a.lastActivityAt ?? "";
    const bt = b.lastActivityAt ?? "";
    if (at !== bt) return bt.localeCompare(at);
    return a.name.localeCompare(b.name, "en");
  });

  return { rows };
}

export async function loadClientProfile(
  workspaceId: string,
  viewer: Viewer,
  clientId: string,
  ledgerId: string,
): Promise<ClientProfileView> {
  const clients = await listClients(workspaceId, viewer);
  const desk = clients.find((client) => client.id === clientId);
  if (!desk) throw new ChatError("Client not found.", 404);

  const messages = await getThread(workspaceId, clientId, viewer);

  if (ledgerId.startsWith("contact:")) {
    const { rows } = await listUnifiedParties(workspaceId, viewer);
    const related = rows.filter((row) => row.clientId === clientId && row.ledgerId !== ledgerId);
    return {
      kind: "contact",
      desk,
      party: null,
      ledger: null,
      messages,
      relatedParties: related,
    };
  }

  const ledger = await partyLedger(workspaceId, viewer, ledgerId);
  const partyKind = derivePartyKind(ledger.party.sales, ledger.party.purchases, ledger.party.entries);
  const balanceStatus = deriveBalanceStatus(ledger.closing);

  const salesRows = ledger.rows.filter((row) => row.kind === "SALES");
  const purchaseRows = ledger.rows.filter((row) => row.kind === "PURCHASE");
  const paymentRows = ledger.rows.filter((row) => row.kind === "PAYMENT" || row.kind === "RECEIPT");

  return {
    kind: "party",
    desk,
    party: {
      ...ledger.party,
      partyKind: partyKind as PartyKind,
      balanceStatus: balanceStatus as BalanceStatus,
      ledgerId,
      clientId,
      state: "",
    },
    ledger: { rows: ledger.rows, closing: ledger.closing },
    messages: desk.id === clientId ? messages : [],
    relatedParties: [],
    salesRows,
    purchaseRows,
    paymentRows,
  };
}