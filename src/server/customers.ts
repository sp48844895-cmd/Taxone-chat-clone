import "server-only";

import { randomInt } from "crypto";

import { prisma } from "@/lib/db";
import { formatPhone, normalizePhone } from "@/lib/phone";
import { hashPassword } from "@/server/auth";
import { botReply, collectReplies, localizeForChat, rememberLanguage, sendBotText } from "@/server/bot-reply";
import { slugifyFirm } from "@/server/chat";
import { handleCustomerText } from "@/server/customer-flow";
import { ChatError, isUniqueViolation } from "@/server/errors";

/** Login emails made for customers who were added without one. They can sign in with their number. */
const PHONE_LOGIN_DOMAIN = "customers.practiq.local";

export const DISABLED_TEXT =
  "Aapka Practiq account abhi band hai, isliye yeh entry save nahi hui. Dobara chalu karwane ke liye admin se baat karein.";

export function generatePassword(): string {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789";
  let out = "";
  for (let index = 0; index < 12; index += 1) {
    out += alphabet[randomInt(alphabet.length)];
    if (index === 3 || index === 7) {
      out += "-";
    }
  }
  return out;
}

function cleanPhone(input: string): string {
  const phone = normalizePhone(input);
  if (!phone) {
    throw new ChatError("Enter the WhatsApp number with country code, or a 10-digit Indian number.", 400);
  }
  return phone;
}

function phoneLoginEmail(phone: string): string {
  return "wa" + phone + "@" + PHONE_LOGIN_DOMAIN;
}

export function isPhoneLoginEmail(email: string): boolean {
  return email.endsWith("@" + PHONE_LOGIN_DOMAIN);
}

/** Global list for the Super Admin: numbers waiting, and numbers that were rejected. */
export async function listApprovalQueue() {
  const customers = await prisma.workspace.findMany({
    where: { customerPhone: { not: null } },
    select: { customerPhone: true },
  });
  const customerPhones = new Set(customers.map((row) => row.customerPhone ?? ""));
  const [approvals, held] = await Promise.all([
    prisma.phoneApproval.findMany({
      where: { workspace: { customerPhone: null } },
      orderBy: { updatedAt: "desc" },
    }),
    prisma.heldMessage.findMany({
      where: { replayedAt: null, workspace: { customerPhone: null } },
      orderBy: { createdAt: "asc" },
      take: 500,
    }),
  ]);
  type Row = {
    phone: string;
    phoneDisplay: string;
    profileName: string;
    status: "PENDING" | "BLOCKED";
    firstAt: string;
    lastAt: string;
    messages: { id: string; body: string; createdAt: string }[];
  };
  const rows = new Map<string, Row>();
  for (const approval of approvals) {
    if (customerPhones.has(approval.phone) || approval.status === "APPROVED") {
      continue;
    }
    const current = rows.get(approval.phone);
    const status = approval.status === "BLOCKED" || current?.status === "BLOCKED" ? "BLOCKED" : "PENDING";
    rows.set(approval.phone, {
      phone: approval.phone,
      phoneDisplay: formatPhone(approval.phone),
      profileName: current?.profileName || approval.profileName,
      status,
      firstAt: approval.createdAt.toISOString(),
      lastAt: approval.updatedAt.toISOString(),
      messages: current?.messages ?? [],
    });
  }
  for (const message of held) {
    if (customerPhones.has(message.phone)) {
      continue;
    }
    const row = rows.get(message.phone) ?? {
      phone: message.phone,
      phoneDisplay: formatPhone(message.phone),
      profileName: "",
      status: "PENDING" as const,
      firstAt: message.createdAt.toISOString(),
      lastAt: message.createdAt.toISOString(),
      messages: [],
    };
    row.profileName = row.profileName || message.profileName;
    row.messages.push({ id: message.id, body: message.body, createdAt: message.createdAt.toISOString() });
    if (message.createdAt.toISOString() > row.lastAt) {
      row.lastAt = message.createdAt.toISOString();
    }
    rows.set(message.phone, row);
  }
  const all = [...rows.values()].sort((a, b) => b.lastAt.localeCompare(a.lastAt));
  return {
    pending: all.filter((row) => row.status === "PENDING"),
    blocked: all.filter((row) => row.status === "BLOCKED"),
  };
}

