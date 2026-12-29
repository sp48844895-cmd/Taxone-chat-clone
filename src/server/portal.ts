import "server-only";

import { randomBytes } from "crypto";

import { prisma } from "@/lib/db";
import { canAcceptPortalInvite } from "@/lib/security/portal-policy";
import { hashPassword, hashToken } from "@/server/auth";
import { ChatError } from "@/server/errors";
import { sendMail } from "@/server/mail";

const HOURS = 48;

function hash(token: string): string {
  // hashToken refuses to run without a real SESSION_SECRET, so a missing
  // secret can never fall back to a guessable value.
  // Same digest as before (sha256 of "<secret>:portal:<token>"), so links
  // already sent keep working.
  return hashToken(`portal:${token}`);
}

export async function sendPortalInvite(workspaceId: string, clientId: string) {
  const client = await prisma.client.findFirst({ where: { id: clientId, workspaceId } });
  if (!client?.email) {
    return;
  }
  const token = randomBytes(24).toString("base64url");
  await prisma.portalToken.create({
    data: { clientId, email: client.email, tokenHash: hash(token), expiresAt: new Date(Date.now() + HOURS * 60 * 60 * 1000) },
  });
  const origin = process.env.APP_URL?.replace(/\/$/, "") || "http://127.0.0.1:4317";
  await sendMail(workspaceId, client.email, "Set your Practiq password", `Set your password within 48 hours:\n${origin}/set-password?token=${token}`);
}

/** Finds the client record a "forgot password" request for this email should go to, if any. */
export async function clientForPasswordReset(email: string): Promise<{ workspaceId: string; id: string } | null> {
  const user = await prisma.user.findUnique({
    where: { email },
    include: { memberships: { select: { role: true, workspaceId: true, clientId: true } } },
  });
  if (user) {
    const portal = user.memberships.find((membership) => membership.role === "CLIENT" && membership.clientId);
    if (!portal?.clientId || user.memberships.length !== 1) {
      return null;
    }
    return { workspaceId: portal.workspaceId, id: portal.clientId };
  }
  const client = await prisma.client.findFirst({ where: { email }, orderBy: { createdAt: "asc" }, select: { id: true, workspaceId: true } });
  return client;
}

export async function acceptPortalToken(token: string, password: string) {
  const row = await prisma.portalToken.findUnique({ where: { tokenHash: hash(token) }, include: { client: true } });
  if (!row || row.usedAt || row.expiresAt.getTime() < Date.now()) {
    throw new ChatError("That link has expired. Ask your accountant to send a new one.", 400);
  }
  if (password.length < 8) {
    throw new ChatError("Use at least 8 characters.", 400);
  }
  const existing = await prisma.user.findUnique({
    where: { email: row.email },
    include: { memberships: { select: { role: true, workspaceId: true, clientId: true } } },
  });
  // An invite may only set the password of a brand-new user, or of the portal
  // login that already belongs to this same client. It must never reset the
  // password of a firm user, or of a portal login at another firm, just
  // because someone typed their email into a client record.
  if (existing && !canAcceptPortalInvite(existing.memberships, { workspaceId: row.client.workspaceId, clientId: row.client.id })) {
    throw new ChatError("This email already has a Practiq account. Sign in with that account's password, or ask your accountant to use a different email.", 409);
  }
  const passwordHash = await hashPassword(password);
  const user = existing
    ? await prisma.user.update({ where: { id: existing.id }, data: { passwordHash } })
    : await prisma.user.create({ data: { email: row.email, name: row.client.name, passwordHash } });
  await prisma.membership.upsert({
    where: { userId_workspaceId: { userId: user.id, workspaceId: row.client.workspaceId } },
    create: { userId: user.id, workspaceId: row.client.workspaceId, role: "CLIENT", clientId: row.client.id },
    update: { role: "CLIENT", clientId: row.client.id },
  });
  await prisma.portalToken.update({ where: { id: row.id }, data: { usedAt: new Date() } });
}

export async function portalHome(workspaceId: string, clientId: string) {
  const [vouchers, parties, files] = await Promise.all([
    prisma.voucherDraft.findMany({ where: { clientId, workspaceId }, include: { lines: true }, orderBy: { voucherDate: "desc" }, take: 100 }),
    prisma.party.findMany({ where: { clientId }, orderBy: { name: "asc" } }),
    prisma.message.findMany({ where: { clientId, direction: "OUTBOUND", mediaFilename: { not: null } }, orderBy: { createdAt: "desc" }, take: 30 }),
  ]);
  const gst = vouchers.reduce((sum, voucher) => sum + Number(voucher.cgst || 0) + Number(voucher.sgst || 0) + Number(voucher.igst || 0), 0);
  return {
    vouchers,
    parties,
    files: files.map((file) => ({ id: file.id, filename: file.mediaFilename, createdAt: file.createdAt.toISOString() })),
    gst: gst.toFixed(2),
  };
}

export async function assertPortalOpen(workspaceId: string, clientId: string) {
  const client = await prisma.client.findFirst({ where: { id: clientId, workspaceId } });
  if (!client) {
    throw new ChatError("Client not found.", 404);
  }
  const approval = await prisma.phoneApproval.findUnique({ where: { workspaceId_phone: { workspaceId, phone: client.phone } } });
  if (!approval || approval.status !== "APPROVED" || (approval.expiresAt && approval.expiresAt.getTime() < Date.now())) {
    throw new ChatError("This portal login is blocked or the approval has expired.", 403);
  }
}
