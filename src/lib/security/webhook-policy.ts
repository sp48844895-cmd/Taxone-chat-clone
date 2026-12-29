export type WebhookGate = { accept: true; verify: boolean } | { accept: false; status: 401 | 503; reason: string };

/**
 * Decides whether an inbound WhatsApp webhook may be processed.
 *
 * A request is only trusted without a signature on a developer machine in
 * mock mode. Everywhere else the Meta app secret must be configured and the
 * signature must match, otherwise anyone who knows the URL could post
 * messages that the bot would turn into accounting entries.
 */
export function gateWebhook(input: { mode: string; hasAppSecret: boolean; production: boolean }): WebhookGate {
  if (input.hasAppSecret) {
    return { accept: true, verify: true };
  }
  if (input.mode !== "live" && !input.production) {
    return { accept: true, verify: false };
  }
  return { accept: false, status: 503, reason: "WhatsApp app secret is not configured; webhook refused." };
}
