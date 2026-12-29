export type InboundMedia = {
  id: string;
  mime: string | null;
  filename: string | null;
  sha256: string | null;
};

export type InboundContent =
  | { kind: "text"; body: string; /** WhatsApp button id when body is the visible title */ buttonPayload?: string }
  | { kind: "image"; body: string; media: InboundMedia }
  | { kind: "document"; body: string; media: InboundMedia }
  | { kind: "audio"; body: string; media: InboundMedia }
  | { kind: "video"; body: string; media: InboundMedia }
  | { kind: "sticker"; body: string; media: InboundMedia };

export type InboundMessage = {
  waMessageId: string;
  from: string;
  profileName: string | null;
  timestamp: Date;
  content: InboundContent;
};

export type StatusUpdate = {
  waMessageId: string;
  status: "SENT" | "DELIVERED" | "READ" | "FAILED";
  error: string | null;
  recipient: string | null;
};

export type ParsedWebhook = {
  messages: InboundMessage[];
  statuses: StatusUpdate[];
};

const STATUS_LADDER = ["QUEUED", "SENT", "DELIVERED", "READ"] as const;

export function shouldApplyStatus(current: string, next: string): boolean {
  if (current === next || current === "READ" || current === "MOCK" || current === "RECEIVED") {
    return false;
  }
  if (next === "FAILED") {
    return current !== "FAILED";
  }
  if (current === "FAILED") {
    return next === "SENT" || next === "DELIVERED" || next === "READ";
  }
  const currentIndex = STATUS_LADDER.indexOf(current as (typeof STATUS_LADDER)[number]);
  const nextIndex = STATUS_LADDER.indexOf(next as (typeof STATUS_LADDER)[number]);
  if (currentIndex === -1 || nextIndex === -1) {
    return false;
  }
  return nextIndex > currentIndex;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseTimestamp(value: unknown): Date {
  const seconds = typeof value === "string" || typeof value === "number" ? Number(value) : Number.NaN;
  if (!Number.isFinite(seconds) || seconds <= 0) {
    return new Date();
  }
  return new Date(seconds * 1000);
}

function contactNames(contacts: unknown): Map<string, string> {
  const names = new Map<string, string>();
  if (!Array.isArray(contacts)) {
    return names;
  }
  for (const contact of contacts) {
    if (!isRecord(contact) || typeof contact.wa_id !== "string") {
      continue;
    }
    const profile = isRecord(contact.profile) ? contact.profile : null;
    const name = profile && typeof profile.name === "string" ? profile.name.trim() : "";
    if (name) {
      names.set(contact.wa_id, name);
    }
  }
  return names;
}

function readMedia(value: unknown): InboundMedia | null {
  if (!isRecord(value) || typeof value.id !== "string" || value.id.length === 0) {
    return null;
  }
  return {
    id: value.id,
    mime: typeof value.mime_type === "string" ? value.mime_type : null,
    filename: typeof value.filename === "string" ? value.filename : null,
    sha256: typeof value.sha256 === "string" ? value.sha256 : null,
  };
}

const MACHINE_BUTTON_ID =
  /^(btn_|hsn_|opt_|save_stock|edit_stock|cancel_stock|confirm_|cancel_|why_|send_pdf|edit_|skip_|change_|enter_|no_gst)/;

/** WhatsApp interactive id when it is a machine payload, never the visible title. */
export function interactiveButtonPayload(id: string, title: string): string | undefined {
  const buttonId = id.trim();
  const label = title.trim();
  if (!buttonId) return undefined;
  if (label && buttonId === label) return undefined;
  if (!MACHINE_BUTTON_ID.test(buttonId)) return undefined;
  if (buttonId.includes(":") || /^(btn_|hsn_|opt_)/.test(buttonId)) return buttonId;
  return undefined;
}

function captionOf(value: unknown): string {
  if (!isRecord(value) || typeof value.caption !== "string") {
    return "";
  }
  return value.caption.trim();
}

function mediaContent(
  kind: "image" | "document" | "audio" | "video" | "sticker",
  raw: unknown,
  fallback: string,
): InboundContent | null {
  const media = readMedia(raw);
  if (!media) {
    return null;
  }
  const caption = captionOf(raw);
  const body = caption || media.filename || fallback;
  switch (kind) {
    case "image":
      return { kind: "image", body, media };
    case "document":
      return { kind: "document", body, media };
    case "audio":
      return { kind: "audio", body, media };
    case "video":
      return { kind: "video", body, media };
    case "sticker":
      return { kind: "sticker", body, media };
    default: {
      const exhaustive: never = kind;
      return exhaustive;
    }
  }
}

function parseContent(message: Record<string, unknown>): InboundContent | null {
  const type = typeof message.type === "string" ? message.type : "";
  switch (type) {
    case "text": {
      const text = isRecord(message.text) ? message.text : null;
      const body = text && typeof text.body === "string" ? text.body.trim() : "";
      if (!body) {
        return null;
      }
      return { kind: "text", body };
    }
    case "image":
      return mediaContent("image", message.image, "Image");
    case "document":
      return mediaContent("document", message.document, "Document");
    case "audio":
      return mediaContent("audio", message.audio, "Audio");
    case "video":
      return mediaContent("video", message.video, "Video");
    case "sticker":
      return mediaContent("sticker", message.sticker, "Sticker");
    case "button": {
      const button = isRecord(message.button) ? message.button : null;
      const body = button && typeof button.text === "string" ? button.text.trim() : "";
      const payloadRaw = button && typeof button.payload === "string" ? button.payload.trim() : "";
      const buttonPayload = interactiveButtonPayload(payloadRaw, body);
      return body || buttonPayload ? { kind: "text", body: body || payloadRaw, buttonPayload } : null;
    }
    case "interactive": {
      const interactive = isRecord(message.interactive) ? message.interactive : null;
      const reply = interactive && isRecord(interactive.button_reply) ? interactive.button_reply : interactive && isRecord(interactive.list_reply) ? interactive.list_reply : null;
      const id = reply && typeof reply.id === "string" ? reply.id.trim() : "";
      const title = reply && typeof reply.title === "string" ? reply.title.trim() : "";
      const display = title || id || "Interactive reply";
      const buttonPayload = interactiveButtonPayload(id, title);
      return { kind: "text", body: display, buttonPayload };
    }
    case "location":
      return { kind: "text", body: "Location shared" };
    case "contacts":
      return { kind: "text", body: "Contact card shared" };
    case "reaction": {
      const reaction = isRecord(message.reaction) ? message.reaction : null;
      const emoji = reaction && typeof reaction.emoji === "string" ? reaction.emoji : "";
      return { kind: "text", body: emoji ? `Reaction ${emoji}` : "Reaction" };
    }
    default:
      return type ? { kind: "text", body: `WhatsApp ${type} message` } : null;
  }
}

function parseMessage(message: unknown, names: Map<string, string>): InboundMessage | null {
  if (!isRecord(message) || typeof message.from !== "string" || typeof message.id !== "string") {
    return null;
  }
  const content = parseContent(message);
  if (!content) {
    return null;
  }
  return {
    waMessageId: message.id,
    from: message.from.replace(/\D/g, ""),
    profileName: names.get(message.from) ?? null,
    timestamp: parseTimestamp(message.timestamp),
    content,
  };
}

function parseStatus(status: unknown): StatusUpdate | null {
  if (!isRecord(status) || typeof status.id !== "string" || typeof status.status !== "string") {
    return null;
  }
  const next = mapStatus(status.status);
  if (!next) {
    return null;
  }
  let error: string | null = null;
  if (Array.isArray(status.errors) && isRecord(status.errors[0])) {
    const first = status.errors[0];
    if (typeof first.title === "string" && first.title.trim()) {
      error = first.title.trim();
    } else if (typeof first.message === "string" && first.message.trim()) {
      error = first.message.trim();
    } else if (next === "FAILED") {
      error = "Delivery failed";
    }
  }
  return {
    waMessageId: status.id,
    status: next,
    error,
    recipient: typeof status.recipient_id === "string" ? status.recipient_id : null,
  };
}

function mapStatus(status: string): StatusUpdate["status"] | null {
  switch (status) {
    case "sent":
      return "SENT";
    case "delivered":
      return "DELIVERED";
    case "read":
      return "READ";
    case "failed":
      return "FAILED";
    default:
      return null;
  }
}

export function parseWebhook(payload: unknown): ParsedWebhook {
  const messages: InboundMessage[] = [];
  const statuses: StatusUpdate[] = [];
  if (!isRecord(payload) || payload.object !== "whatsapp_business_account") {
    return { messages, statuses };
  }
  const entries = Array.isArray(payload.entry) ? payload.entry : [];
  for (const entry of entries) {
    if (!isRecord(entry) || !Array.isArray(entry.changes)) {
      continue;
    }
    for (const change of entry.changes) {
      if (!isRecord(change) || !isRecord(change.value)) {
        continue;
      }
      const names = contactNames(change.value.contacts);
      if (Array.isArray(change.value.messages)) {
        for (const message of change.value.messages) {
          const parsed = parseMessage(message, names);
          if (parsed) {
            messages.push(parsed);
          }
        }
      }
      if (Array.isArray(change.value.statuses)) {
        for (const status of change.value.statuses) {
          const parsed = parseStatus(status);
          if (parsed) {
            statuses.push(parsed);
          }
        }
      }
    }
  }
  return { messages, statuses };
}
