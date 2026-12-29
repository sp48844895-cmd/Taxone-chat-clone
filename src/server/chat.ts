import "server-only";

import { randomUUID } from "crypto";

import {
  MessageDirection,
  MessageStatus,
  MessageType,
  Prisma,
  type Message,
} from "@prisma/client";

import { prisma } from "@/lib/db";
import { isValidGstin, normalizeGstin } from "@/lib/gstin";
import { formatPhone, isPlaceholderName, normalizePhone } from "@/lib/phone";
import { missingTemplateKeys, orderedTemplateValues, renderTemplate } from "@/lib/templates";
import { parseTemplateParams } from "@/lib/validators";
import { humanizeMessageBody, isMachineButtonBody } from "@/lib/whatsapp/message-display";
import { shouldApplyStatus, type InboundMessage, type StatusUpdate } from "@/lib/whatsapp/parse";
import { deliverTemplate, deliverText, WhatsAppApiError, whatsappMode } from "@/lib/whatsapp/send";
import { SERVICE_WINDOW_MS } from "@/lib/whatsapp/window";
import type { ClientView, MessageView, Role, TemplateView } from "@/lib/types";
import { clientScope, type Viewer } from "@/server/access";
import { ChatError, isUniqueViolation } from "@/server/errors";
import { findForeignIdentifiers } from "@/lib/books/helpers";
import { handleClientText } from "@/server/desk-flow";
import { handleCustomerText, startDraftEntry } from "@/server/customer-flow";
import { downloadMedia } from "@/lib/whatsapp/media";
import { emptyEntryDraft } from "@/lib/desk/nlu";
import { checkDuplicateBill, extractBillFromImage, transcribeVoiceNote } from "@/server/media-intake";
import { captureServerError } from "@/server/monitoring";
import { botReply, rememberLanguage } from "@/server/bot-reply";
import { handleCustomerMedia, looksLikeStatement } from "@/server/media-flow";
import { putMockMedia } from "@/lib/whatsapp/media";
import { salesRegisterWithMergedTitle } from "@/lib/excel/samples";
import { recordWhatsappRegister } from "@/server/registers";
import { recordWhatsappStatement } from "@/server/statements";
import { ensureMemberThread } from "@/server/conversation";

const messageInclude = {
  author: {
    select: {
      id: true,
      name: true,
      memberships: { select: { role: true, workspaceId: true } },
    },
  },
  file: { select: { id: true } },
} satisfies Prisma.MessageInclude;

type MessageWithAuthor = Prisma.MessageGetPayload<{ include: typeof messageInclude }>;

function contentType(kind: InboundMessage["content"]["kind"]): MessageType {
  switch (kind) {
    case "text":
      return MessageType.TEXT;
    case "image":
      return MessageType.IMAGE;
    case "document":
      return MessageType.DOCUMENT;
    case "audio":
      return MessageType.AUDIO;
    case "video":
      return MessageType.VIDEO;
    case "sticker":
      return MessageType.STICKER;
    default: {
      const exhaustive: never = kind;
      return exhaustive;
    }
  }
}

function authorRole(message: MessageWithAuthor, workspaceId: string): Role {
  const membership = message.author?.memberships.find((item) => item.workspaceId === workspaceId);
  if (!membership) {
    return "STAFF";
  }
  switch (membership.role) {
    case "SUPER_ADMIN":
      return "SUPER_ADMIN";
    case "ADMIN":
      return "ADMIN";
    case "STAFF":
      return "STAFF";
    case "CLIENT":
      return "CLIENT";
    default: {
      const exhaustive: never = membership.role;
      return exhaustive;
    }
  }
}

export function serializeMessage(message: MessageWithAuthor, workspaceId: string): MessageView {
  const media = message.mediaId
    ? {
        id: message.mediaId,
        mime: message.mediaMime,
        filename: message.mediaFilename,
        sha256: message.mediaSha256,
        stored: Boolean(message.file),
      }
    : null;
  const rawBody = message.body;
  const buttonReply = message.direction === MessageDirection.INBOUND && isMachineButtonBody(rawBody);
  return {
    id: message.id,
    clientId: message.clientId,
    direction: message.direction,
    type: message.type,
    body: humanizeMessageBody(rawBody),
    buttonReply: buttonReply || undefined,
    templateName: message.templateName,
    status: message.status,
    error: message.error,
    media,
    author: message.author
      ? { id: message.author.id, name: message.author.name, role: authorRole(message, workspaceId) }
      : null,
    createdAt: message.createdAt.toISOString(),
  };
}

