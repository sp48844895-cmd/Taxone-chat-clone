export type SelfServiceKind = "sales" | "purchases" | "outstanding" | "bank" | "gst";

export type SelfServiceAsk = {
  kind: SelfServiceKind;
  from: string;
  to: string;
};

export function classifySelfService(text: string, now: Date): SelfServiceAsk | null {
  const value = text.toLowerCase();
  let kind: SelfServiceKind | null = null;
  if (/outstanding|baqi|baki|udhar|receivable/.test(value)) {
    kind = "outstanding";
  } else if (/bank|statement|passbook/.test(value)) {
    kind = "bank";
  } else if (/\bgst\b|gstr|tax summary/.test(value)) {
    kind = "gst";
  } else if (/purchase|kharid|khareed/.test(value)) {
    kind = "purchases";
  } else if (/sale|sales|bikri/.test(value)) {
    kind = "sales";
  }
  if (!kind) {
    return null;
  }
  return { kind, ...periodRange(value, now) };
}

function periodRange(text: string, now: Date): { from: string; to: string } {
  const month = text.match(/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\s*(20\d{2})?/i);
  if (month) {
    const names = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
    const index = names.indexOf((month[1] ?? "").slice(0, 3).toLowerCase());
    const year = Number(month[2] ?? now.getUTCFullYear());
    return monthBounds(year, index);
  }
  if (/last month|pichle mahine|pichhla/.test(text)) {
    const date = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
    return monthBounds(date.getUTCFullYear(), date.getUTCMonth());
  }
  return monthBounds(now.getUTCFullYear(), now.getUTCMonth());
}

function monthBounds(year: number, month: number): { from: string; to: string } {
  const start = new Date(Date.UTC(year, month, 1));
  const end = new Date(Date.UTC(year, month + 1, 0));
  return { from: start.toISOString().slice(0, 10), to: end.toISOString().slice(0, 10) };
}

export function selfServiceTitle(kind: SelfServiceKind, language: "HINGLISH" | "HINDI" | "ENGLISH"): string {
  const titles: Record<SelfServiceKind, Record<"HINGLISH" | "HINDI" | "ENGLISH", string>> = {
    sales: { HINGLISH: "Sales summary", HINDI: "बिक्री सारांश", ENGLISH: "Sales summary" },
    purchases: { HINGLISH: "Purchase summary", HINDI: "खरीद सारांश", ENGLISH: "Purchase summary" },
    outstanding: { HINGLISH: "Outstanding", HINDI: "बकाया", ENGLISH: "Outstanding" },
    bank: { HINGLISH: "Bank entries", HINDI: "बैंक एंट्री", ENGLISH: "Bank entries" },
    gst: { HINGLISH: "GST summary", HINDI: "GST सारांश", ENGLISH: "GST summary" },
  };
  return titles[kind][language];
}
