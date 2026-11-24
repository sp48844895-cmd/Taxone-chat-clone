import { unstable_rethrow } from "next/navigation";
import { NextResponse } from "next/server";

import { parseWebhook } from "@/lib/whatsapp/parse";
import { verifyMetaSignature } from "@/lib/whatsapp/signature";
import { whatsappMode } from "@/lib/whatsapp/send";
import { applyStatus, resolveWhatsappWorkspace, storeInbound } from "@/server/chat";
import { ChatError } from "@/server/errors";
import { jsonError } from "@/server/http";

export async function GET(request: Request) {
  const url = new URL(request.url);
  const mode = url.searchParams.get("hub.mode");
  const token = url.searchParams.get("hub.verify_token");
  const challenge = url.searchParams.get("hub.challenge");
  const expected = process.env.WHATSAPP_VERIFY_TOKEN?.trim();
  if (mode === "subscribe" && expected && token === expected && challenge) {
    return new Response(challenge, {
      status: 200,
      headers: { "content-type": "text/plain; charset=utf-8" },
    });
  }
  return new Response("Forbidden", { status: 403 });
}

export async function POST(request: Request) {
  const raw = await request.text();
  const secret = process.env.WHATSAPP_APP_SECRET?.trim();
  const mode = whatsappMode();
  if (mode === "live" && !secret) {
    return jsonError("WHATSAPP_APP_SECRET is required when WHATSAPP_MODE=live.", 500);
  }
  if (secret) {
    const signature = request.headers.get("x-hub-signature-256");
    if (!verifyMetaSignature(raw, signature, secret)) {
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
    return NextResponse.json({
      ok: true,
      messages: parsed.messages.length,
      statuses: parsed.statuses.length,
    });
  } catch (error) {
    unstable_rethrow(error);
    if (error instanceof ChatError) {
      return jsonError(error.message, error.status);
    }
    console.error(error);
    return jsonError("Webhook could not be stored.", 500);
  }
}