function previewBody(message: Pick<Message, "body" | "type" | "mediaFilename">): string {
  if (message.body.trim()) {
    return humanizeMessageBody(message.body.trim());
  }
  return message.mediaFilename || message.type.toLowerCase();
}

export async function listClients(workspaceId: string, viewer: Viewer): Promise<ClientView[]> {
  const clients = await prisma.client.findMany({
    where: clientScope(workspaceId, viewer),
    orderBy: [{ lastMessageAt: { sort: "desc", nulls: "last" } }, { name: "asc" }],
    include: {
      messages: {
        orderBy: { createdAt: "desc" },
        take: 1,
        include: { author: { select: { name: true } } },
      },
      assignments: { include: { user: { select: { id: true, name: true } } } },
    },
  });
  return clients.map((client) => {
    const last = client.messages[0];
    return {
      id: client.id,
      name: client.name,
      phone: client.phone,
      phoneDisplay: formatPhone(client.phone),
      gstin: client.gstin,
      notes: client.notes,
      unreadCount: client.unreadCount,
      summaryLanguage: client.summaryLanguage,
      lastMessageAt: client.lastMessageAt?.toISOString() ?? null,
      assignees: client.assignments.map((assignment) => ({
        id: assignment.user.id,
        name: assignment.user.name,
      })),
      preview: last
        ? {
            body: previewBody(last),
            direction: last.direction,
            type: last.type,
            authorName: last.author?.name ?? null,
            createdAt: last.createdAt.toISOString(),
          }
        : null,
    };
  });
}

export async function getThread(workspaceId: string, clientId: string, viewer: Viewer): Promise<MessageView[]> {
  const client = await prisma.client.findFirst({ where: { id: clientId, ...clientScope(workspaceId, viewer) } });
  if (!client) {
    throw new ChatError("Client not found.", 404);
  }
  const messages = await prisma.message.findMany({
    where: { clientId, workspaceId },
    orderBy: { createdAt: "asc" },
    include: messageInclude,
  });
  if (client.unreadCount > 0) {
    await prisma.client.update({ where: { id: client.id }, data: { unreadCount: 0 } });
  }
  return messages.map((message) => serializeMessage(message, workspaceId));
}

function cleanGstin(input: string | undefined): string | null {
  const gstin = normalizeGstin(input);
  if (gstin && !isValidGstin(gstin)) {
    throw new ChatError("GSTIN should be 15 characters, like 27AABCM1234R1ZV.", 400);
  }
  return gstin;
}

function cleanPhone(input: string): string {
  const phone = normalizePhone(input);
  if (!phone) {
    throw new ChatError("Enter a mobile number with country code, or a 10-digit Indian number.", 400);
  }
  return phone;
}

export async function createClient(
  workspaceId: string,
  input: { name: string; phone: string; gstin?: string; notes?: string; email?: string; decision?: "update" | "new" | "cancel" },
  viewer: Viewer,
): Promise<ClientView> {
  if (input.decision === "cancel") {
    throw new ChatError("Cancelled.", 400);
  }
  const phone = cleanPhone(input.phone);
  const gstin = cleanGstin(input.gstin);
  const email = input.email?.trim().toLowerCase() ?? "";
  const conflict = await prisma.client.findFirst({
    where: {
      workspaceId,
      OR: [{ phone }, gstin ? { gstin } : undefined, email ? { email } : undefined].filter((item): item is { phone: string } | { gstin: string } | { email: string } => Boolean(item)),
    },
  });
  if (conflict && input.decision !== "update" && input.decision !== "new") {
    throw new ChatError(`Duplicate of ${conflict.name}. Choose update, new, or cancel.`, 409);
  }
  if (conflict && input.decision === "update") {
    await prisma.client.update({ where: { id: conflict.id }, data: { name: input.name.trim(), phone, gstin, email, notes: input.notes?.trim() ?? conflict.notes } });
    const view = (await listClients(workspaceId, viewer)).find((row) => row.id === conflict.id);
    if (!view) {
      throw new ChatError("Client was updated but could not be loaded.", 500);
    }
    return view;
  }
  try {
    const client = await prisma.client.create({
      data: {
        workspaceId,
        name: input.name.trim(),
        phone,
        gstin,
        email,
        notes: input.notes?.trim() ?? "",
        assignments: viewer.role === "STAFF" ? { create: { workspaceId, userId: viewer.userId } } : undefined,
      },
    });
    const [view] = await listClients(workspaceId, viewer).then((rows) => rows.filter((row) => row.id === client.id));
    if (!view) {
      throw new ChatError("Client was created but could not be loaded.", 500);
    }
    return view;
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new ChatError("A client with that phone number is already on this desk.", 409);
    }
    throw error;
  }
}

