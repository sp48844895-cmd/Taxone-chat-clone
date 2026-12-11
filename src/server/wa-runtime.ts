import "server-only";

import { prisma } from "@/lib/db";
import { decryptSecret } from "@/lib/secrets";
import { mergeWhatsappConfig, type WhatsappRuntime, type WhatsappStored } from "@/lib/whatsapp/config";

function sessionSecret(): string {
  const secret = process.env.SESSION_SECRET?.trim();
  if (!secret || secret.length < 16) {
    throw new Error("SESSION_SECRET must be set to at least 16 characters.");
  }
  return secret;
}

export async function loadWhatsappRuntime(): Promise<WhatsappRuntime> {
  const row = await prisma.whatsappConfig.findUnique({ where: { id: "default" } }).catch(() => null);
  const secret = sessionSecret();
  const stored: WhatsappStored | null = row
    ? {
        mode: row.mode,
        phoneNumberId: row.phoneNumberId,
        businessAccountId: row.businessAccountId,
        appId: row.appId,
        displayNumber: row.displayNumber,
        accessToken: decryptSecret(row.accessTokenEnc, secret),
        verifyToken: decryptSecret(row.verifyTokenEnc, secret),
        appSecret: decryptSecret(row.appSecretEnc, secret),
      }
    : null;
  return mergeWhatsappConfig(stored, {
    mode: process.env.WHATSAPP_MODE,
    phoneNumberId: process.env.WHATSAPP_PHONE_NUMBER_ID,
    businessAccountId: process.env.WHATSAPP_BUSINESS_ACCOUNT_ID,
    appId: process.env.WHATSAPP_APP_ID,
    displayNumber: process.env.WHATSAPP_DISPLAY_NUMBER,
    accessToken: process.env.WHATSAPP_ACCESS_TOKEN || process.env.WHATSAPP_TOKEN,
    verifyToken: process.env.WHATSAPP_VERIFY_TOKEN,
    appSecret: process.env.WHATSAPP_APP_SECRET,
  });
}

export function publicWhatsappView(runtime: WhatsappRuntime) {
  return {
    mode: runtime.mode,
    phoneNumberId: runtime.phoneNumberId,
    businessAccountId: runtime.businessAccountId,
    appId: runtime.appId,
    displayNumber: runtime.displayNumber,
    verifyToken: runtime.verifyToken,
    accessTokenSet: Boolean(runtime.accessToken),
    appSecretSet: Boolean(runtime.appSecret),
    source: runtime.source,
    webhookPath: "/api/webhooks/whatsapp",
  };
}
