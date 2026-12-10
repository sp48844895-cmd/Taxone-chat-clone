import type { MessageStatus, MessageType, Role, TemplateFill, TemplateParam } from "@/lib/types";

export function initials(name: string): string {
  const parts = name.split(/\s+/).filter(Boolean);
  if (parts.length === 0) {
    return "?";
  }
  const first = parts[0] ?? "";
  if (parts.length === 1) {
    return first.slice(0, 2).toUpperCase();
  }
  const last = parts[parts.length - 1] ?? "";
  return `${first.slice(0, 1)}${last.slice(0, 1)}`.toUpperCase();
}

export function roleLabel(role: Role): string {
  switch (role) {
    case "SUPER_ADMIN":
      return "Super admin";
    case "ADMIN":
      return "Admin";
    case "STAFF":
      return "Staff";
    case "CLIENT":
      return "Client";
    default: {
      const exhaustive: never = role;
      return exhaustive;
    }
  }
}

export function formatMessageTime(iso: string): string {
  return new Date(iso).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
}

export function formatListTime(iso: string | null): string {
  if (!iso) {
    return "";
  }
  const date = new Date(iso);
  const today = new Date();
  if (date.toDateString() === today.toDateString()) {
    return formatMessageTime(iso);
  }
  const yesterday = new Date(today);
  yesterday.setDate(today.getDate() - 1);
  if (date.toDateString() === yesterday.toDateString()) {
    return "Yesterday";
  }
  return date.toLocaleDateString(undefined, { day: "numeric", month: "short" });
}

export function formatDayLabel(iso: string): string {
  const date = new Date(iso);
  const today = new Date();
  if (date.toDateString() === today.toDateString()) {
    return "Today";
  }
  const yesterday = new Date(today);
  yesterday.setDate(today.getDate() - 1);
  if (date.toDateString() === yesterday.toDateString()) {
    return "Yesterday";
  }
  return date.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
}

export function statusLabel(status: MessageStatus): string | null {
  switch (status) {
    case "MOCK":
      return "Mock";
    case "QUEUED":
      return "Sending";
    case "SENT":
      return "Sent";
    case "DELIVERED":
      return "Delivered";
    case "READ":
      return "Read";
    case "FAILED":
      return "Failed";
    case "RECEIVED":
      return null;
    default: {
      const exhaustive: never = status;
      return exhaustive;
    }
  }
}

export function typeLabel(type: MessageType): string {
  switch (type) {
    case "TEXT":
      return "Message";
    case "TEMPLATE":
      return "Template";
    case "IMAGE":
      return "Image";
    case "DOCUMENT":
      return "Document";
    case "AUDIO":
      return "Audio";
    case "VIDEO":
      return "Video";
    case "STICKER":
      return "Sticker";
    default: {
      const exhaustive: never = type;
      return exhaustive;
    }
  }
}

export function defaultTemplateValues(
  params: TemplateParam[],
  clientName: string,
  staffName: string,
  workspaceName: string,
): Record<string, string> {
  const values: Record<string, string> = {};
  for (const param of params) {
    values[param.key] = fillValue(param.fill, clientName, staffName, workspaceName);
  }
  return values;
}

function fillValue(fill: TemplateFill, clientName: string, staffName: string, workspaceName: string): string {
  switch (fill) {
    case "client":
      return clientName;
    case "staff":
      return staffName;
    case "workspace":
      return workspaceName;
    case "manual":
      return "";
    default: {
      const exhaustive: never = fill;
      return exhaustive;
    }
  }
}
