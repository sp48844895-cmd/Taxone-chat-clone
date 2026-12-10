import "server-only";

import { unstable_rethrow } from "next/navigation";
import { NextResponse } from "next/server";

import { parseWebhook } from "@/lib/whatsapp/parse";
import { verifyMetaSignature } from "@/lib/whatsapp/signature";
import { applyStatus, resolveWhatsappWorkspace, storeInbound } from "@/server/chat";
import { ChatError } from "@/server/errors";
import { jsonError } from "@/server/http";
import { loadWhatsappRuntime } from "@/server/wa-runtime";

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
    const workspace = await resolveWhatsappWorkspace();
    const parsed = parseWebhook(payload);
    for (const message of parsed.messages) {
      await storeInbound(workspace.id, message);
    }
    for (const status of parsed.statuses) {
      await applyStatus(workspace.id, status);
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
