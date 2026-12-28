import "server-only";

import { unstable_rethrow } from "next/navigation";
import { NextResponse } from "next/server";

import { parseWebhook } from "@/lib/whatsapp/parse";
import { gateWebhook } from "@/lib/security/webhook-policy";
import { verifyMetaSignature } from "@/lib/whatsapp/signature";
import { normalizePhone } from "@/lib/phone";
import { applyStatus } from "@/server/chat";
import { routeInbound } from "@/server/inbound-router";
import { ChatError } from "@/server/errors";
import { jsonError } from "@/server/http";
import { captureServerError } from "@/server/monitoring";
import { loadWhatsappRuntime } from "@/server/wa-runtime";
import { claimWhatsAppMessageId, releaseWhatsAppMessageId } from "@/server/phase3-trust";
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
      try {
        await enqueueWhatsAppInbound(waUserId, message, routeInbound);
      } catch (error) {
        // Not queued and not handled: let WhatsApp's retry through.
        await releaseWhatsAppMessageId(message.waMessageId);
        throw error;
      }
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

export { routeInbound };
