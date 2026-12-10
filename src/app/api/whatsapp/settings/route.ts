import { NextResponse } from "next/server";
import { z } from "zod";

import { fieldError } from "@/lib/validators";
import { handle, jsonError, requireAuth } from "@/server/http";
import { saveWhatsappSettings, sendWhatsappTest, whatsappSettingsView } from "@/server/whatsapp-settings";

const saveSchema = z.object({
  action: z.literal("save"),
  mode: z.enum(["mock", "live"]),
  phoneNumberId: z.string().trim().max(40),
  businessAccountId: z.string().trim().max(40),
  appId: z.string().trim().max(40),
  displayNumber: z.string().trim().max(40),
  accessToken: z.string().max(4000).optional().default(""),
  verifyToken: z.string().trim().max(200),
  appSecret: z.string().max(400).optional().default(""),
});

const testSchema = z.object({
  action: z.literal("test"),
  to: z.string().trim().min(8).max(20),
});

const bodySchema = z.discriminatedUnion("action", [saveSchema, testSchema]);

async function superAdmin() {
  const auth = await requireAuth();
  if (!auth.ok) {
    return auth;
  }
  if (auth.ctx.role !== "SUPER_ADMIN") {
    return { ok: false as const, response: jsonError("Only a super admin can change WhatsApp settings.", 403) };
  }
  return auth;
}

export async function GET() {
  return handle(async () => {
    const auth = await superAdmin();
    if (!auth.ok) {
      return auth.response;
    }
    return NextResponse.json(await whatsappSettingsView());
  });
}

export async function POST(request: Request) {
  return handle(async () => {
    const auth = await superAdmin();
    if (!auth.ok) {
      return auth.response;
    }
    const parsed = bodySchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return jsonError(fieldError(parsed.error), 400);
    }
    if (parsed.data.action === "test") {
      return NextResponse.json(await sendWhatsappTest(parsed.data.to));
    }
    return NextResponse.json(await saveWhatsappSettings(parsed.data));
  });
}
