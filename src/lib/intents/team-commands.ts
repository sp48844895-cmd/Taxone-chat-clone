export type InviteCommand = { role: "STAFF" | "ACCOUNTANT" };

/** "invite staff", "team code accountant", "staff jodo": the owner asking for a join code. */
export function parseInviteCommand(text: string): InviteCommand | null {
  const trimmed = text.trim().toLowerCase();
  const match =
    trimmed.match(/^(?:invite|team\s+code|join\s+code|add\s+team)\s+(staff|accountant|ca)$/) ??
    trimmed.match(/^(staff|accountant|ca)\s+(?:jodo|invite|add\s+karo|code)$/);
  if (!match) return null;
  return { role: match[1] === "staff" ? "STAFF" : "ACCOUNTANT" };
}

/** "join 48213907": a new number redeeming a code. Returns the digits. */
export function parseJoinCommand(text: string): string | null {
  const match = text.trim().match(/^(?:join|link|jodo)\s+(\d{8})$/i);
  return match ? match[1]! : null;
}
