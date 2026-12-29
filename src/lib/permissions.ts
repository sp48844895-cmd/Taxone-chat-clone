/**
 * One permission list for the whole product.
 *
 * The web desk has its roles (SUPER_ADMIN, ADMIN, STAFF, CLIENT) and WhatsApp
 * numbers have theirs (OWNER, ACCOUNTANT, STAFF). Both map onto the same
 * permissions here, so "who may approve an entry" has one answer whichever
 * door the person came in through.
 */

export type Permission =
  | "books.read"
  | "reports.financial"
  | "entry.draft"
  | "entry.post"
  | "entry.post.high_value"
  | "entry.reverse"
  | "entry.approve"
  | "stock.read"
  | "media.upload"
  | "settings.guards"
  | "settings.period_lock"
  | "settings.kill_switch"
  | "team.manage";

export type WebRole = "SUPER_ADMIN" | "ADMIN" | "STAFF" | "CLIENT";
export type WhatsAppRoleName = "OWNER" | "ACCOUNTANT" | "STAFF";
export type Actor = { via: "web"; role: WebRole } | { via: "whatsapp"; role: WhatsAppRoleName };

const ALL: Permission[] = [
  "books.read",
  "reports.financial",
  "entry.draft",
  "entry.post",
  "entry.post.high_value",
  "entry.reverse",
  "entry.approve",
  "stock.read",
  "media.upload",
  "settings.guards",
  "settings.period_lock",
  "settings.kill_switch",
  "team.manage",
];

const ACCOUNTANT: Permission[] = ALL.filter((permission) => !["settings.kill_switch", "team.manage", "settings.guards"].includes(permission));
const STAFF: Permission[] = ["entry.draft", "entry.post", "stock.read", "media.upload"];

const WEB: Record<WebRole, Permission[]> = {
  SUPER_ADMIN: ALL,
  ADMIN: ALL,
  // Firm staff work the books of the clients assigned to them.
  STAFF: ACCOUNTANT,
  CLIENT: ["books.read", "stock.read"],
};

const WHATSAPP: Record<WhatsAppRoleName, Permission[]> = {
  OWNER: ALL,
  ACCOUNTANT,
  STAFF,
};

export function permissionsOf(actor: Actor): Permission[] {
  return actor.via === "web" ? WEB[actor.role] : WHATSAPP[actor.role];
}

export function can(actor: Actor, permission: Permission): boolean {
  return permissionsOf(actor).includes(permission);
}
