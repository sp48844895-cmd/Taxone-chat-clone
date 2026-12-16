/** Reading a customer's reply to (quote of) an earlier bot message. */

export type QuotedAction =
  | { kind: "delete" }
  | { kind: "amount"; amount: number }
  | { kind: "answer" };

const DELETE = /^\s*(?:(?:ye|yeh|is|isko|ise|iss|this|it)\s+)?(?:entry\s+)?(?:ko\s+)?(?:delete|remove|hatao|hata\s*do|hata\s*dijiye|mitao|mita\s*do|undo|cancel)(?:\s+(?:karo|kar\s*do|kar\s*dijiye|kardo|this|it|ye|entry|kar\s*dena))?[\s.!]*$/i;

/** "delete", "hata do", "isko delete karo". */
export function isDeleteReply(text: string): boolean {
  return DELETE.test(text);
}

const NUM = "(\\d[\\d,]*(?:\\.\\d+)?)\\s*(k|hazar|hazaar|thousand|lac|lakh|l)?";

function toNumber(digits: string, unit: string | undefined): number | null {
  const base = Number(digits.replace(/,/g, ""));
  if (!Number.isFinite(base) || base <= 0) return null;
  const u = (unit ?? "").toLowerCase();
  const factor = u === "k" || u.startsWith("haz") || u === "thousand" ? 1000 : u === "lac" || u === "lakh" || u === "l" ? 100000 : 1;
  return Math.round(base * factor * 100) / 100;
}

/** "amount 500 karo", "amount 500", "500 karo", "nahi 500 tha", "rs 1,200". Null when the reply is not an amount change. */
export function amountChange(text: string): number | null {
  const value = text.trim();
  const named = value.match(new RegExp("^(?:amount|amt|rakam)\\s*(?:is|hai|:|-|=|ko|to)?\\s*(?:rs\\.?|₹)?\\s*" + NUM + "\\s*(?:rs|rupaye|rupees)?\\s*(?:karo|kar\\s*do|kar\\s*dijiye|kardo|hai|tha|rakho)?\\s*[.!]*$", "i"));
  if (named?.[1]) return toNumber(named[1], named[2]);
  const bare = value.match(new RegExp("^(?:nahi|nahin|nhi|not)?\\s*(?:rs\\.?|₹)?\\s*" + NUM + "\\s*(?:rs|rupaye|rupees)?\\s*(?:karo|kar\\s*do|kar\\s*dijiye|kardo|hai|tha|thi|rakho)?\\s*[.!]*$", "i"));
  if (bare?.[1] && /karo|rs|₹|kar\s*do|kardo|hai|tha|thi|rakho|nahi|nahin|nhi|not|amount/i.test(value)) return toNumber(bare[1], bare[2]);
  return null;
}

export function readQuotedAction(text: string): QuotedAction {
  if (isDeleteReply(text)) return { kind: "delete" };
  const amount = amountChange(text);
  if (amount) return { kind: "amount", amount };
  return { kind: "answer" };
}