export async function updateClient(
  workspaceId: string,
  clientId: string,
  input: {
    name?: string;
    phone?: string;
    gstin?: string;
    notes?: string;
    summaryLanguage?: "HINGLISH" | "HINDI" | "ENGLISH";
  },
  viewer: Viewer,
): Promise<ClientView> {
  const existing = await prisma.client.findFirst({ where: { id: clientId, ...clientScope(workspaceId, viewer) } });
  if (!existing) {
    throw new ChatError("Client not found.", 404);
  }
  const data: Prisma.ClientUpdateInput = {};
  if (input.name !== undefined) {
    data.name = input.name.trim();
  }
  if (input.phone !== undefined) {
    data.phone = cleanPhone(input.phone);
  }
  if (input.gstin !== undefined) {
    data.gstin = cleanGstin(input.gstin);
  }
  if (input.notes !== undefined) {
    data.notes = input.notes.trim();
  }
  if (input.summaryLanguage !== undefined) {
    data.summaryLanguage = input.summaryLanguage;
  }
  try {
    await prisma.client.update({ where: { id: existing.id }, data });
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new ChatError("A client with that phone number is already on this desk.", 409);
    }
    throw error;
  }
  const view = (await listClients(workspaceId, viewer)).find((row) => row.id === clientId);
  if (!view) {
    throw new ChatError("Client was updated but could not be loaded.", 500);
  }
  return view;
}

export async function deleteClient(workspaceId: string, clientId: string, viewer: Viewer): Promise<void> {
  if (viewer.role !== "ADMIN" && viewer.role !== "SUPER_ADMIN") {
    throw new ChatError("Only an admin can remove a client.", 403);
  }
  const existing = await prisma.client.findFirst({ where: { id: clientId, workspaceId } });
  if (!existing) {
    throw new ChatError("Client not found.", 404);
  }
  await prisma.client.delete({ where: { id: existing.id } });
}

async function assertServiceWindow(clientId: string): Promise<void> {
  if (whatsappMode() !== "live") {
    return;
  }
  const lastInbound = await prisma.message.findFirst({
    where: { clientId, direction: MessageDirection.INBOUND },
    orderBy: { createdAt: "desc" },
  });
  if (!lastInbound || Date.now() - lastInbound.createdAt.getTime() > SERVICE_WINDOW_MS) {
    throw new ChatError(
      "WhatsApp only accepts a free-form reply within 24 hours of the client's last message. Send an approved template instead.",
      409,
    );
  }
}

async function loadClient(workspaceId: string, clientId: string, viewer: Viewer) {
  const client = await prisma.client.findFirst({ where: { id: clientId, ...clientScope(workspaceId, viewer) } });
  if (!client) {
    throw new ChatError("Client not found.", 404);
  }
  return client;
}

async function finishDelivery(
  messageId: string,
  workspaceId: string,
  result: Promise<{ waMessageId: string; status: "MOCK" | "SENT" }>,
): Promise<MessageView> {
  try {
    const delivered = await result;
    const updated = await prisma.message.update({
      where: { id: messageId },
      data: { waMessageId: delivered.waMessageId, status: delivered.status, error: null },
      include: messageInclude,
    });
    return serializeMessage(updated, workspaceId);
  } catch (error) {
    const message = error instanceof WhatsAppApiError ? error.message : "The message could not be sent.";
    await prisma.message.update({
      where: { id: messageId },
      data: { status: MessageStatus.FAILED, error: message },
    });
    throw new ChatError(message, 502);
  }
}

