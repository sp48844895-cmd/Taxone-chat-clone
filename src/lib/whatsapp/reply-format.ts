import { BOT_BUTTON_FOOTER } from "@/lib/whatsapp/bot-messages";
import type { QuickReplyButton } from "@/lib/whatsapp/send";

/** Full text stored in the desk thread (footer + button labels are not sent as separate WhatsApp body). */
export function formatInteractiveThreadBody(
  body: string,
  buttons: QuickReplyButton[],
  footer: string | undefined = BOT_BUTTON_FOOTER,
): string {
  const lines = [body.trim()];
  if (buttons.length > 0) {
    lines.push("", "*Options (button dabayein):*");
    for (const btn of buttons.slice(0, 3)) {
      lines.push("• " + btn.title);
      const id = btn.id.trim();
      if (id && id !== btn.title.trim()) lines.push(id);
    }
  }
  if (footer?.trim()) {
    lines.push("", "_" + footer.trim() + "_");
  }
  return lines.join("\n");
}
