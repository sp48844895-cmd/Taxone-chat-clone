const GSTIN_CHARS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";

const GST_STATES = new Set([
  "01", "02", "03", "04", "05", "06", "07", "08", "09", "10", "11", "12", "13", "14", "15", "16", "17",
  "18", "19", "20", "21", "22", "23", "24", "26", "27", "29", "30", "31", "32", "33", "34", "35", "36", "37", "38",
]);

export type GstinCheck = { ok: true; gstin: string; state: string } | { ok: false; reason: string };

export function gstinChecksum(first14: string): string {
  let factor = 2;
  let sum = 0;
  for (let index = first14.length - 1; index >= 0; index -= 1) {
    const code = GSTIN_CHARS.indexOf(first14[index] ?? "");
    let digit = factor * code;
    factor = factor === 2 ? 1 : 2;
    digit = Math.floor(digit / 36) + (digit % 36);
    sum += digit;
  }
  return GSTIN_CHARS[(36 - (sum % 36)) % 36] ?? "";
}

export function checkGstin(input: string): GstinCheck {
  const gstin = input.trim().toUpperCase();
  if (gstin === "UNREGISTERED") {
    return { ok: true, gstin: "UNREGISTERED", state: "" };
  }
  if (!/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(gstin)) {
    return { ok: false, reason: "GSTIN must be 15 characters, or Unregistered." };
  }
  const state = gstin.slice(0, 2);
  if (!GST_STATES.has(state)) {
    return { ok: false, reason: "That GSTIN state code is not a GST state." };
  }
  if (gstinChecksum(gstin.slice(0, 14)) !== gstin[14]) {
    return { ok: false, reason: "GSTIN checksum does not match." };
  }
  return { ok: true, gstin, state };
}

export function toE164(input: string): string | null {
  const trimmed = input.trim();
  if (/^\+[1-9]\d{7,14}$/.test(trimmed)) {
    return trimmed;
  }
  const digits = trimmed.replace(/\D/g, "");
  if (digits.length === 10) {
    return `+91${digits}`;
  }
  if (digits.length === 12 && digits.startsWith("91")) {
    return `+${digits}`;
  }
  if (digits.length === 11 && digits.startsWith("1")) {
    return `+${digits}`;
  }
  return null;
}

export function isEmail(input: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(input.trim());
}
