import "server-only";

import { unstable_rethrow } from "next/navigation";
import { NextResponse } from "next/server";

import { parseWebhook } from "@/lib/whatsapp/parse";
import { gateWebhook } from "@/lib/security/webhook-policy";
import { verifyMetaSignature } from "@/lib/whatsapp/signature";
import { normalizePhone } from "@/lib/phone";
import { prisma } from "@/lib/db";
import type { InboundMessage } from "@/lib/whatsapp/parse";
import { applyStatus, resolveWhatsappWorkspace, storeInbound } from "@/server/chat";
import { notifyDisabledCustomer } from "@/server/customers";
import { ChatError } from "@/server/errors";
import { jsonError } from "@/server/http";
import { captureServerError } from "@/server/monitoring";
import { loadWhatsappRuntime } from "@/server/wa-runtime";
import { claimWhatsAppMessageId } from "@/server/phase3-trust";
import { enqueueWhatsAppInbound } from "@/server/whatsapp-queue";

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
  const gate = gateWebhook({
    mode: runtime.mode,
    hasAppSecret: Boolean(runtime.appSecret),
    production: process.env.NODE_ENV === "production",
  });
  if (!gate.accept) {
    console.error(gate.reason);
    return new Response("Webhook not configured", { status: gate.status });
  }
  if (gate.verify) {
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
      const waUserId = normalizePhone(message.from) ?? message.from;
      await enqueueWhatsAppInbound(waUserId, message, routeInbound);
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
    captureServerError(error, { stage: "whatsapp_webhook" });
    console.error("WhatsApp webhook failed");
    return jsonError("Webhook could not be stored.", 500);
  }
}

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
  const member = await prisma.whatsAppMember.findFirst({
    where: { phone },
    include: { workspace: true },
  });
  if (member?.workspace) {
    if (member.workspace.disabledAt) {
      await notifyDisabledCustomer(member.workspace.id, phone);
      return;
    }
    await storeInbound(member.workspace.id, message);
    return;
  }
  const home = await resolveWhatsappWorkspace();
  await storeInbound(home.id, message);
}
