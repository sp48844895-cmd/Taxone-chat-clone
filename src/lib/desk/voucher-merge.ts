import type { EntryDraft } from "@/lib/desk/nlu";

export type VoucherTurnFields = {
  voucherKind: string | null;
  intent: string | null;
  party: string | null;
  amount: number | null;
  mode: "cash" | "bank" | "credit" | null;
  date: string | null;
  gstRate: number | null;
};

export type VoucherMerge = {
  kind: string;
  party: string | null;
  amount: number | null;
  mode: "cash" | "bank" | "credit" | null;
  date: string | null;
  gstRate: number | null;
  /** True when the turn adds or changes something on the draft. */
  changed: boolean;
};

const KINDS = ["receipt", "payment", "sale", "purchase", "contra", "credit_note", "debit_note"];
const GST_SLABS = [0, 0.1, 0.25, 1, 1.5, 3, 5, 6, 7.5, 12, 18, 28];

/**
 * Non-destructive merge of one Claude turn into an open voucher draft.
 * Fields the turn does not mention stay as they are. When the bot is waiting for the GST %,
 * a bare number is the GST rate, never a new amount.
 */
export function mergeVoucherTurn(draft: Pick<EntryDraft, "kind" | "party" | "amount" | "gstRate" | "asking"> | null, turn: VoucherTurnFields, message: string): VoucherMerge {
  const turnKind = turn.voucherKind ?? (KINDS.includes(turn.intent ?? "") ? turn.intent : turn.intent === "expense" ? "payment" : turn.intent === "income" ? "receipt" : null);
  const out: VoucherMerge = {
    kind: turnKind ?? "",
    party: turn.party,
    amount: turn.amount !== null && turn.amount > 0 ? turn.amount : null,
    mode: turn.mode,
    date: turn.date,
    gstRate: turn.gstRate,
    changed: false,
  };
  const awaitingGst = Boolean(draft && (draft.asking === "gstRate" || ((draft.kind === "sale" || draft.kind === "purchase" || draft.kind === "credit_note" || draft.kind === "debit_note") && draft.gstRate === null && Boolean(draft.amount))));
  if (awaitingGst) {
    const bare = message.trim().replace(/[%\s]*(percent|%|gst)?[%\s]*$/i, "").trim();
    const n = /^\d+(?:\.\d+)?$/.test(bare) ? Number(bare) : null;
    if (out.gstRate === null) {
      if (n !== null && n <= 40) out.gstRate = n;
      else if (out.amount !== null && out.amount <= 40 && GST_SLABS.includes(out.amount) && draft?.amount) out.gstRate = out.amount;
    }
    // A bare GST answer must not replace the bill amount.
    if (n !== null && draft?.amount && out.amount === n) out.amount = null;
  }
  out.changed = Boolean(out.kind || out.party || out.amount !== null || out.mode || out.date || out.gstRate !== null);
  return out;
}

const MODE_WORDS: Record<string, "cash" | "bank" | "credit"> = {
  cash: "cash", nakad: "cash", nagad: "cash",
  bank: "bank", upi: "bank", neft: "bank", imps: "bank", rtgs: "bank", online: "bank", cheque: "bank", gpay: "bank", phonepe: "bank", paytm: "bank",
  credit: "credit", udhaar: "credit", udhar: "credit", baaki: "credit", baki: "credit",
};
const GST_WORDS = new Set(["gst", "%", "percent", "pratishat"]);

/**
 * Short answer to the payment-mode question (or the combined GST + mode question):
 * "credit", "upi se", "12 credit", "18% cash". Returns only what the words state.
 */
export function readModeAnswer(message: string): { mode: "cash" | "bank" | "credit" | null; gstRate: number | null } {
  const words = message.toLowerCase().replace(/[.,!?]/g, " ").split(/\s+/).filter(Boolean);
  if (!words.length || words.length > 5) return { mode: null, gstRate: null };
  let mode: "cash" | "bank" | "credit" | null = null;
  let gst: number | null = null;
  for (const raw of words) {
    const w = raw.replace(/%$/, "");
    if (MODE_WORDS[w]) { mode = MODE_WORDS[w]!; continue; }
    if (GST_WORDS.has(raw) || GST_WORDS.has(w) || ["me", "mein", "se", "par", "pe", "hai", "tha", "hua", "kiya", "payment", "aur"].includes(w)) continue;
    const n = /^\d+(?:\.\d+)?$/.test(w) ? Number(w) : null;
    if (n !== null && n <= 40 && GST_SLABS.includes(n)) { gst = n; continue; }
    return { mode: null, gstRate: null };
  }
  return { mode, gstRate: gst };
}
