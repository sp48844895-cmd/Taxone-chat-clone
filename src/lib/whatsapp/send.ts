import "server-only";

import { randomUUID } from "crypto";

import { loadWhatsappRuntime } from "@/server/wa-runtime";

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
  if ((await loadWhatsappRuntime()).mode === "mock") {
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


export type QuickReplyButton = { id: string; title: string };

export async function deliverInteractiveButtons(
  to: string,
  body: string,
  buttons: QuickReplyButton[],
  footer?: string,
): Promise<{ waMessageId: string; status: "MOCK" | "SENT" }> {
  if ((await loadWhatsappRuntime()).mode === "mock") {
    return { waMessageId: "wamid.mock." + randomUUID(), status: "MOCK" };
  }
  const cleanButtons = buttons
    .filter((b) => b.id.trim() && b.title.trim())
    .slice(0, 3)
    .map((b) => ({
      type: "reply",
      reply: { id: b.id.trim().slice(0, 256), title: b.title.trim().slice(0, 20) },
    }));
  if (!cleanButtons.length) {
    return deliverText(to, body);
  }
  try {
    const interactive: GraphPayload = {
      type: "button",
      body: { text: body.slice(0, 1024) },
      action: { buttons: cleanButtons },
    };
    if (footer?.trim()) {
      interactive.footer = { text: footer.trim().slice(0, 60) };
    }
    const waMessageId = await postToCloud({
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to,
      type: "interactive",
      interactive,
    });
    return { waMessageId, status: "SENT" };
  } catch {
    return deliverText(to, body);
  }
}

export async function deliverDocument(
  to: string,
  filename: string,
  caption: string,
  bytes: Buffer,
): Promise<{ waMessageId: string; status: "MOCK" | "SENT"; mediaId: string }> {
  if ((await loadWhatsappRuntime()).mode === "mock") {
    return { waMessageId: `wamid.mock.${randomUUID()}`, status: "MOCK", mediaId: `mock-media.${randomUUID()}` };
  }
  const mediaId = await uploadMedia(filename, bytes);
  const waMessageId = await postToCloud({
    messaging_product: "whatsapp",
    recipient_type: "individual",
    to,
    type: "document",
    document: { id: mediaId, filename, caption: caption.slice(0, 1024) },
  });
  return { waMessageId, status: "SENT", mediaId };
}

export async function deliverTemplate(
  to: string,
  name: string,
  language: string,
  parameters: string[],
  document?: { id: string; filename: string },
): Promise<{ waMessageId: string; status: "MOCK" | "SENT" }> {
  if ((await loadWhatsappRuntime()).mode === "mock") {
    return { waMessageId: `wamid.mock.${randomUUID()}`, status: "MOCK" };
  }
  const template: GraphPayload = {
    name,
    language: { code: language },
  };
  const components: GraphPayload[] = [];
  if (document) {
    components.push({
      type: "header",
      parameters: [{ type: "document", document: { id: document.id, filename: document.filename } }],
    });
  }
  if (parameters.length > 0) {
    components.push({
      type: "body",
      parameters: parameters.map((text) => ({ type: "text", text })),
    });
  }
  if (components.length > 0) {
    template.components = components;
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

export async function uploadPdf(filename: string, bytes: Buffer): Promise<string> {
  if ((await loadWhatsappRuntime()).mode === "mock") {
    return `mock-media.${randomUUID()}`;
  }
  return uploadMedia(filename, bytes);
}

async function uploadMedia(filename: string, bytes: Buffer): Promise<string> {
  const runtime = await loadWhatsappRuntime();
  const token = runtime.accessToken;
  const phoneNumberId = runtime.phoneNumberId;
  if (!token || !phoneNumberId) {
    throw new WhatsAppApiError(
      "Live mode needs an access token and phone number id. Add them in WhatsApp settings, or switch the mode to mock.",
    );
  }
  const form = new FormData();
  form.set("messaging_product", "whatsapp");
  form.set("type", "application/pdf");
  form.set("file", new Blob([new Uint8Array(bytes)], { type: "application/pdf" }), filename);
  const url = `https://graph.facebook.com/${graphApiVersion()}/${phoneNumberId}/media`;
  let response: Response;
  try {
    response = await fetch(url, { method: "POST", headers: { authorization: `Bearer ${token}` }, body: form });
  } catch {
    throw new WhatsAppApiError("Could not upload the voucher PDF to WhatsApp.");
  }
  const json = (await response.json().catch(() => null)) as { id?: string; error?: { message?: string } } | null;
  if (!response.ok || !json?.id) {
    throw new WhatsAppApiError(json?.error?.message || "WhatsApp did not accept the voucher PDF.");
  }
  return json.id;
}

async function postToCloud(payload: GraphPayload): Promise<string> {
  const runtime = await loadWhatsappRuntime();
  const token = runtime.accessToken;
  const phoneNumberId = runtime.phoneNumberId;
  if (!token || !phoneNumberId) {
    throw new WhatsAppApiError(
      "Live mode needs an access token and phone number id. Add them in WhatsApp settings, or switch the mode to mock.",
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
