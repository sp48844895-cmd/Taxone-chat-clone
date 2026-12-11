export type Role = "SUPER_ADMIN" | "ADMIN" | "STAFF" | "CLIENT";

export type MessageDirection = "INBOUND" | "OUTBOUND";

export type MessageType =
  | "TEXT"
  | "TEMPLATE"
  | "IMAGE"
  | "DOCUMENT"
  | "AUDIO"
  | "VIDEO"
  | "STICKER";

export type MessageStatus =
  | "RECEIVED"
  | "QUEUED"
  | "SENT"
  | "DELIVERED"
  | "READ"
  | "FAILED"
  | "MOCK";

export type TemplateFill = "client" | "staff" | "workspace" | "manual";

export type TemplateParam = {
  key: string;
  label: string;
  fill: TemplateFill;
  placeholder?: string;
};

export type MessagePreview = {
  body: string;
  direction: MessageDirection;
  type: MessageType;
  authorName: string | null;
  createdAt: string;
};

export type ClientView = {
  id: string;
  name: string;
  phone: string;
  phoneDisplay: string;
  gstin: string | null;
  notes: string;
  unreadCount: number;
  tallyMode: "AUTO" | "REVIEW";
  tallyConfidence: number;
  summaryLanguage: "HINGLISH" | "HINDI" | "ENGLISH";
  lastMessageAt: string | null;
  preview: MessagePreview | null;
  assignees: { id: string; name: string }[];
};

export type MessageAuthor = {
  id: string;
  name: string;
  role: Role;
};

export type MediaMeta = {
  id: string;
  mime: string | null;
  filename: string | null;
  sha256: string | null;
  stored: boolean;
};

export type MessageView = {
  id: string;
  clientId: string;
  direction: MessageDirection;
  type: MessageType;
  body: string;
  templateName: string | null;
  status: MessageStatus;
  error: string | null;
  media: MediaMeta | null;
  author: MessageAuthor | null;
  createdAt: string;
};

export type TemplateView = {
  id: string;
  name: string;
  language: string;
  category: string;
  body: string;
  params: TemplateParam[];
  status: string;
};

export type TeamMember = {
  id: string;
  name: string;
  email: string;
  role: Role;
};

export type WhatsappStatus = {
  mode: "mock" | "live";
  apiVersion: string;
  phoneNumberId: string | null;
  businessAccountId: string | null;
  tokenConfigured: boolean;
  verifyTokenConfigured: boolean;
  appSecretConfigured: boolean;
  workspaceSlug: string | null;
};

export type SessionView = {
  user: {
    id: string;
    name: string;
    email: string;
    role: Role;
  };
  workspace: {
    id: string;
    name: string;
    slug: string;
    /** True for a customer's own account (their WhatsApp number owns it). */
    customer?: boolean;
  };
  whatsapp: WhatsappStatus;
};
