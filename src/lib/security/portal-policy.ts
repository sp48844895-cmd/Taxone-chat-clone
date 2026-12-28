import type { Role } from "@/lib/types";

export type MembershipRef = { role: Role; workspaceId: string; clientId: string | null };

/**
 * A portal invite for (workspace, client) may set the password of an existing
 * user only when every membership that user holds is the CLIENT login for
 * that same client. Any other membership means the account belongs to someone
 * the inviting firm does not control.
 */
export function canAcceptPortalInvite(memberships: MembershipRef[], invite: { workspaceId: string; clientId: string }): boolean {
  return memberships.every(
    (membership) => membership.role === "CLIENT" && membership.workspaceId === invite.workspaceId && membership.clientId === invite.clientId,
  );
}

const TOKEN_LINK = /([?&]token=)[A-Za-z0-9_-]{8,}/g;

/** Hides one-time links in stored mail so reading the mail log cannot be used to sign in as the recipient. */
export function redactMailBody(body: string): string {
  return body.replace(TOKEN_LINK, "$1[hidden]");
}
