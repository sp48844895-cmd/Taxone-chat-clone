import "server-only";

import { prisma } from "@/lib/db";
import { checkGstin, isEmail, toE164 } from "@/lib/identity";
import { clientScope, type Viewer } from "@/server/access";
import { ChatError } from "@/server/errors";

export type PartyInput = { name: string; gstin?: string; phone?: string; email?: string; decision?: "update" | "new" | "cancel" };

export async function listParties(workspaceId: string, clientId: string, viewer: Viewer) {
  const client = await prisma.client.findFirst({ where: { id: clientId, ...clientScope(workspaceId, viewer) } });
  if (!client) {
    throw new ChatError("Client not found.", 404);
  }
  const [parties, policy, clients] = await Promise.all([
    prisma.party.findMany({ where: { clientId }, orderBy: { name: "asc" } }),
    prisma.identifierPolicy.findUnique({ where: { clientId } }),
    prisma.client.findMany({ where: clientScope(workspaceId, viewer), orderBy: { name: "asc" }, select: { id: true, name: true } }),
  ]);
  return { clients, parties, policy: policy ?? { gstin: true, phone: true, email: false } };
}

export async function saveParty(workspaceId: string, clientId: string, input: PartyInput, viewer: Viewer) {
  const client = await prisma.client.findFirst({ where: { id: clientId, ...clientScope(workspaceId, viewer) } });
  if (!client) {
    throw new ChatError("Client not found.", 404);
  }
  if (input.decision === "cancel") {
    return { cancelled: true };
  }
  const policy = await prisma.identifierPolicy.findUnique({ where: { clientId } });
  const gstin = (input.gstin ?? "").trim().toUpperCase();
  const phone = input.phone?.trim() ? toE164(input.phone) : "";
  const email = (input.email ?? "").trim().toLowerCase();
  if (gstin && gstin !== "UNREGISTERED") {
    const checked = checkGstin(gstin);
    if (!checked.ok) {
      throw new ChatError(checked.reason, 400);
    }
  }
  if (input.phone?.trim() && !phone) {
    throw new ChatError("Phone must be E.164, like +919820011223.", 400);
  }
  if (email && !isEmail(email)) {
    throw new ChatError("Enter a valid email.", 400);
  }
  const conflict = await findPartyConflict(clientId, {
    gstin: policy?.gstin !== false ? gstin : "",
    phone: policy?.phone !== false ? phone ?? "" : "",
    email: policy?.email ? email : "",
  });
  if (conflict && input.decision !== "update" && input.decision !== "new") {
    throw new ChatError(`Duplicate of ${conflict.name}. Choose update, new, or cancel.`, 409);
  }
  if (conflict && input.decision === "update") {
    return prisma.party.update({
      where: { id: conflict.id },
      data: { name: input.name.trim(), gstin, phone: phone ?? "", email, state: gstin.slice(0, 2) },
    });
  }
  return prisma.party.create({
    data: {
      workspaceId,
      clientId,
      name: input.name.trim(),
      gstin,
      phone: phone ?? "",
      email,
      state: gstin.length >= 2 && gstin !== "UNREGISTERED" ? gstin.slice(0, 2) : "",
      possibleDuplicate: Boolean(conflict && input.decision === "new"),
      duplicateOfId: conflict && input.decision === "new" ? conflict.id : null,
    },
  });
}

export async function findClientConflict(workspaceId: string, input: { phone?: string; gstin?: string; email?: string }) {
  return prisma.client.findFirst({
    where: {
      workspaceId,
      OR: [
        input.phone ? { phone: input.phone } : undefined,
        input.gstin ? { gstin: input.gstin } : undefined,
        input.email ? { email: input.email } : undefined,
      ].filter((item): item is { phone: string } | { gstin: string } | { email: string } => Boolean(item)),
    },
  });
}

async function findPartyConflict(clientId: string, ids: { gstin: string; phone: string; email: string }) {
  const or = [
    ids.gstin ? { gstin: ids.gstin } : undefined,
    ids.phone ? { phone: ids.phone } : undefined,
    ids.email ? { email: ids.email } : undefined,
  ].filter((item): item is { gstin: string } | { phone: string } | { email: string } => Boolean(item));
  if (or.length === 0) {
    return null;
  }
  return prisma.party.findFirst({ where: { clientId, OR: or } });
}
