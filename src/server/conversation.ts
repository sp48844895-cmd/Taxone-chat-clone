import "server-only";

import { prisma } from "@/lib/db";

/**
 * Who is chatting versus whose books.
 *
 * Every WhatsApp number has its own Client row: its thread. Messages, open
 * drafts and the reply language belong to the thread, so two people never
 * see or confirm each other's half-finished entry. A team member's thread
 * points (booksClientId) at the company's Client, and everything that is
 * part of the books (vouchers, parties, stock, ledger) is read and written
 * there.
 *
 * The object handed through the chat flows is the books client, with the
 * sender's phone and thread id laid over it:
 *   client.id        the books (use for vouchers, parties, stock, reports)
 *   client.threadId  the chat  (use for drafts, messages, replies)
 * For a number with its own books the two are the same id.
 */
export async function loadConversationClient(workspaceId: string, clientId: string) {
  const thread = await prisma.client.findFirst({ where: { id: clientId, workspaceId } });
  if (!thread) return null;
  const books = thread.booksClientId ? await prisma.client.findFirst({ where: { id: thread.booksClientId, workspaceId } }) : null;
  if (!books) return { ...thread, threadId: thread.id, senderName: thread.name };
  return { ...books, phone: thread.phone, summaryLanguage: thread.summaryLanguage, threadId: thread.id, senderName: thread.name };
}

export type ConversationClient = NonNullable<Awaited<ReturnType<typeof loadConversationClient>>>;

/** The chat a draft, message or reply belongs to. */
export function threadOf(client: { id: string; threadId?: string }): string {
  return client.threadId ?? client.id;
}

/** The company's own thread: the Client whose phone is the workspace owner's. */
export async function ownerClient(workspaceId: string) {
  const workspace = await prisma.workspace.findUnique({ where: { id: workspaceId }, select: { customerPhone: true } });
  if (!workspace?.customerPhone) return null;
  return prisma.client.findUnique({ where: { workspaceId_phone: { workspaceId, phone: workspace.customerPhone } } });
}

/**
 * Makes sure a team member's number has a thread that writes to the
 * company's books. A thread that already holds entries of its own is left
 * exactly as it is: its books are never silently merged into another's.
 */
export async function ensureMemberThread(workspaceId: string, phone: string, name = "") {
  const owner = await ownerClient(workspaceId);
  if (!owner || owner.phone === phone) return null;
  const existing = await prisma.client.findUnique({ where: { workspaceId_phone: { workspaceId, phone } } });
  if (existing) {
    if (existing.booksClientId === owner.id) return existing;
    const own = await prisma.voucherDraft.count({ where: { clientId: existing.id } });
    const ownMoney = own === 0 ? await prisma.moneyEntry.count({ where: { clientId: existing.id } }) : 1;
    const ownStock = ownMoney === 0 ? await prisma.stockItem.count({ where: { clientId: existing.id } }) : 1;
    if (own + ownMoney + ownStock > 0) return existing;
    return prisma.client.update({ where: { id: existing.id }, data: { booksClientId: owner.id } });
  }
  const created = await prisma.client.create({ data: { workspaceId, phone, name: name.trim() || phone, booksClientId: owner.id } });
  await prisma.phoneApproval.upsert({
    where: { workspaceId_phone: { workspaceId, phone } },
    create: { workspaceId, phone, status: "APPROVED", profileName: name },
    update: { status: "APPROVED", expiresAt: null },
  });
  return created;
}
