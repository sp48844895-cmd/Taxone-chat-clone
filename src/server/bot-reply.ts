import "server-only";

import { AsyncLocalStorage } from "node:async_hooks";

import { prisma } from "@/lib/db";
import { formatInteractiveThreadBody } from "@/lib/whatsapp/reply-format";
import { deliverInteractiveButtons, deliverText, WhatsAppApiError, type QuickReplyButton } from "@/lib/whatsapp/send";
import { detectLanguage, langFromStored, langToStored, localize, type Lang } from "@/lib/desk/language";

export type BufferedReply = { text: string; important: boolean };

const buffer = new AsyncLocalStorage<BufferedReply[]>();

/** Runs work while collecting bot replies instead of sending them. */
export async function collectReplies<T>(work: () => Promise<T>): Promise<{ result: T; replies: BufferedReply[] }> {
  const replies: BufferedReply[] = [];
  const result = await buffer.run(replies, work);
  return { result, replies };
}

/**
 * Runs work with reply collection switched off, so messages go out for real.
 * Needed when a turn in one chat has to message a different person (an
 * approver, or the staff member whose entry was just approved): inside the
 * collector that text would be folded into the wrong chat's reply.
 */
export function outsideCollection<T>(work: () => Promise<T>): Promise<T> {
  return buffer.exit(work);
}

export function isCollectingReplies(): boolean {
  return buffer.getStore() !== undefined;
}

/** `threadId` is the chat to log to and send in; it differs from `id` for a team member (see conversation.ts). */
type ReplyTarget = { id: string; workspaceId: string; phone: string; threadId?: string };

function chatId(client: { id: string; threadId?: string }): string {
  return client.threadId ?? client.id;
}

/**
 * Sends a WhatsApp text from the bot and keeps it in the client's thread.
 * Inside collectReplies the text is buffered and nothing is sent.
 */
export async function botReply(client: ReplyTarget, body: string, important = true): Promise<void> {
  let text = body.trim();
  if (!text) {
    return;
  }
  // Reply in the language this chat last used (set when the customer's message arrived).
  const lang = chatLanguages.get(chatId(client));
  if (lang) {
    text = localize(text, lang);
  }
  const store = buffer.getStore();
  if (store) {
    store.push({ text, important });
    return;
  }
  await sendBotText(client, text);
}


/** Sends a WhatsApp interactive reply-button card (with automatic plain-text fallback and thread logging). */
export async function botReplyWithButtons(
  client: ReplyTarget,
  body: string,
  buttons: QuickReplyButton[],
  options: { important?: boolean; footer?: string } = {},
): Promise<void> {
  let text = body.trim();
  if (!text) return;
  const lang = chatLanguages.get(chatId(client));
  if (lang) {
    text = localize(text, lang);
  }
  const store = buffer.getStore();
  if (store) {
    store.push({ text, important: options.important ?? true });
    return;
  }
  const threadBody = formatInteractiveThreadBody(text, buttons, options.footer);
  const message = await prisma.message.create({
    data: {
      workspaceId: client.workspaceId,
      clientId: chatId(client),
      direction: "OUTBOUND",
      type: "TEXT",
      body: threadBody,
      status: "QUEUED",
    },
  });
  try {
    const delivered = await deliverInteractiveButtons(client.phone, text, buttons, options.footer);
    await prisma.message.update({
      where: { id: message.id },
      data: { waMessageId: delivered.waMessageId, status: delivered.status, error: null },
    });
  } catch (error) {
    const reason = error instanceof WhatsAppApiError ? error.message : "The reply could not be sent.";
    await prisma.message.update({ where: { id: message.id }, data: { status: "FAILED", error: reason } });
  }
  await prisma.client.update({ where: { id: chatId(client) }, data: { lastMessageAt: new Date() } }).catch(() => undefined);
}

export async function sendBotText(client: ReplyTarget, text: string): Promise<void> {
  const message = await prisma.message.create({
    data: {
      workspaceId: client.workspaceId,
      clientId: chatId(client),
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
  await prisma.client.update({ where: { id: chatId(client) }, data: { lastMessageAt: new Date() } }).catch(() => undefined);
}

const globalLangs = globalThis as unknown as { __chatLanguages?: Map<string, Lang> };
const chatLanguages = (globalLangs.__chatLanguages ??= new Map<string, Lang>());

/**
 * Works out the language of the customer's message and remembers it for this chat.
 * A message with no language clue (a number, "ok", a file) keeps the last language.
 */
export async function rememberLanguage(client: { id: string }, text: string, options: { file?: boolean } = {}): Promise<Lang> {
  const row = await prisma.client.findUnique({ where: { id: client.id }, select: { summaryLanguage: true } }).catch(() => null);
  const previous = chatLanguages.get(chatId(client)) ?? langFromStored(row?.summaryLanguage);
  const detected = options.file ? null : detectLanguage(text);
  const lang = detected ?? previous;
  chatLanguages.set(client.id, lang);
  if (detected && row && langToStored(detected) !== row.summaryLanguage) {
    await prisma.client.update({ where: { id: client.id }, data: { summaryLanguage: langToStored(detected) } }).catch(() => undefined);
  }
  return lang;
}

/** Current language of the chat (last detected, or the saved one). */
export function currentLanguage(clientId: string): Lang {
  return chatLanguages.get(clientId) ?? "hinglish";
}

/** Translates a bot text (for document captions and messages sent outside botReply). */
export function localizeForChat(clientId: string, text: string): string {
  return localize(text, currentLanguage(clientId));
}
