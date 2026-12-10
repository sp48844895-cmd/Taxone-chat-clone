import { checkGstin } from "@/lib/identity";
import { parseIndianDate, parseIndianNumber } from "@/lib/excel/extract";

import { emptyDraft, type IntakeDraft } from "./fields";

export type ParsedEntry = {
  draft: IntakeDraft;
  confident: boolean;
};

export function parseEntry(text: string): ParsedEntry {
  const draft = emptyDraft();
  const gstin = text.toUpperCase().match(/\b\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]\b/);
  if (gstin && checkGstin(gstin[0]).ok) {
    draft.gstin = gstin[0];
  }
  if (/\bunregistered\b/i.test(text)) {
    draft.gstin = "UNREGISTERED";
  }
  const date = text.match(/\b(\d{1,2}[\/\-.]\d{1,2}[\/\-.]\d{2,4})\b/);
  if (date?.[1]) {
    draft.date = parseIndianDate(date[1]);
  }
  const amount = text.match(/(?:rs\.?|inr|₹)\s*([0-9,]+(?:\.\d{1,2})?)/i) ?? text.match(/\b([0-9,]{3,}(?:\.\d{1,2})?)\b/);
  if (amount?.[1]) {
    draft.amount = parseIndianNumber(amount[1]);
  }
  const rate = text.match(/\b(\d{1,2}(?:\.\d+)?)\s*%/);
  if (rate?.[1]) {
    draft.gstRate = rate[1];
  }
  const invoice = text.match(/\b(?:inv|invoice|bill)\s*(?:no\.?|number|#)?\s*[:\-]?\s*([A-Z0-9][A-Z0-9\-\/]{1,20})/i);
  if (invoice?.[1]) {
    draft.invoiceNo = invoice[1].toUpperCase();
  }
  if (/\bpurchase|kharid|khareed\b/i.test(text)) {
    draft.kind = "PURCHASE";
  } else if (/\bsales|sale|bikri|bech\b/i.test(text)) {
    draft.kind = "SALES";
  }
  if (/\bcash\b/i.test(text)) {
    draft.payment = "Cash";
  } else if (/\bbank|neft|upi|imps\b/i.test(text)) {
    draft.payment = "Bank";
  } else if (/\bcredit|udhar\b/i.test(text)) {
    draft.payment = "Credit";
  }
  const party = text.match(/\b(?:party|from|to|customer|supplier)\s*[:\-]?\s*([A-Za-z][A-Za-z0-9 .&]{1,40}?)(?=\s+(?:sales|purchase|kharid|bikri|rs|inr|on|inv|invoice|gstin|cash|bank|credit|unregistered)\b|$)/i);
  if (party?.[1]) {
    draft.party = party[1].trim();
  }
  const confident = Boolean(draft.party && draft.amount && draft.date);
  return { draft, confident };
}

export function parseAnswer(field: string, text: string): string {
  const value = text.trim();
  switch (field) {
    case "party":
      return value.slice(0, 80);
    case "gstin":
      return /\bunregistered\b/i.test(value) ? "UNREGISTERED" : value.toUpperCase();
    case "date":
      return parseIndianDate(value);
    case "amount":
      return parseIndianNumber(value.replace(/[₹rs.\s]/gi, ""));
    case "gstRate": {
      const match = value.match(/(\d{1,2}(?:\.\d+)?)/);
      return match?.[1] ?? "";
    }
    case "invoiceNo":
      return value.toUpperCase().slice(0, 24);
    case "kind":
      if (/purchase|kharid/i.test(value)) {
        return "PURCHASE";
      }
      if (/sale|bikri/i.test(value)) {
        return "SALES";
      }
      return "";
    case "payment":
      if (/cash/i.test(value)) {
        return "Cash";
      }
      if (/bank|upi|neft/i.test(value)) {
        return "Bank";
      }
      if (/credit|udhar/i.test(value)) {
        return "Credit";
      }
      return "";
    default:
      return "";
  }
}

export function confirmWord(text: string): "yes" | "no" | "update" | "new" | "cancel" | null {
  const value = text.trim().toLowerCase();
  if (/^(haan|han|yes|y|ok|okay|theek|sahi)$/.test(value)) {
    return "yes";
  }
  if (/^(nahi|nahin|no|n|cancel|ruk)$/.test(value)) {
    return "no";
  }
  if (/update|badlo|existing/.test(value)) {
    return "update";
  }
  if (/new|naya|nayi|create/.test(value)) {
    return "new";
  }
  return null;
}
