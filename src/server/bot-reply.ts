import "server-only";

import { AsyncLocalStorage } from "node:async_hooks";

import { prisma } from "@/lib/db";
import { deliverText, WhatsAppApiError } from "@/lib/whatsapp/send";

export type BufferedReply = { text: string; important: boolean };

const buffer = new AsyncLocalStorage<BufferedReply[]>();

/** Runs work while collecting bot replies instead of sending them. */
export async function collectReplies<T>(work: () => Promise<T>): Promise<{ result: T; replies: BufferedReply[] }> {
  const replies: BufferedReply[] = [];
  const result = await buffer.run(replies, work);
  return { result, replies };
}

export function isCollectingReplies(): boolean {
  return buffer.getStore() !== undefined;
}

type ReplyTarget = { id: string; workspaceId: string; phone: string };

/**
 * Sends a WhatsApp text from the bot and keeps it in the client's thread.
 * Inside collectReplies the text is buffered and nothing is sent.
 */
export async function botReply(client: ReplyTarget, body: string, important = true): Promise<void> {
  const text = body.trim();
  if (!text) {
    return;
  }
  const store = buffer.getStore();
  if (store) {
    store.push({ text, important });
    return;
  }
  await sendBotText(client, text);
}

export async function sendBotText(client: ReplyTarget, text: string): Promise<void> {
  const message = await prisma.message.create({
    data: {
      workspaceId: client.workspaceId,
      clientId: client.id,
      direction: "OUTBOUND",
      type: "TEXT",
      body: text,
      status: "QUEUED",
    },
  });
  try {
    const delivered = await deliverText(client.phone, text);
    await prisma.message.update({
      where: { id: message.id },
      data: { waMessageId: delivered.waMessageId, status: delivered.status, error: null },
    });
  } catch (error) {
    const reason = error instanceof WhatsAppApiError ? error.message : "The reply could not be sent.";
    await prisma.message.update({ where: { id: message.id }, data: { status: "FAILED", error: reason } });
  }
  await prisma.client.update({ where: { id: client.id }, data: { lastMessageAt: new Date() } }).catch(() => undefined);
}