async function assertNoForeignClientData(workspaceId: string, clientId: string, body: string): Promise<void> {
  const others = await prisma.client.findMany({
    where: { workspaceId, NOT: { id: clientId } },
    select: { phone: true, gstin: true },
  });
  const leak = findForeignIdentifiers(body, others);
  if (leak === "gstin") {
    throw new ChatError("That message includes another client's GSTIN. It was not sent.", 400);
  }
  if (leak === "phone") {
    throw new ChatError("That message includes another client's phone number. It was not sent.", 400);
  }
}

export async function sendText(
  workspaceId: string,
  authorId: string,
  clientId: string,
  body: string,
  viewer: Viewer,
): Promise<MessageView> {
  const client = await loadClient(workspaceId, clientId, viewer);
  await assertNoForeignClientData(workspaceId, client.id, body);
  await assertServiceWindow(client.id);
  const queued = await prisma.message.create({
    data: {
      workspaceId,
      clientId: client.id,
      direction: MessageDirection.OUTBOUND,
      type: MessageType.TEXT,
      body,
      status: MessageStatus.QUEUED,
      authorId,
    },
  });
  await prisma.client.update({
    where: { id: client.id },
    data: { lastMessageAt: queued.createdAt },
  });
  return finishDelivery(queued.id, workspaceId, deliverText(client.phone, body));
}

export async function sendTemplateMessage(
  workspaceId: string,
  authorId: string,
  authorName: string,
  workspaceName: string,
  clientId: string,
  templateId: string,
  params: Record<string, string>,
  viewer: Viewer,
): Promise<MessageView> {
  const client = await loadClient(workspaceId, clientId, viewer);
  const template = await prisma.template.findFirst({ where: { id: templateId, workspaceId } });
  if (!template || template.status !== "APPROVED") {
    throw new ChatError("That template is not approved for this workspace.", 400);
  }
  const defined = parseTemplateParams(template.params);
  const values: Record<string, string> = { ...params };
  for (const param of defined) {
    if (param.fill === "client" && !values[param.key]?.trim()) {
      values[param.key] = client.name;
    }
    if (param.fill === "staff" && !values[param.key]?.trim()) {
      values[param.key] = authorName;
    }
    if (param.fill === "workspace" && !values[param.key]?.trim()) {
      values[param.key] = workspaceName;
    }
  }
  const missing = missingTemplateKeys(template.body, values);
  if (missing.length > 0) {
    throw new ChatError("Fill in every template field before sending.", 400);
  }
  const rendered = renderTemplate(template.body, values);
  await assertNoForeignClientData(workspaceId, client.id, rendered);
  const parameters = orderedTemplateValues(defined, values);
  const queued = await prisma.message.create({
    data: {
      workspaceId,
      clientId: client.id,
      direction: MessageDirection.OUTBOUND,
      type: MessageType.TEMPLATE,
      body: rendered,
      templateName: template.name,
      status: MessageStatus.QUEUED,
      authorId,
    },
  });
  await prisma.client.update({
    where: { id: client.id },
    data: { lastMessageAt: queued.createdAt },
  });
  return finishDelivery(
    queued.id,
    workspaceId,
    deliverTemplate(client.phone, template.name, template.language, parameters),
  );
}

export async function listTemplates(workspaceId: string): Promise<TemplateView[]> {
  const templates = await prisma.template.findMany({
    where: { workspaceId },
    orderBy: { name: "asc" },
  });
  return templates.map((template) => ({
    id: template.id,
    name: template.name,
    language: template.language,
    category: template.category,
    body: template.body,
    params: parseTemplateParams(template.params),
    status: template.status,
  }));
}

export async function listTeam(workspaceId: string) {
  const members = await prisma.membership.findMany({
    where: { workspaceId },
    include: { user: { select: { id: true, name: true, email: true } } },
    orderBy: { createdAt: "asc" },
  });
  return members.map((member) => ({
    id: member.user.id,
    name: member.user.name,
    email: member.user.email,
    role: member.role,
  }));
}