export async function blockNumber(input: string): Promise<void> {
  const phone = cleanPhone(input);
  const customer = await prisma.workspace.findUnique({ where: { customerPhone: phone } });
  if (customer) {
    throw new ChatError("This number already has a customer account. Disable it from Customers instead.", 409);
  }
  const updated = await prisma.phoneApproval.updateMany({
    where: { phone, workspace: { customerPhone: null } },
    data: { status: "BLOCKED" },
  });
  if (updated.count === 0) {
    const home = await homeWorkspaceId();
    await prisma.phoneApproval.create({ data: { workspaceId: home, phone, status: "BLOCKED" } });
  }
  await prisma.heldMessage.deleteMany({ where: { phone, replayedAt: null } });
}

export async function unblockNumber(input: string): Promise<void> {
  const phone = cleanPhone(input);
  await prisma.phoneApproval.updateMany({
    where: { phone, status: "BLOCKED", workspace: { customerPhone: null } },
    data: { status: "PENDING" },
  });
}

/** The platform's own desk, where unknown numbers wait. */
export async function homeWorkspaceId(): Promise<string> {
  const slug = process.env.WHATSAPP_WORKSPACE_SLUG?.trim();
  if (slug) {
    const workspace = await prisma.workspace.findUnique({ where: { slug } });
    if (workspace) {
      return workspace.id;
    }
  }
  const owner = await prisma.membership.findFirst({
    where: { role: "SUPER_ADMIN" },
    orderBy: { createdAt: "asc" },
    select: { workspaceId: true },
  });
  if (owner) {
    return owner.workspaceId;
  }
  const first = await prisma.workspace.findFirst({ where: { customerPhone: null }, orderBy: { createdAt: "asc" } });
  if (!first) {
    throw new ChatError("No workspace exists yet.", 500);
  }
  return first.id;
}

export type CreatedCustomer = {
  workspaceId: string;
  name: string;
  phone: string;
  phoneDisplay: string;
  login: string;
  password: string;
  replayed: number;
  welcome: "SENT" | "FAILED" | "MOCK" | "SKIPPED";
};

/**
 * Creates a customer account for a WhatsApp number: its own workspace, an ADMIN login,
 * the number linked as the account's own book, then replays any held messages into it.
 * Used both by Approve on the Approvals page and by Add customer.
 */
export async function createCustomer(input: { phone: string; name?: string; email?: string }): Promise<CreatedCustomer> {
  const phone = cleanPhone(input.phone);
  const existing = await prisma.workspace.findUnique({ where: { customerPhone: phone } });
  if (existing) {
    throw new ChatError("This number already has a customer account: " + existing.name + ".", 409);
  }
  const approval = await prisma.phoneApproval.findFirst({
    where: { phone, workspace: { customerPhone: null } },
    orderBy: { updatedAt: "desc" },
  });
  const heldName = await prisma.heldMessage.findFirst({
    where: { phone, profileName: { not: "" } },
    orderBy: { createdAt: "desc" },
    select: { profileName: true },
  });
  const name = (input.name?.trim() || approval?.profileName || heldName?.profileName || formatPhone(phone)).slice(0, 120);
  const email = input.email?.trim().toLowerCase() || phoneLoginEmail(phone);
  if (input.email?.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new ChatError("That email does not look right.", 400);
  }
  const password = generatePassword();
  const passwordHash = await hashPassword(password);
  const slug = await slugifyFirm(name);
  let created: { workspaceId: string; clientId: string };
  try {
    created = await prisma.$transaction(async (tx) => {
      const workspace = await tx.workspace.create({ data: { name, slug, customerPhone: phone } });
      const client = await tx.client.create({
        data: { workspaceId: workspace.id, name, phone, notes: "Customer's own book. Entries sent on WhatsApp land here." },
      });
      await tx.phoneApproval.create({
        data: { workspaceId: workspace.id, phone, status: "APPROVED", clientId: client.id, profileName: approval?.profileName ?? "" },
      });
      // Customers always get ADMIN. No code path creates or promotes a SUPER_ADMIN.
      await tx.user.create({
        data: {
          email,
          name,
          passwordHash,
          memberships: { create: { workspaceId: workspace.id, role: "ADMIN" } },
        },
      });
      await tx.phoneApproval.updateMany({
        where: { phone, workspace: { customerPhone: null } },
        data: { status: "APPROVED" },
      });
      return { workspaceId: workspace.id, clientId: client.id };
    });
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new ChatError("That email or number is already used by another login.", 409);
    }
    throw error;
  }
  const { replayed, welcome } = await replayHeldMessages(created.workspaceId, created.clientId, phone, name);
  return {
    workspaceId: created.workspaceId,
    name,
    phone,
    phoneDisplay: formatPhone(phone),
    login: isPhoneLoginEmail(email) ? formatPhone(phone) : email,
    password,
    replayed,
    welcome,
  };
}

