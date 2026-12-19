import "server-only";

import { unstable_rethrow } from "next/navigation";
import { NextResponse } from "next/server";

import { parseWebhook } from "@/lib/whatsapp/parse";
import { verifyMetaSignature } from "@/lib/whatsapp/signature";
import { normalizePhone } from "@/lib/phone";
import { prisma } from "@/lib/db";
import type { InboundMessage } from "@/lib/whatsapp/parse";
import { applyStatus, resolveWhatsappWorkspace, storeInbound } from "@/server/chat";
import { notifyDisabledCustomer } from "@/server/customers";
import { ChatError } from "@/server/errors";
import { jsonError } from "@/server/http";
import { loadWhatsappRuntime } from "@/server/wa-runtime";
import { claimWhatsAppMessageId } from "@/server/phase3-trust";

export async function verifyWhatsappWebhook(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const mode = url.searchParams.get("hub.mode");
  const token = url.searchParams.get("hub.verify_token");
  const challenge = url.searchParams.get("hub.challenge");
  const expected = (await loadWhatsappRuntime()).verifyToken;
  if (mode === "subscribe" && expected && token === expected && challenge) {
    return new Response(challenge, { status: 200, headers: { "content-type": "text/plain; charset=utf-8" } });
  }
  return new Response("Forbidden", { status: 403 });
}

export async function receiveWhatsappWebhook(request: Request): Promise<Response> {
  const raw = await request.text();
  const runtime = await loadWhatsappRuntime();
  if (runtime.appSecret) {
    const signature = request.headers.get("x-hub-signature-256");
    if (!verifyMetaSignature(raw, signature, runtime.appSecret)) {
      return new Response("Invalid signature", { status: 401 });
    }
  }
  let payload: unknown;
  try {
    payload = JSON.parse(raw) as unknown;
  } catch {
    return jsonError("Invalid JSON.", 400);
  }
  try {
    const parsed = parseWebhook(payload);
    for (const message of parsed.messages) {
      const claimed = await claimWhatsAppMessageId(message.waMessageId);
      if (!claimed) continue;
      await routeInbound(message);
    }
    for (const status of parsed.statuses) {
      await applyStatus(null, status);
    }
    return NextResponse.json({ ok: true, messages: parsed.messages.length, statuses: parsed.statuses.length });
  } catch (error) {
    unstable_rethrow(error);
    if (error instanceof ChatError) {
      return jsonError(error.message, error.status);
    }
    console.error("WhatsApp webhook failed");
    return jsonError("Webhook could not be stored.", 500);
  }
}

/**
 * A customer's number goes to that customer's own account. Everything else lands in the
 * Super Admin's desk, where an unknown number is held for approval.
 */
export async function routeInbound(message: InboundMessage): Promise<void> {
  const phone = normalizePhone(message.from);
  if (!phone) {
    return;
  }
  const customer = await prisma.workspace.findUnique({ where: { customerPhone: phone } });
  if (customer) {
    if (customer.disabledAt) {
      await notifyDisabledCustomer(customer.id, phone);
      return;
    }
    await storeInbound(customer.id, message);
    return;
  }
  const home = await resolveWhatsappWorkspace();
  await storeInbound(home.id, message);
}