export async function addStaff(
  workspaceId: string,
  input: { name: string; email: string; passwordHash: string },
): Promise<void> {
  const email = input.email.toLowerCase();
  const existing = await prisma.user.findUnique({ where: { email } });
  if (existing) {
    throw new ChatError("That email is already in use.", 409);
  }
  await prisma.user.create({
    data: {
      email,
      name: input.name.trim(),
      passwordHash: input.passwordHash,
      memberships: { create: { workspaceId, role: "STAFF" } },
    },
  });
}

async function touchClient(clientId: string, at: Date, unreadDelta: number, name?: string): Promise<void> {
  const client = await prisma.client.findUnique({ where: { id: clientId } });
  if (!client) {
    return;
  }
  const lastMessageAt = !client.lastMessageAt || at > client.lastMessageAt ? at : client.lastMessageAt;
  await prisma.client.update({
    where: { id: clientId },
    data: {
      lastMessageAt,
      unreadCount: { increment: unreadDelta },
      ...(name ? { name } : {}),
    },
  });
}

async function holdUnapproved(
  workspaceId: string,
  phone: string,
  waMessageId: string,
  body: string,
  profileName: string | null,
): Promise<void> {
  const blocked = await prisma.phoneApproval.findFirst({
    where: { phone, status: "BLOCKED", workspace: { customerPhone: null } },
  });
  if (blocked) {
    return;
  }
  const existing = await prisma.heldMessage.findFirst({ where: { workspaceId, waMessageId } });
  if (existing) {
    return;
  }
  await prisma.heldMessage.create({ data: { workspaceId, phone, body, waMessageId, profileName: profileName ?? "" } });
  const approval = await prisma.phoneApproval.findUnique({ where: { workspaceId_phone: { workspaceId, phone } } });
  if (!approval) {
    await prisma.phoneApproval.create({ data: { workspaceId, phone, status: "PENDING", profileName: profileName ?? "" } });
  } else if (profileName && approval.profileName !== profileName) {
    await prisma.phoneApproval.update({ where: { id: approval.id }, data: { profileName } });
  }
}

export async function listUnregistered(workspaceId: string) {
  const rows = await prisma.unregisteredAttempt.findMany({
    where: { workspaceId },
    orderBy: { createdAt: "desc" },
    take: 50,
  });
  return rows.map((row) => ({
    id: row.id,
    phone: formatPhone(row.phone),
    replyStatus: row.replyStatus,
    createdAt: row.createdAt.toISOString(),
  }));
}

export async function setAssignments(workspaceId: string, clientId: string, userIds: string[]): Promise<void> {
  const client = await prisma.client.findFirst({ where: { id: clientId, workspaceId } });
  if (!client) {
    throw new ChatError("Client not found.", 404);
  }
  const staff = await prisma.membership.findMany({
    where: { workspaceId, role: "STAFF", userId: { in: userIds } },
    select: { userId: true },
  });
  await prisma.$transaction([
    prisma.clientAssignment.deleteMany({ where: { clientId } }),
    prisma.clientAssignment.createMany({
      data: staff.map((member) => ({ workspaceId, clientId, userId: member.userId })),
    }),
  ]);
}

