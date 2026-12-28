import type { Role } from "@/lib/types";

/**
 * Decides which Easy Tally API calls the Practiq proxy may forward.
 *
 * Easy Tally was written as a single-user desktop app: its API trusts every
 * caller and includes routes that launch scripts, open folders and write
 * backups to any path. Those must never be reachable from the web.
 */

/** Upstream routes that act on the server machine itself. Never forwarded. */
const BLOCKED_PREFIXES = ["control-panel", "backup-folder", "backups", "check-update"];

/** Whole-dataset routes. Forwarded for firm admins only. */
const ADMIN_PREFIXES = ["export", "import"];

export type EasyTallyDecision = { allowed: true; path: string } | { allowed: false; status: 400 | 401 | 403; error: string };

export function decideEasyTallyRequest(role: Role | null, segments: string[]): EasyTallyDecision {
  if (!role) {
    return { allowed: false, status: 401, error: "Sign in required." };
  }
  if (role === "CLIENT") {
    return { allowed: false, status: 403, error: "Billing is not available on a client login." };
  }
  for (const segment of segments) {
    if (!segment || segment === "." || segment === ".." || /[\\/\u0000-\u001f]/.test(segment)) {
      return { allowed: false, status: 400, error: "Invalid path." };
    }
  }
  const head = (segments[0] ?? "").toLowerCase();
  if (BLOCKED_PREFIXES.includes(head)) {
    return { allowed: false, status: 403, error: "This action is not available here." };
  }
  if (ADMIN_PREFIXES.includes(head) && role !== "ADMIN" && role !== "SUPER_ADMIN") {
    return { allowed: false, status: 403, error: "Only an admin can do that." };
  }
  return { allowed: true, path: segments.map((segment) => encodeURIComponent(segment)).join("/") };
}
