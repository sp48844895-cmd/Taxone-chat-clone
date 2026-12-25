import { PURPOSE_QUESTION } from "@/lib/accounting/transaction-flow";

import { sumPricedLines } from "./items";

import type { AskField, EntryDraft } from "./nlu";
import { movesStockKind, ruleFor, type RuleField } from "./voucher-rules";

function money(n: number): string {
  return "Rs " + n.toLocaleString("en-IN", { maximumFractionDigits: 2 });
}

/** Maps rule gaps to the ask-field the draft stores for follow-up parsing. */
export function primaryAskField(draft: EntryDraft, gaps: RuleField[]): AskField {
  const billEntry = movesStockKind(draft.kind);
  const first = gaps[0];
  if (!first) return "";
  if (first === "party" && billEntry && gaps.includes("mode") && !draft.partyAsked) return "partyMode";
  if (first === "gstRate" && gaps.includes("mode") && billEntry) return "gstRate";
  switch (first) {
    case "party":
      return "party";
    case "amount":
      return "amount";
    case "gstRate":
      return "gstRate";
    case "mode":
      return "mode";
    case "purchasePurpose":
      return "purchasePurpose";
    case "hsn":
      return "hsn";
    case "qty":
    case "unit":
    case "rate":
    case "item":
      return "amount";
    case "accounts":
      return "mode";
    case "journalLines":
      return "kind";
    default: {
      const exhaustive: never = first;
      return exhaustive;
    }
  }
}

/** One WhatsApp message that asks for every gap still open on this draft. */
export function bundledQuestionText(draft: EntryDraft, gaps: RuleField[]): string {
  if (!gaps.length) return "";
  const billEntry = movesStockKind(draft.kind);
  const lines = draft.items ?? [];
  const multi = lines.length > 1;
  const item = lines.length === 1 ? lines[0]! : null;
  const rule = ruleFor(draft.kind);
  const parts: string[] = [];
  const set = new Set(gaps);

  const intro =
    rule && draft.party
      ? "*" + draft.party + "* — thoda aur detail chahiye:"
      : rule
        ? "*" + rule.label + "* entry ke liye ye baaki hai:"
        : "Entry complete karne ke liye:";

  if (set.has("party") && billEntry && set.has("mode") && !draft.party) {
    const who = draft.kind === "purchase" ? "Kisse kharida (supplier)" : "Kisko becha (customer)";
    parts.push(who + ", aur payment Cash, UPI/Bank ya Credit (udhaar) par hua?");
  } else {
    if (set.has("party")) parts.push("Party ka naam?");
    if (set.has("amount")) {
      if (multi) {
        const needRate = lines.filter((line) => line.name && line.qty && !line.rate && !((line.amount ?? 0) > 0)).map((line) => line.name);
        if (needRate.length) parts.push("Har item ka rate bata do: " + needRate.join(", ") + " (jaise: " + needRate[0] + " ₹120/pcs)");
        else if (sumPricedLines(lines) === null) parts.push("Har item ki qty + rate ya total amount?");
        else parts.push("Total amount kitna hai?");
      } else if (item?.qty) {
        parts.push(item.name + " ka rate per " + (item.unit || "pcs") + " ya total amount?");
      } else {
        parts.push("Total amount kitna hai?");
      }
    }
    if (set.has("item")) parts.push("Kaun sa item?");
    if (set.has("qty") && item?.name) parts.push(item.name + " ki quantity kitni?");
    if (set.has("unit") && item?.name) parts.push(item.name + " ki unit? (jaise pcs, kg, box)");
    if (set.has("rate") && item?.name) parts.push(item.name + " ka per-unit rate?");
    if (set.has("purchasePurpose")) parts.push(PURPOSE_QUESTION + " (_bechne ke liye_ / _office ke liye_)");
    if (set.has("gstRate") && set.has("mode") && billEntry) {
      const what = item?.qty
        ? draft.party + (draft.kind === "purchase" ? " se " : " ko ") + item.qty + " " + (item.unit ? item.unit + " " : "") + item.name + (draft.amount ? " (" + money(draft.amount) + ")" : "")
        : draft.party
          ? draft.party + " — " + (draft.amount ? money(draft.amount) : "")
          : draft.amount
            ? money(draft.amount)
            : "";
      parts.push((what ? what + "\n" : "") + "GST kitna % hai (0, 5, 12, 18, 28) aur payment Cash, Bank (UPI) ya Credit (udhaar) par hua?\n_Ek saath likh sakte ho, jaise: 18 credit_");
    } else {
      if (set.has("gstRate")) parts.push("GST kitna % hai? (0, 5, 12, 18, 28)");
      if (set.has("mode")) {
        parts.push(
          billEntry
            ? "Payment kaise hua — Cash, Bank (UPI/NEFT), ya Credit (udhaar) par?"
            : "Paisa Cash mein " + (draft.kind === "receipt" ? "aaya" : "diya") + " ya Bank / UPI mein?",
        );
      }
    }
    if (set.has("accounts")) parts.push("Kis account se kis account mein transfer? (jaise Cash se Bank)");
    if (set.has("journalLines")) parts.push("Journal lines: ledger, DR/CR, amount");
  }

  const body = parts.length ? parts.join("\n• ") : "Thodi aur detail bata dijiye.";
  return [intro, "", "• " + body, "", "_Sab ek hi message mein likh sakte ho. HSN optional hai — confirm card par add kar sakte ho._"].join("\n");
}

export function bundledQuestion(draft: EntryDraft, gaps: RuleField[]): { field: AskField; text: string } | null {
  if (!gaps.length) return null;
  return { field: primaryAskField(draft, gaps), text: bundledQuestionText(draft, gaps) };
}