export async function storeInbound(workspaceId: string, inbound: InboundMessage): Promise<void> {
  const phone = normalizePhone(inbound.from);
  if (!phone) {
    return;
  }
  const profileName = inbound.profileName?.trim() || null;
  let client = await prisma.client.findUnique({
    where: { workspaceId_phone: { workspaceId, phone } },
  });
  // A number the owner added to the team writes to the company's books: give
  // it a thread pointing there (or point an empty existing thread there).
  if (!client || !client.booksClientId) {
    const member = await prisma.whatsAppMember.findUnique({ where: { workspaceId_phone: { workspaceId, phone } }, select: { name: true } });
    if (member) {
      client = (await ensureMemberThread(workspaceId, phone, member.name || profileName || "")) ?? client;
    }
  }
  if (!client) {
    await holdUnapproved(workspaceId, phone, inbound.waMessageId, inbound.content.body, profileName);
    return;
  }
  const approval = await prisma.phoneApproval.findUnique({ where: { workspaceId_phone: { workspaceId, phone } } });
  const expired = Boolean(approval?.expiresAt && approval.expiresAt.getTime() < Date.now());
  if (!approval || approval.status !== "APPROVED" || expired) {
    await holdUnapproved(workspaceId, phone, inbound.waMessageId, inbound.content.body, profileName);
    return;
  }
  const rename =
    profileName && isPlaceholderName(client.name, client.phone) ? profileName : undefined;
  const media = "media" in inbound.content ? inbound.content.media : null;
  const [ownerWorkspace, waMember] = await Promise.all([
    prisma.workspace.findUnique({ where: { id: workspaceId }, select: { customerPhone: true } }),
    prisma.whatsAppMember.findUnique({ where: { workspaceId_phone: { workspaceId, phone } }, select: { role: true } }),
  ]);
  const customerAccount = ownerWorkspace?.customerPhone === phone || Boolean(waMember);
  const statementLike = looksLikeStatement(media?.filename ?? null);
  // On a customer's own account a photo, PDF or sheet is a bill to read, not a register or bank statement.
  const readAsEntry = customerAccount && !statementLike && (inbound.content.kind === "image" || inbound.content.kind === "document");
  const inboundTextBody = inbound.content.kind === "text" ? inbound.content.body : "";
  const inboundHandlerBody =
    inbound.content.kind === "text" && inbound.content.buttonPayload ? inbound.content.buttonPayload : inboundTextBody;
  try {
    const message = await prisma.message.create({
      data: {
        workspaceId,
        clientId: client.id,
        direction: MessageDirection.INBOUND,
        type: contentType(inbound.content.kind),
        body: inboundHandlerBody || inboundTextBody,
        waMessageId: inbound.waMessageId,
        mediaId: media?.id,
        mediaMime: media?.mime,
        mediaFilename: media?.filename,
        mediaSha256: media?.sha256,
        status: MessageStatus.RECEIVED,
        createdAt: inbound.timestamp,
      },
    });
    if (inbound.content.kind === "document" && !readAsEntry) {
      const filename = inbound.content.media.filename;
      if (filename && /\.(xlsx|xls|csv)$/i.test(filename) && !/statement|passbook/i.test(filename)) {
        await recordWhatsappRegister(workspaceId, client.booksClientId ?? client.id, message.id, filename, media?.id ?? null);
      } else {
        const imported = await recordWhatsappStatement(workspaceId, client.booksClientId ?? client.id, message.id, filename, media?.id ?? null);
        if (imported) {
          await botReply(
            client,
            [
              "🏦 Bank statement padh liya" + (imported.bank !== "UNKNOWN" ? " (" + imported.bank + ")" : "") + ": " + imported.lines + " lines.",
              imported.matched ? "✅ " + imported.matched + " pehle se books me hain (dobara nahi chadhengi)." : "",
              imported.toReview ? "📝 " + imported.toReview + " lines review ke liye rakhi hain. Abhi kuch bhi books me save nahi hua." : "Sab lines pehle se books me hain.",
              imported.scanned ? "⚠️ Ye scan se padha gaya hai" + (imported.balanceProblems ? " aur " + imported.balanceProblems + " lines ka balance match nahi hua" : "") + " — post karne se pehle har line check kar lein." : "",
              imported.toReview ? "Desk par Statements me jaakar ledger check karke post karein." : "",
            ].filter(Boolean).join("\n"),
            false,
          );
        }
      }
    }
  } catch (error) {
    if (isUniqueViolation(error)) {
      return;
    }
    throw error;
  }
  await touchClient(client.id, inbound.timestamp, 1, rename);
  await rememberLanguage(client, inbound.content.body, { file: inbound.content.kind !== "text" && [media?.filename ?? "", "Image", "Document", ""].includes(inbound.content.body) });
  if (customerAccount && media && inbound.content.kind === "audio") {
    try {
      const downloaded = await downloadMedia(media.id);
      if (!downloaded) {
        await botReply(client, "🎙️ Voice note download nahi ho paya. Kripya dobara bhejein ya text mein likh dein.", false);
      } else {
        const stt = await transcribeVoiceNote(downloaded.bytes, downloaded.mime || media.mime || "audio/ogg");
        if (!stt.ok) {
          await botReply(client, stt.message, false);
        } else {
          await handleCustomerText(workspaceId, client.id, stt.text, inbound.waMessageId, { isVoiceTranscript: true });
        }
      }
    } catch (error) {
      captureServerError(error, { workspaceId, wamid: inbound.waMessageId, stage: "voice_inbound" });
      await botReply(client, "🎙️ Voice note padhne mein dikkat aayi. Kripya text mein likh kar bhej dein.", false).catch(() => undefined);
    }
  }
  if (readAsEntry && media && (inbound.content.kind === "image" || inbound.content.kind === "document")) {
    try {
      const caption = [media.filename, "Image", "Document"].includes(inbound.content.body) ? "" : inbound.content.body;
      let handledByVision = false;
      // Two readers exist for a bill photo. The document reader below is the
      // one that has been reading every photo so far. The dedicated vision
      // reader was failing on each call and is now fixed, but has never run
      // on real photos, so it stays off until BILL_VISION_FIRST=1 is set.
      if (inbound.content.kind === "image" && process.env.BILL_VISION_FIRST === "1") {
        const downloaded = await downloadMedia(media.id);
        if (downloaded) {
          const ocr = await extractBillFromImage(downloaded.bytes, downloaded.mime || media.mime || "image/jpeg", { caption });
          if (ocr.ok && (ocr.data.totalAmount || ocr.data.vendorName || ocr.data.items.length)) {
            const dup = await checkDuplicateBill(client.id, ocr.data);
            const draft = emptyEntryDraft(caption || "Bill photo (" + (ocr.data.vendorName || "Vendor") + ")");
            draft.kind = ocr.data.type === "sales" ? "sale" : "purchase";
            draft.party = ocr.data.vendorName || "";
            draft.gstin = ocr.data.gstin || "";
            draft.invoiceNo = ocr.data.billNumber || "";
            draft.date = ocr.data.billDate || new Date().toISOString().slice(0, 10);
            draft.amount = ocr.data.totalAmount ?? ocr.data.subtotal ?? null;
            if (ocr.data.subtotal && ocr.data.gstAmount && ocr.data.subtotal > 0) {
              draft.gstRate = Math.round((ocr.data.gstAmount / ocr.data.subtotal) * 100);
              draft.gstIncluded = true;
            }
            draft.items = ocr.data.items.map((it) => ({
              name: it.name,
              qty: it.qty ?? null,
              unit: it.unit ?? "",
              rate: it.rate ?? null,
              amount: it.amount ?? null,
              gstRate: null,
            }));
            const preface = "🧾 *Bill Photo Padh Liya!*" + (dup.isDuplicate && dup.warningText ? "\n" + dup.warningText : "");
            await startDraftEntry(workspaceId, client.id, draft, preface);
            handledByVision = true;
          }
        }
      }
      if (!handledByVision) {
        await handleCustomerMedia(workspaceId, client.id, {
          kind: inbound.content.kind === "image" ? "image" : "document",
          id: media.id,
          mime: media.mime,
          filename: media.filename,
          caption,
        });
      }
    } catch (error) {
      captureServerError(error, { workspaceId, wamid: inbound.waMessageId, stage: "bill_media_inbound" });
      console.error("Customer file was stored but reading it failed:", error instanceof Error ? error.message : "unknown");
      await botReply(client, "File padhne me dikkat aayi. Thodi der baad dobara bhej dijiye, ya entry seedha likh dijiye.", false).catch(() => undefined);
    }
  }
  if (inbound.content.kind === "text") {
    try {
      if (customerAccount) {
        await handleCustomerText(workspaceId, client.id, inboundHandlerBody, inbound.waMessageId);
      } else {
        await handleClientText(workspaceId, client.id, inboundHandlerBody);
      }
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      console.error("Client text was stored but the desk reply failed:", reason);
      if (error instanceof Error && error.stack) console.error(error.stack);
      captureServerError(error, { workspaceId, wamid: inbound.waMessageId, stage: "desk_reply" });
      await prisma.syncLog.create({
        data: { workspaceId, clientId: client.id, status: "FAILED", message: "Desk reply failed: " + reason.slice(0, 300) },
      }).catch(() => undefined);
      await botReply(client, "Maaf kijiye, message padhne mein dikkat aayi. Kripya dobara bhej dijiye.", false).catch(() => undefined);
    }
  }
}

