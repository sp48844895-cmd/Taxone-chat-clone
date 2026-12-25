import type { BalanceStatus, PartyKind } from "@/lib/desk/party-kind";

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
  summaryLanguage: "HINGLISH" | "HINDI" | "ENGLISH";
  lastMessageAt: string | null;
  preview: MessagePreview | null;
  assignees: { id: string; name: string }[];
};

export type UnifiedPartyRow = {
  rowKey: string;
  clientId: string;
  partyId: string;
  ledgerId: string;
  name: string;
  phone: string;
  phoneDisplay: string;
  gstin: string;
  email: string;
  state: string;
  partyKind: PartyKind;
  sales: number;
  purchases: number;
  net: number;
  balanceStatus: BalanceStatus;
  lastActivityAt: string | null;
  isWhatsAppContact: boolean;
  bookName: string;
  unreadCount: number;
  voucherEntries: number;
};

export type ClientProfileParty = {
  id: string;
  name: string;
  gstin: string;
  phone: string;
  email: string;
  state: string;
  sales: number;
  purchases: number;
  payments: number;
  receipts: number;
  net: number;
  entries: number;
  lastDate: string;
  partyKind: PartyKind;
  balanceStatus: BalanceStatus;
  ledgerId: string;
  clientId: string;
};

export type ClientProfileLedgerRow = {
  id: string;
  date: string;
  kind: string;
  number: string;
  debit: number;
  credit: number;
  gst: number;
  balance: number;
  status: string;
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
  /** True when this inbound was a WhatsApp quick-reply button (labels are already in body). */
  buttonReply?: boolean;
  templateName: string | null;
  status: MessageStatus;
  error: string | null;
  media: MediaMeta | null;
  author: MessageAuthor | null;
  createdAt: string;
};

export type ClientProfileView = {
  kind: "contact" | "party";
  desk: ClientView;
  party: ClientProfileParty | null;
  ledger: { rows: ClientProfileLedgerRow[]; closing: number } | null;
  messages: MessageView[];
  relatedParties: UnifiedPartyRow[];
  salesRows?: ClientProfileLedgerRow[];
  purchaseRows?: ClientProfileLedgerRow[];
  paymentRows?: ClientProfileLedgerRow[];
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
