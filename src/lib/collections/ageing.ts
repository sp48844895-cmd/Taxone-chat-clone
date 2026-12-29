/**
 * Receivables by age, and who is due a reminder. Whole paise throughout.
 */

export type OpenBill = { number: string; date: string; pendingPaise: number };

export type Buckets = { d0_30: number; d31_60: number; d61_90: number; d90plus: number; totalPaise: number; oldestDate: string; daysOverdue: number };

export function daysBetween(from: string, to: string): number {
  const a = Date.parse(from + "T00:00:00Z");
  const b = Date.parse(to + "T00:00:00Z");
  return Number.isFinite(a) && Number.isFinite(b) ? Math.max(0, Math.round((b - a) / 86_400_000)) : 0;
}

/** Sorts each unpaid bill into its age bucket, by the bill's own date. */
export function ageBuckets(bills: OpenBill[], today: string): Buckets {
  const out: Buckets = { d0_30: 0, d31_60: 0, d61_90: 0, d90plus: 0, totalPaise: 0, oldestDate: "", daysOverdue: 0 };
  for (const bill of bills) {
    if (bill.pendingPaise <= 0) continue;
    const age = daysBetween(bill.date, today);
    if (age <= 30) out.d0_30 += bill.pendingPaise;
    else if (age <= 60) out.d31_60 += bill.pendingPaise;
    else if (age <= 90) out.d61_90 += bill.pendingPaise;
    else out.d90plus += bill.pendingPaise;
    out.totalPaise += bill.pendingPaise;
    if (!out.oldestDate || bill.date < out.oldestDate) out.oldestDate = bill.date;
  }
  out.daysOverdue = out.oldestDate ? daysBetween(out.oldestDate, today) : 0;
  return out;
}

export type ReminderPolicy = { minDaysOverdue: number; minAmountPaise: number; cooldownDays: number };

export const DEFAULT_REMINDER_POLICY: ReminderPolicy = { minDaysOverdue: 7, minAmountPaise: 100_00, cooldownDays: 7 };

export type ReminderCandidate = {
  phone: string;
  /** The party has agreed to receive reminders. */
  allowed: boolean;
  optedOut: boolean;
  totalPaise: number;
  daysOverdue: number;
  /** YYYY-MM-DD of the last reminder actually sent, or "". */
  lastSentOn: string;
};

/**
 * Why a party will not be reminded, or null when it will. The order matters:
 * a party that said stop is never reconsidered, whatever it owes.
 */
export function skipReason(candidate: ReminderCandidate, policy: ReminderPolicy, today: string): string | null {
  if (candidate.optedOut) return "Asked not to be reminded";
  if (candidate.totalPaise <= 0) return "Nothing due";
  if (!candidate.allowed) return "Has not agreed to WhatsApp reminders";
  if (!candidate.phone) return "No phone number";
  if (candidate.totalPaise < policy.minAmountPaise) return "Below the minimum amount";
  if (candidate.daysOverdue < policy.minDaysOverdue) return "Not overdue long enough";
  if (candidate.lastSentOn && daysBetween(candidate.lastSentOn, today) < policy.cooldownDays) return "Reminded " + daysBetween(candidate.lastSentOn, today) + " day(s) ago";
  return null;
}

/** "stop", "unsubscribe", "band karo", "reminder mat bhejo": a party asking for no more reminders. */
export function isStopMessage(text: string): boolean {
  return /^\s*(stop|unsubscribe|opt\s*out|band\s+kar(o|\s+do|\s+dijiye)?|reminder\s+(mat|band)\s*(bhejo|karo)?|mat\s+bhejo)\s*[.!]*\s*$/i.test(text);
}

export type CollectionCommand = { action: "prepare" } | { action: "send" | "cancel"; seq: number };

/** "reminders", "send reminders 12", "cancel reminders 12": the owner running collections from WhatsApp. */
export function parseCollectionCommand(text: string): CollectionCommand | null {
  const trimmed = text.trim().toLowerCase();
  if (/^(reminders?|collection(s)?(\s+list)?|payment\s+reminders?|reminder\s+list)$/.test(trimmed)) return { action: "prepare" };
  const match = trimmed.match(/^(send|bhejo|cancel)\s+reminders?\s+#?(\d{1,9})$/) ?? trimmed.match(/^reminders?\s+(send|bhejo|cancel)\s+#?(\d{1,9})$/);
  if (!match) return null;
  return { action: match[1] === "cancel" ? "cancel" : "send", seq: Number(match[2]) };
}