export async function applyStatus(workspaceId: string | null, update: StatusUpdate): Promise<void> {
  // Customer accounts each have their own workspace, so a status may belong to any of them.
  const current = workspaceId
    ? await prisma.message.findUnique({
        where: { workspaceId_waMessageId: { workspaceId, waMessageId: update.waMessageId } },
      })
    : await prisma.message.findFirst({ where: { waMessageId: update.waMessageId, direction: MessageDirection.OUTBOUND } });
  if (!current || !shouldApplyStatus(current.status, update.status)) {
    return;
  }
  await prisma.message.update({
    where: { id: current.id },
    data: {
      status: update.status,
      error: update.status === "FAILED" ? update.error ?? "Delivery failed" : null,
    },
  });
}

export async function simulateInbound(
  workspaceId: string,
  clientId: string,
  kind: "text" | "document" | "image",
  body: string,
  viewer: Viewer,
  file?: { name: string; mime: string; data: string },
): Promise<void> {
  if (whatsappMode() !== "mock") {
    throw new ChatError("Inbound simulation is only available when WHATSAPP_MODE=mock.", 403);
  }
  const client = await loadClient(workspaceId, clientId, viewer);
  if (kind === "text") {
    if (!body) {
      throw new ChatError("Write a message to simulate.", 400);
    }
    await storeInbound(workspaceId, {
      waMessageId: `wamid.mock.in.${randomUUID()}`,
      from: client.phone,
      profileName: null,
      timestamp: new Date(),
      content: { kind: "text", body },
    });
    return;
  }
  if (file) {
    const bytes = Buffer.from(file.data, "base64");
    const id = `media.mock.${randomUUID()}`;
    putMockMedia(id, { bytes, mime: file.mime });
    await storeInbound(workspaceId, {
      waMessageId: `wamid.mock.in.${randomUUID()}`,
      from: client.phone,
      profileName: null,
      timestamp: new Date(),
      content: kind === "image" ? { kind: "image", body: body || "Image", media: { id, mime: file.mime, filename: null, sha256: null } } : { kind: "document", body: body || file.name, media: { id, mime: file.mime, filename: file.name, sha256: null } },
    });
    return;
  }
  // No file attached: the simulator sends its own demo workbook as a real
  // file, so it goes through the same reader a customer's file would.
  const caption = body || "Sales register for October 2026";
  const demoId = `media.mock.${randomUUID()}`;
  putMockMedia(demoId, { bytes: salesRegisterWithMergedTitle(), mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
  await storeInbound(workspaceId, {
    waMessageId: `wamid.mock.in.${randomUUID()}`,
    from: client.phone,
    profileName: null,
    timestamp: new Date(),
    content: {
      kind: "document",
      body: caption,
      media: {
        id: demoId,
        mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        filename: "sales-register-oct-2026.xlsx",
        sha256: null,
      },
    },
  });
}

export async function slugifyFirm(name: string): Promise<string> {
  const base =
    name
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 42) || "firm";
  let slug = base;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const existing = await prisma.workspace.findUnique({ where: { slug } });
    if (!existing) {
      return slug;
    }
    slug = `${base}-${Math.random().toString(36).slice(2, 6)}`;
  }
  throw new ChatError("Could not reserve a workspace address. Try a different firm name.", 409);
}

export async function resolveWhatsappWorkspace() {
  const slug = process.env.WHATSAPP_WORKSPACE_SLUG?.trim();
  if (slug) {
    const workspace = await prisma.workspace.findUnique({ where: { slug } });
    if (!workspace) {
      throw new ChatError(`No workspace matches WHATSAPP_WORKSPACE_SLUG=${slug}.`, 500);
    }
    return workspace;
  }
  // Unknown numbers wait in the Super Admin's own desk. Customer accounts are never the landing desk.
  const owner = await prisma.membership.findFirst({
    where: { role: "SUPER_ADMIN" },
    orderBy: { createdAt: "asc" },
    include: { workspace: true },
  });
  if (owner) {
    return owner.workspace;
  }
  const workspaces = await prisma.workspace.findMany({
    where: { customerPhone: null },
    take: 2,
    orderBy: { createdAt: "asc" },
  });
  if (workspaces.length === 1) {
    return workspaces[0];
  }
  throw new ChatError(
    "Set WHATSAPP_WORKSPACE_SLUG so inbound WhatsApp messages land in one firm.",
    500,
  );
}
