import { prisma } from "@/lib/db";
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
export function checkRbacPermission(
  role: WhatsAppRoleValue,
  action: RbacAction,
  context: { amountInr?: number } = {},
): RbacDecision {
  if (role === "OWNER") {
    return { allowed: true };
  }

  if (role === "ACCOUNTANT") {
    if (action === "toggle_kill_switch") {
      return {
        allowed: false,
        reason: "🔒 Sirf Owner hi bot writes pause/resume (kill switch) kar sakte hain.",
      };
    }
    if (action === "manage_roles") {
      return {
        allowed: false,
        reason: "🔒 Sirf Owner hi WhatsApp team roles manage kar sakte hain.",
      };
    }
    return { allowed: true };
  }

  // STAFF
  switch (action) {
    case "check_stock":
    case "draft_entry":
    case "upload_media":
    case "view_own_drafts":
      return { allowed: true };
    case "confirm_entry": {
      const amt = Number(context.amountInr ?? 0);
      if (amt >= STAFF_HIGH_VALUE_THRESHOLD_INR) {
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
    case "reverse_entry":
      return {
        allowed: false,
        reason: "🔒 Entry reverse/undo karne ka access sirf Owner ya Accountant ke paas hai.",
      };
    case "view_pnl_cashflow":
      return {
        allowed: false,
        reason: "🔒 Full P&L aur Cash-Flow summary sirf Owner ya Accountant dekh sakte hain.",
      };
    case "view_reports_gst":
      return {
        allowed: false,
        reason: "🔒 Full GST/ledger reports sirf Owner ya Accountant dekh sakte hain.",
      };
    case "toggle_kill_switch":
    case "toggle_period_lock":
      return {
        allowed: false,
        reason: "🔒 Kill switch aur Period Lock sirf Owner change kar sakte hain.",
      };
    case "manage_roles":
      return {
        allowed: false,
        reason: "🔒 Team roles sirf Owner manage kar sakte hain.",
      };
  }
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