/**
 * Moves held messages into the new account in order and runs them through the normal entry flow,
 * collecting the bot's answers so the customer gets one combined WhatsApp message.
 */
async function replayHeldMessages(workspaceId: string, clientId: string, phone: string, name: string) {
  const held = await prisma.heldMessage.findMany({
    where: { phone, replayedAt: null },
    orderBy: { createdAt: "asc" },
  });
  const client = await prisma.client.findUniqueOrThrow({ where: { id: clientId } });
  const important: string[] = [];
  for (const item of held) {
    const at = item.createdAt;
    try {
      await prisma.message.create({
        data: {
          workspaceId,
          clientId,
          direction: "INBOUND",
          type: "TEXT",
          body: item.body,
          waMessageId: item.waMessageId,
          status: "RECEIVED",
          createdAt: at,
        },
      });
    } catch (error) {
      if (!isUniqueViolation(error)) {
        throw error;
      }
    }
    await prisma.heldMessage.update({ where: { id: item.id }, data: { replayedAt: new Date() } });
    if (!item.body.trim()) {
      continue;
    }
    await rememberLanguage({ id: clientId }, item.body).catch(() => undefined);
    const { replies } = await collectReplies(() => handleCustomerText(workspaceId, clientId, item.body));
    important.push(...replies.filter((reply) => reply.important).map((reply) => reply.text));
  }
  if (held.length > 0) {
    await prisma.client.update({
      where: { id: clientId },
      data: { lastMessageAt: held[held.length - 1]?.createdAt, unreadCount: held.length },
    });
  }
  const lastHeld = held[held.length - 1];
  // WhatsApp only allows a free-form message within 24 hours of the customer's last message.
  if (!lastHeld || Date.now() - lastHeld.createdAt.getTime() > 24 * 60 * 60 * 1000) {
    return { replayed: held.length, welcome: "SKIPPED" as const };
  }
  const welcome = [
    "Namaste " + name + "! Aapka Practiq account chalu ho gaya ✅",
    "Ab aap yahin WhatsApp par sale, purchase, payment, receipt aur apne clients ki entry bhej sakte hain. Examples ke liye help likhiye.",
  ];
  const recent = important.slice(-3);
  if (recent.length > 0) {
    welcome.push("", "Aapke pehle bheje messages:", ...recent);
  }
  await sendBotText(client, localizeForChat(clientId, welcome.join("\n")));
  const sent = await prisma.message.findFirst({
    where: { clientId, direction: "OUTBOUND" },
    orderBy: { createdAt: "desc" },
    select: { status: true },
  });
  const status = sent?.status === "SENT" || sent?.status === "MOCK" ? sent.status : "FAILED";
  return { replayed: held.length, welcome: status as "SENT" | "MOCK" | "FAILED" };
}

