import "server-only";

import { randomUUID } from "crypto";

export type WhatsappMode = "mock" | "live";

export function whatsappMode(): WhatsappMode {
  return process.env.WHATSAPP_MODE?.trim().toLowerCase() === "live" ? "live" : "mock";
}

export function graphApiVersion(): string {
  return process.env.WHATSAPP_API_VERSION?.trim() || "v26.0";
}

function maskId(value: string | undefined): string | null {
  const trimmed = value?.trim();
  if (!trimmed) {
    return null;
  }
  if (trimmed.length <= 4) {
    return "••••";
  }
  return `••••${trimmed.slice(-4)}`;
}

export function whatsappStatus() {
  return {
    mode: whatsappMode(),
    apiVersion: graphApiVersion(),
    phoneNumberId: maskId(process.env.WHATSAPP_PHONE_NUMBER_ID),
    businessAccountId: maskId(process.env.WHATSAPP_BUSINESS_ACCOUNT_ID),
    tokenConfigured: Boolean(process.env.WHATSAPP_TOKEN?.trim()),
    verifyTokenConfigured: Boolean(process.env.WHATSAPP_VERIFY_TOKEN?.trim()),
    appSecretConfigured: Boolean(process.env.WHATSAPP_APP_SECRET?.trim()),
    workspaceSlug: process.env.WHATSAPP_WORKSPACE_SLUG?.trim() || null,
  };
}

export class WhatsAppApiError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WhatsAppApiError";
  }
}

type GraphPayload = Record<string, unknown>;

export async function deliverText(to: string, body: string): Promise<{ waMessageId: string; status: "MOCK" | "SENT" }> {
  if (whatsappMode() === "mock") {
    return { waMessageId: `wamid.mock.${randomUUID()}`, status: "MOCK" };
  }
  const waMessageId = await postToCloud({
    messaging_product: "whatsapp",
    recipient_type: "individual",
    to,
    type: "text",
    text: { preview_url: false, body },
  });
  return { waMessageId, status: "SENT" };
}

export async function deliverTemplate(
  to: string,
  name: string,
  language: string,
  parameters: string[],
): Promise<{ waMessageId: string; status: "MOCK" | "SENT" }> {
  if (whatsappMode() === "mock") {
    return { waMessageId: `wamid.mock.${randomUUID()}`, status: "MOCK" };
  }
  const template: GraphPayload = {
    name,
    language: { code: language },
  };
  if (parameters.length > 0) {
    template.components = [
      {
        type: "body",
        parameters: parameters.map((text) => ({ type: "text", text })),
      },
    ];
  }
  const waMessageId = await postToCloud({
    messaging_product: "whatsapp",
    recipient_type: "individual",
    to,
    type: "template",
    template,
  });
  return { waMessageId, status: "SENT" };
}

async function postToCloud(payload: GraphPayload): Promise<string> {
  const token = process.env.WHATSAPP_TOKEN?.trim();
  const phoneNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID?.trim();
  if (!token || !phoneNumberId) {
    throw new WhatsAppApiError(
      "Live mode needs WHATSAPP_TOKEN and WHATSAPP_PHONE_NUMBER_ID. Switch WHATSAPP_MODE=mock to work locally.",
    );
  }
  const url = `https://graph.facebook.com/${graphApiVersion()}/${phoneNumberId}/messages`;
  let response: Response;
  try {
    response = await fetch(url, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(payload),
    });
  } catch {
    throw new WhatsAppApiError("Could not reach the WhatsApp Cloud API.");
  }
  const json = (await response.json().catch(() => null)) as {
    messages?: { id?: string }[];
    error?: { message?: string; error_user_msg?: string };
  } | null;
  if (!response.ok) {
    const message =
      json?.error?.error_user_msg || json?.error?.message || `WhatsApp Cloud API returned ${response.status}.`;
    throw new WhatsAppApiError(message);
  }
  const id = json?.messages?.[0]?.id;
  if (!id) {
    throw new WhatsAppApiError("WhatsApp Cloud API accepted the call but did not return a message id.");
  }
  return id;
}
