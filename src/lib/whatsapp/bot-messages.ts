/** Shared WhatsApp bot copy — one consistent Hinglish + markdown style across flows. */

export function botHeading(emoji: string, title: string): string {
  return emoji + " *" + title + "*";
}

/** Join non-empty sections with a blank line (readable on WhatsApp and Inbox). */
export function botMessage(...sections: Array<string | null | undefined>): string {
  return sections
    .map((s) => (s ?? "").trim())
    .filter(Boolean)
    .join("\n\n");
}

export function botField(label: string, value: string): string {
  return label + ": " + value;
}

export function botBullets(title: string | null, items: string[]): string {
  const body = items.map((item) => "• " + item).join("\n");
  return title ? title + "\n" + body : body;
}

/** Shown under drafts that wait for haan / cancel (stock, money, vouchers). */
export const BOT_SAVE_PROMPT = botMessage(
  "*✅ Save:* haan likhiye",
  "*❌ Cancel:* cancel likhiye",
  "_✏️ Badalne ke liye seedha likhiye (amount · party · date · category…)_",
);

export const BOT_BUTTON_FOOTER = "Button dabayein ya option likhiye";

export const BOT_CONFIRM_ACTIONS = botMessage(
  "*✅ Save karne ke liye haan likhiye.*",
  "*❌ Chhodna ho to cancel likhiye.*",
  "_✏️ Badalne ke liye seedha likhiye — jaise _cash_ · _party Ramesh_ · _date 12-12-2026__",
);

export function botSaved(title: string, lines: string[], hint?: string): string {
  return botMessage(
    "✅ *" + title + "*",
    lines.join("\n"),
    hint ?? "_PDF: 'pdf bhejo' · Galat entry: undo / last entry amount 450_",
  );
}

export function botCancelled(soft = false): string {
  return soft
    ? "Theek hai, chalti entry cancel kar di. Kuch save nahi hua."
    : "❌ *Cancel* — kuch save nahi hua. Naya message bhej sakte hain.";
}

export const BOT_GREETING = botMessage(
  botHeading("👋", "Namaste! Main aapka Practiq / TaxOne assistant hoon"),
  botBullets("Aise bhej sakte hain:", [
    "*Entry:* Ramesh se 5000 cash mila · Suresh ko sale 10k",
    "*Kharcha:* petrol 500 · chai 50",
    "*Stock:* stock cement · item add Maggi 14 rs",
    "*Hisab:* cash balance · receivables · aaj ka summary",
    "*Bill:* photo / PDF bhejiye",
  ]),
  "_Poori list ke liye *help* likhiye._",
);

export const BOT_HELP_INTRO = botHeading("📘", "Madad — entries & reports");

export const BOT_UNSURE = botMessage(
  "🤔 *Abhi kuch save nahi kiya* — thoda aur clear likhiye.",
  botBullets("Try karein:", [
    "*Entry:* Ramesh se 5000 cash mila",
    "*Kharcha:* petrol 500",
    "*Stock:* item add Cement 250 rs 100 bag",
    "*Report:* cash kitna hai",
  ]),
  "_*help* = saare examples_",
);