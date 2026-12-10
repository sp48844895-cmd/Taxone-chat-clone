import "server-only";

import { prisma } from "@/lib/db";
import { ChatError } from "@/server/errors";
import { sendPortalInvite } from "@/server/portal";

export async function listApprovals(workspaceId: string) {
  const [approvals, held, clients] = await Promise.all([
    prisma.phoneApproval.findMany({ where: { workspaceId }, orderBy: { updatedAt: "desc" } }),
    prisma.heldMessage.findMany({ where: { workspaceId }, orderBy: { createdAt: "desc" }, take: 100 }),
    prisma.client.findMany({ where: { workspaceId }, orderBy: { name: "asc" }, select: { id: true, name: true, phone: true } }),
  ]);
  return { approvals, held, clients };
}

export async function setApproval(
  workspaceId: string,
  phone: string,
  status: "APPROVED" | "BLOCKED" | "PENDING",
  expiresAt: string | null,
) {
  const expiry = expiresAt ? new Date(expiresAt) : null;
  if (expiry && Number.isNaN(expiry.getTime())) {
    throw new ChatError("Expiry date is not valid.", 400);
  }
  const client = await prisma.client.findUnique({ where: { workspaceId_phone: { workspaceId, phone } } });
  const row = await prisma.phoneApproval.upsert({
    where: { workspaceId_phone: { workspaceId, phone } },
    create: { workspaceId, phone, status, expiresAt: expiry, clientId: client?.id },
    update: { status, expiresAt: expiry, clientId: client?.id },
  });
  if (status === "APPROVED" && client?.email) {
    await sendPortalInvite(workspaceId, client.id);
  }
  return row;
}
