import { prisma } from "@/lib/db";
import { can, type Permission } from "@/lib/permissions";
import { normalizePhone } from "@/lib/phone";

export type WhatsAppRoleValue = "OWNER" | "ACCOUNTANT" | "STAFF";

export type RbacAction =
  | "check_stock"
  | "draft_entry"
  | "upload_media"
  | "view_own_drafts"
  | "confirm_entry"
  | "reverse_entry"
  | "view_pnl_cashflow"
  | "view_reports_gst"
  | "toggle_kill_switch"
  | "toggle_period_lock"
  | "manage_roles";

export const STAFF_HIGH_VALUE_THRESHOLD_INR = 50_000;

export type RbacDecision = {
  allowed: boolean;
  reason?: string;
};

/**
 * Pure deterministic RBAC policy:
 * - STAFF: can check stock, draft sales/purchases/stock-adds, upload bills/voice, view own drafts;
 *   CANNOT confirm high-value entries (>= Rs 50,000), CANNOT run reversal/undo,
 *   CANNOT toggle kill switch or period lock, CANNOT view full P&L/cash-flow summary, CANNOT manage roles.
 * - ACCOUNTANT: can draft & confirm all vouchers, run reversals, view all ledgers/reports/GST/P&L;
 *   CANNOT toggle kill switch or manage roles.
 * - OWNER: full access including kill switch, period lock, and role management.
 */
const ACTION_PERMISSION: Record<RbacAction, Permission> = {
  check_stock: "stock.read",
  draft_entry: "entry.draft",
  upload_media: "media.upload",
  view_own_drafts: "entry.draft",
  confirm_entry: "entry.post",
  reverse_entry: "entry.reverse",
  view_pnl_cashflow: "reports.financial",
  view_reports_gst: "reports.financial",
  toggle_kill_switch: "settings.kill_switch",
  toggle_period_lock: "settings.period_lock",
  manage_roles: "team.manage",
};

const DENIED_REASON: Record<RbacAction, string> = {
  check_stock: "🔒 Is number ko stock dekhne ka access nahi hai.",
  draft_entry: "🔒 Is number ko entry banane ka access nahi hai.",
  upload_media: "🔒 Is number ko file bhejne ka access nahi hai.",
  view_own_drafts: "🔒 Is number ko drafts dekhne ka access nahi hai.",
  confirm_entry: "🔒 Is number ko entry confirm karne ka access nahi hai.",
  reverse_entry: "🔒 Entry reverse/undo karne ka access sirf Owner ya Accountant ke paas hai.",
  view_pnl_cashflow: "🔒 Full P&L aur Cash-Flow summary sirf Owner ya Accountant dekh sakte hain.",
  view_reports_gst: "🔒 Full GST/ledger reports sirf Owner ya Accountant dekh sakte hain.",
  toggle_kill_switch: "🔒 Sirf Owner hi bot writes pause/resume (kill switch) kar sakte hain.",
  toggle_period_lock: "🔒 Kill switch aur Period Lock sirf Owner change kar sakte hain.",
  manage_roles: "🔒 Sirf Owner hi WhatsApp team roles manage kar sakte hain.",
};

/**
 * Answers "may this WhatsApp role do this?" from the shared permission list
 * in src/lib/permissions.ts, the same list the web desk uses.
 */
export function checkRbacPermission(
  role: WhatsAppRoleValue,
  action: RbacAction,
  context: { amountInr?: number } = {},
): RbacDecision {
  const actor = { via: "whatsapp" as const, role };
  if (!can(actor, ACTION_PERMISSION[action])) {
    return { allowed: false, reason: DENIED_REASON[action] };
  }
  if (action === "confirm_entry" && !can(actor, "entry.post.high_value") && Number(context.amountInr ?? 0) >= STAFF_HIGH_VALUE_THRESHOLD_INR) {
    return {
      allowed: false,
      reason:
        "🔒 Staff ₹" +
        STAFF_HIGH_VALUE_THRESHOLD_INR.toLocaleString("en-IN") +
        " ya usse badi entry confirm nahi kar sakte. Draft saved hai — Owner ya Accountant se confirm karwayein.",
    };
  }
  return { allowed: true };
}

export type RoleCommand =
  | { kind: "list_roles" }
  | { kind: "set_role"; phone: string; role: WhatsAppRoleValue };

/** Parses Owner role commands: "role 9876543210 staff|accountant|owner" or "team roles". */
export function parseRoleCommand(text: string): RoleCommand | null {
  const trimmed = text.trim();
  if (/^(?:team\s+roles?|roles?\s+list|whatsapp\s+roles?)$/i.test(trimmed)) {
    return { kind: "list_roles" };
  }
  const m = trimmed.match(/^role\s+(\+?\d[\d\s-]{8,15})\s+(owner|accountant|staff)$/i);
  if (!m) return null;
  const phone = normalizePhone(m[1]!);
  if (!phone) return null;
  const role = m[2]!.toUpperCase() as WhatsAppRoleValue;
  return { kind: "set_role", phone, role };
}

export async function resolveWhatsAppRole(workspaceId: string, phone: string): Promise<WhatsAppRoleValue> {
  const normalized = normalizePhone(phone) ?? phone;
  const ws = await prisma.workspace.findUnique({
    where: { id: workspaceId },
    select: { customerPhone: true },
  });
  if (ws?.customerPhone && normalizePhone(ws.customerPhone) === normalized) {
    return "OWNER";
  }
  const member = await prisma.whatsAppMember.findUnique({
    where: { workspaceId_phone: { workspaceId, phone: normalized } },
    select: { role: true },
  });
  if (member) return member.role;
  return "STAFF";
}

export async function upsertWhatsAppRole(
  workspaceId: string,
  phone: string,
  role: WhatsAppRoleValue,
  name = "",
): Promise<{ phone: string; role: WhatsAppRoleValue }> {
  const normalized = normalizePhone(phone) ?? phone;
  const saved = await prisma.whatsAppMember.upsert({
    where: { workspaceId_phone: { workspaceId, phone: normalized } },
    update: { role, ...(name ? { name } : {}) },
    create: { workspaceId, phone: normalized, role, name },
    select: { phone: true, role: true },
  });
  return saved;
}

export async function listWhatsAppRoles(workspaceId: string): Promise<Array<{ phone: string; role: WhatsAppRoleValue; name: string }>> {
  const [ws, members] = await Promise.all([
    prisma.workspace.findUnique({ where: { id: workspaceId }, select: { customerPhone: true, name: true } }),
    prisma.whatsAppMember.findMany({ where: { workspaceId }, orderBy: { createdAt: "asc" } }),
  ]);
  const out: Array<{ phone: string; role: WhatsAppRoleValue; name: string }> = [];
  if (ws?.customerPhone) {
    out.push({ phone: ws.customerPhone, role: "OWNER", name: ws.name || "Owner" });
  }
  for (const m of members) {
    if (out.some((x) => x.phone === m.phone)) continue;
    out.push({ phone: m.phone, role: m.role, name: m.name || m.phone });
  }
  return out;
}
