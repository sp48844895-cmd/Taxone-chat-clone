import "server-only";

import { prisma } from "@/lib/db";
import { encryptSecret } from "@/lib/secrets";
import { deliverText } from "@/lib/whatsapp/send";
import { ChatError } from "@/server/errors";
import { loadWhatsappRuntime, publicWhatsappView } from "@/server/wa-runtime";

function sessionSecret(): string {
  const secret = process.env.SESSION_SECRET?.trim();
  if (!secret || secret.length < 16) {
    throw new Error("SESSION_SECRET must be set to at least 16 characters.");
  }
  return secret;
}

export async function whatsappSettingsView() {
  return publicWhatsappView(await loadWhatsappRuntime());
}

export async function saveWhatsappSettings(input: {
  mode: "mock" | "live";
  phoneNumberId: string;
  businessAccountId: string;
  appId: string;
  displayNumber: string;
  accessToken: string;
  verifyToken: string;
  appSecret: string;
}) {
  const secret = sessionSecret();
  const current = await prisma.whatsappConfig.findUnique({ where: { id: "default" } });
  const accessTokenEnc = input.accessToken.trim()
    ? encryptSecret(input.accessToken.trim(), secret)
    : current?.accessTokenEnc ?? "";
  const appSecretEnc = input.appSecret.trim()
    ? encryptSecret(input.appSecret.trim(), secret)
    : current?.appSecretEnc ?? "";
  const verifyTokenEnc = input.verifyToken.trim()
    ? encryptSecret(input.verifyToken.trim(), secret)
    : current?.verifyTokenEnc ?? "";
  await prisma.whatsappConfig.upsert({
    where: { id: "default" },
    create: {
      id: "default",
      mode: input.mode,
      phoneNumberId: input.phoneNumberId.trim(),
      businessAccountId: input.businessAccountId.trim(),
      appId: input.appId.trim(),
      displayNumber: input.displayNumber.trim(),
      accessTokenEnc,
      verifyTokenEnc,
      appSecretEnc,
    },
    update: {
      mode: input.mode,
      phoneNumberId: input.phoneNumberId.trim(),
      businessAccountId: input.businessAccountId.trim(),
      appId: input.appId.trim(),
      displayNumber: input.displayNumber.trim(),
      accessTokenEnc,
      verifyTokenEnc,
      appSecretEnc,
    },
  });
  return whatsappSettingsView();
}

export async function sendWhatsappTest(to: string) {
  const phone = to.replace(/\D/g, "");
  if (phone.length < 8) {
    throw new ChatError("Enter the destination number with country code.", 400);
  }
  const runtime = await loadWhatsappRuntime();
  if (runtime.mode === "live" && !runtime.accessToken) {
    throw new ChatError("Save an access token before sending a live test.", 400);
  }
  const result = await deliverText(phone, "Practiq test message. WhatsApp settings are connected.");
  return { status: result.status, id: result.waMessageId };
}
