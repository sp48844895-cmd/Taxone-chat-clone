import { can, type Actor } from "@/lib/permissions";

/**
 * The money guards. Each looks at an entry that is about to be saved and
 * may hold it for approval. They are deliberately few and plain: an approver
 * must be able to read why an entry was held and agree or disagree at once.
 */

export type GuardCode = "OVER_LIMIT" | "POSSIBLE_DUPLICATE" | "EXPENSE_IS_PARTY";

export type GuardHit = { code: GuardCode; message: string };

export type GuardPolicy = {
  staffLimitPaise: number;
  duplicateGuard: boolean;
  duplicateWindowDays: number;
  expensePartyGuard: boolean;
};

export const DEFAULT_POLICY: GuardPolicy = {
  staffLimitPaise: 50_000_00,
  duplicateGuard: true,
  duplicateWindowDays: 3,
  expensePartyGuard: true,
};

export type GuardEntry = {
  /** SALES, PURCHASE, PAYMENT, RECEIPT, EXPENSE, INCOME ... */
  kind: string;
  party: string;
  amountPaise: number;
  date: string;
  invoiceNo?: string;
};

export type RecentEntry = { kind: string; party: string; amountPaise: number; date: string; number: string };

function key(text: string): string {
  return text.trim().replace(/\s+/g, " ").toLowerCase();
}

function daysApart(a: string, b: string): number {
  const one = Date.parse(a + "T00:00:00Z");
  const two = Date.parse(b + "T00:00:00Z");
  if (!Number.isFinite(one) || !Number.isFinite(two)) return Number.POSITIVE_INFINITY;
  return Math.abs(one - two) / 86_400_000;
}

function rupees(paise: number): string {
  return "₹" + (paise / 100).toLocaleString("en-IN", { maximumFractionDigits: 2 });
}

export function evaluateGuards(input: {
  entry: GuardEntry;
  policy: GuardPolicy;
  /** Entries already in the books for this company, recent ones are enough. */
  recent: RecentEntry[];
  /** Names of the company's parties (customers and suppliers). */
  partyNames: string[];
}): GuardHit[] {
  const { entry, policy } = input;
  const hits: GuardHit[] = [];

  if (policy.staffLimitPaise > 0 && entry.amountPaise >= policy.staffLimitPaise) {
    hits.push({ code: "OVER_LIMIT", message: "Amount " + rupees(entry.amountPaise) + " is at or above the " + rupees(policy.staffLimitPaise) + " limit." });
  }

  if (policy.duplicateGuard && entry.party.trim()) {
    const same = input.recent.find(
      (row) =>
        row.kind === entry.kind &&
        key(row.party) === key(entry.party) &&
        ((entry.invoiceNo && row.number && key(row.number) === key(entry.invoiceNo)) ||
          (row.amountPaise === entry.amountPaise && daysApart(row.date, entry.date) <= policy.duplicateWindowDays)),
    );
    if (same) {
      hits.push({ code: "POSSIBLE_DUPLICATE", message: "Looks like " + same.number + " (" + same.party + ", " + rupees(same.amountPaise) + ", " + same.date + ") already in the books." });
    }
  }

  // An expense booked under a customer's or supplier's name is usually a
  // payment to that party entered the wrong way, which hides what is owed.
  if (policy.expensePartyGuard && entry.kind === "EXPENSE" && entry.party.trim()) {
    const match = input.partyNames.find((name) => key(name) === key(entry.party));
    if (match) {
      hits.push({ code: "EXPENSE_IS_PARTY", message: "\"" + match + "\" is a party in the books; this may be a payment to them, not an expense." });
    }
  }
  return hits;
}

/**
 * Whether these hits hold the entry for someone else to approve.
 * The amount limit binds only people without high-value rights. The other
 * two are judgement calls: a person who may approve entries has already seen
 * the warning on their own confirmation and is trusted to decide.
 */
export function needsApproval(actor: Actor, hits: GuardHit[]): boolean {
  if (hits.length === 0) return false;
  if (can(actor, "entry.approve")) return false;
  return hits.some((hit) => hit.code !== "OVER_LIMIT" || !can(actor, "entry.post.high_value"));
}

export type IntentState = "PENDING" | "APPROVED" | "CLAIMED" | "SUBMITTED" | "APPLIED" | "REJECTED" | "FAILED" | "EXPIRED";

const NEXT: Record<IntentState, IntentState[]> = {
  PENDING: ["APPROVED", "REJECTED", "EXPIRED"],
  APPROVED: ["APPLIED", "FAILED", "CLAIMED"],
  CLAIMED: ["SUBMITTED", "FAILED", "APPROVED"],
  SUBMITTED: ["APPLIED", "FAILED"],
  // A failed write can be tried again without a second approval.
  FAILED: ["APPROVED"],
  APPLIED: [],
  REJECTED: [],
  EXPIRED: [],
};

export function canTransition(from: IntentState, to: IntentState): boolean {
  return NEXT[from].includes(to);
}

export type ApprovalCommand = { action: "approve" | "reject"; seq: number; note: string } | { action: "list" };

/** Reads "approve 42", "reject 42 wrong party", the button ids, or "pending approvals". */
export function parseApprovalCommand(text: string): ApprovalCommand | null {
  const trimmed = text.trim();
  if (/^(pending\s+approvals?|approvals?|approval\s+list)$/i.test(trimmed)) return { action: "list" };
  const button = trimmed.match(/^intent:(approve|reject):(\d{1,9})$/i);
  if (button) return { action: button[1]!.toLowerCase() as "approve" | "reject", seq: Number(button[2]), note: "" };
  const typed = trimmed.match(/^(approve|approved|reject|rejected|manzoor|namanzoor)\s+#?(\d{1,9})\b[\s:,-]*(.*)$/i);
  if (!typed) return null;
  const word = typed[1]!.toLowerCase();
  const action = word.startsWith("approve") || word === "manzoor" ? "approve" : "reject";
  return { action, seq: Number(typed[2]), note: typed[3]!.trim().slice(0, 200) };
}