export async function listCustomers() {
  const workspaces = await prisma.workspace.findMany({
    where: { customerPhone: { not: null } },
    orderBy: { createdAt: "desc" },
    include: {
      members: { where: { role: "ADMIN" }, include: { user: { select: { email: true, name: true } } }, orderBy: { createdAt: "asc" } },
      _count: { select: { vouchers: true, parties: true, clients: true } },
    },
  });
  const inbound = await prisma.message.groupBy({
    by: ["workspaceId"],
    where: { direction: "INBOUND", workspaceId: { in: workspaces.map((row) => row.id) } },
    _count: { _all: true },
    _max: { createdAt: true },
  });
  const byWorkspace = new Map(inbound.map((row) => [row.workspaceId, row]));
  return workspaces.map((workspace) => {
    const admin = workspace.members[0]?.user;
    const stats = byWorkspace.get(workspace.id);
    const phone = workspace.customerPhone ?? "";
    return {
      id: workspace.id,
      name: workspace.name,
      slug: workspace.slug,
      phone,
      phoneDisplay: formatPhone(phone),
      login: admin ? (isPhoneLoginEmail(admin.email) ? formatPhone(phone) : admin.email) : "",
      status: workspace.disabledAt ? "DISABLED" : "ACTIVE",
      createdAt: workspace.createdAt.toISOString(),
      vouchers: workspace._count.vouchers,
      parties: workspace._count.parties,
      messages: stats?._count._all ?? 0,
      lastMessageAt: stats?._max.createdAt?.toISOString() ?? null,
      entries: workspace._count.vouchers + workspace._count.parties,
    };
  });
}

async function loadCustomer(workspaceId: string) {
  const workspace = await prisma.workspace.findUnique({ where: { id: workspaceId } });
  if (!workspace || !workspace.customerPhone) {
    throw new ChatError("Customer not found.", 404);
  }
  return workspace;
}

export async function resetCustomerPassword(workspaceId: string): Promise<{ login: string; password: string }> {
  const workspace = await loadCustomer(workspaceId);
  const membership = await prisma.membership.findFirst({
    where: { workspaceId, role: "ADMIN" },
    orderBy: { createdAt: "asc" },
    include: { user: true },
  });
  if (!membership) {
    throw new ChatError("This customer has no login yet.", 404);
  }
  const password = generatePassword();
  await prisma.$transaction([
    prisma.user.update({ where: { id: membership.userId }, data: { passwordHash: await hashPassword(password) } }),
    prisma.session.deleteMany({ where: { userId: membership.userId } }),
  ]);
  const phone = workspace.customerPhone ?? "";
  return { login: isPhoneLoginEmail(membership.user.email) ? formatPhone(phone) : membership.user.email, password };
}

export async function setCustomerDisabled(workspaceId: string, disabled: boolean): Promise<void> {
  await loadCustomer(workspaceId);
  const members = await prisma.membership.findMany({ where: { workspaceId }, select: { userId: true, role: true } });
  if (members.some((member) => member.role === "SUPER_ADMIN")) {
    throw new ChatError("The Super Admin's own desk cannot be disabled.", 400);
  }
  await prisma.workspace.update({ where: { id: workspaceId }, data: { disabledAt: disabled ? new Date() : null } });
  if (disabled) {
    await prisma.session.deleteMany({ where: { userId: { in: members.map((member) => member.userId) } } });
  }
}

/** Tells a disabled customer once every 12 hours that their entries are not being saved. */
export async function notifyDisabledCustomer(workspaceId: string, phone: string): Promise<void> {
  const client = await prisma.client.findUnique({ where: { workspaceId_phone: { workspaceId, phone } } });
  if (!client) {
    return;
  }
  const recent = await prisma.message.findFirst({
    where: {
      clientId: client.id,
      direction: "OUTBOUND",
      body: DISABLED_TEXT,
      createdAt: { gt: new Date(Date.now() - 12 * 60 * 60 * 1000) },
    },
  });
  if (recent) {
    return;
  }
  await botReply(client, DISABLED_TEXT, false);
}
