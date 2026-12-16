/** Payment details that go with the mode: UPI transaction / UTR no., or for Bank the cheque no. / NEFT / RTGS / IMPS ref and the bank name. */

export type BankType = "Cheque" | "NEFT" | "RTGS" | "IMPS" | "Transfer" | "Card";
export const BANK_TYPES: BankType[] = ["Cheque", "NEFT", "RTGS", "IMPS", "Transfer", "Card"];

export type PaymentDetails = { reference: string; bankName: string; bankType: string };

const BANKS: [RegExp, string][] = [
  [/\bsbi\b|\bstate bank(?: of india)?\b/i, "SBI"],
  [/\bhdfc\b/i, "HDFC Bank"],
  [/\bicici\b/i, "ICICI Bank"],
  [/\baxis\b/i, "Axis Bank"],
  [/\bpnb\b|\bpunjab national\b/i, "PNB"],
  [/\bkotak\b/i, "Kotak Bank"],
  [/\bbob\b|\bbank of baroda\b/i, "Bank of Baroda"],
  [/\bcanara\b/i, "Canara Bank"],
  [/\bunion bank\b/i, "Union Bank"],
  [/\bidbi\b/i, "IDBI Bank"],
  [/\bindian bank\b/i, "Indian Bank"],
  [/\bboi\b|\bbank of india\b/i, "Bank of India"],
  [/\byes bank\b/i, "Yes Bank"],
  [/\bindusind\b/i, "IndusInd Bank"],
  [/\bfederal bank\b/i, "Federal Bank"],
  [/\buco\b/i, "UCO Bank"],
  [/\bcentral bank\b/i, "Central Bank"],
  [/\biob\b|\bindian overseas\b/i, "Indian Overseas Bank"],
  [/\brbl\b/i, "RBL Bank"],
  [/\bbandhan\b/i, "Bandhan Bank"],
  [/\bau bank\b|\bau small\b/i, "AU Bank"],
  [/\bidfc\b/i, "IDFC First Bank"],
];

const REF_LABEL = "(?:utr|txn|transaction|trans|upi\\s*(?:ref|id)|ref(?:erence)?|cheque|cheques|chq|check|neft|rtgs|imps)";
const REF_TAIL = "(?:\\s*(?:no\\.?|number|num|id|#))?\\s*[:#=-]?\\s*";
const REF_VALUE = "([A-Za-z0-9][A-Za-z0-9\\/-]{2,29})";

export function bankTypeOf(text: string): BankType | "" {
  const lower = text.toLowerCase();
  if (/\b(cheque|cheques|chq|check)\b/.test(lower)) return "Cheque";
  if (/\bneft\b/.test(lower)) return "NEFT";
  if (/\brtgs\b/.test(lower)) return "RTGS";
  if (/\bimps\b/.test(lower)) return "IMPS";
  if (/\b(card|debit card|credit card|swipe)\b/.test(lower)) return "Card";
  if (/\b(transfer|net banking|netbanking|online)\b/.test(lower)) return "Transfer";
  return "";
}

export function bankNameOf(text: string): string {
  for (const [pattern, name] of BANKS) if (pattern.test(text)) return name;
  // "bank ka naam XYZ" / "bank name XYZ"
  const named = text.match(/\bbank\s*(?:ka\s*)?(?:naam|name)\s*(?:hai|:|-|=)?\s*([A-Za-z][A-Za-z&. ]{1,40})/i);
  return named ? named[1]!.trim().replace(/\s+(hai|hain)$/i, "").slice(0, 60) : "";
}

/** The reference written after a label such as "utr", "cheque no", "ref". A value needs a digit so plain words are not taken. */
export function referenceOf(text: string): { reference: string; label: string } {
  const pattern = new RegExp("\\b" + REF_LABEL + REF_TAIL + REF_VALUE, "gi");
  for (const m of text.matchAll(pattern)) {
    // "neft ref N123456": the first match takes "ref" as the value; look again from there.
    if (/^(ref|reference|no|number|num|id|utr|txn)$/i.test(m[1]!)) {
      const again = referenceOf(text.slice((m.index ?? 0) + m[0].length - m[1]!.length));
      if (again.reference) return again;
      continue;
    }
    const value = m[1]!.replace(/[\\/-]+$/, "");
    if (!/\d/.test(value)) continue;
    if (/^\d{1,2}$/.test(value)) continue;
    return { reference: value.toUpperCase().slice(0, 40), label: m[0].slice(0, m[0].length - m[1]!.length) };
  }
  return { reference: "", label: "" };
}

/** Everything in the text that says how the money was paid, besides the mode itself. */
export function readPaymentDetails(text: string): PaymentDetails {
  const ref = referenceOf(text);
  return { reference: ref.reference, bankName: bankNameOf(text), bankType: bankTypeOf(text) };
}

/** Removes the reference (label and number) so it is not read as the amount. */
export function withoutReference(text: string): string {
  const ref = referenceOf(text);
  if (!ref.reference) return text;
  const pattern = new RegExp("\\b" + REF_LABEL + REF_TAIL + REF_VALUE, "i");
  return text.replace(pattern, " ");
}

/** A short line for the draft card and the saved reply: "UTR 412345678901", "Cheque 004512 · SBI". */
export function detailsText(mode: string, details: Partial<PaymentDetails>): string {
  if (mode === "Cash") return "";
  const parts: string[] = [];
  if (details.reference) parts.push((mode === "UPI" ? "UTR " : (details.bankType || "Ref") + " ") + details.reference);
  else if (mode === "Bank" && details.bankType) parts.push(details.bankType);
  if (mode === "Bank" && details.bankName) parts.push(details.bankName);
  return parts.join(" · ");
}

/** Keeps only the details that fit the mode: Cash has none, UPI has no bank name or bank type. */
export function fitDetails(mode: string, details: Partial<PaymentDetails>): PaymentDetails {
  if (mode === "Cash") return { reference: "", bankName: "", bankType: "" };
  if (mode === "UPI") return { reference: details.reference ?? "", bankName: "", bankType: "" };
  return { reference: details.reference ?? "", bankName: details.bankName ?? "", bankType: details.bankType ?? "" };
}
