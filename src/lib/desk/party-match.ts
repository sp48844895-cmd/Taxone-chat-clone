/** Finds the customer's existing party for a name, GSTIN or phone typed in a message. */

export type PartyRecord = { id: string; name: string; gstin: string; phone: string; email: string };

export type PartyMatch =
  | { kind: "existing"; party: PartyRecord; by: "gstin" | "phone" | "name" | "close" }
  | { kind: "choose"; parties: PartyRecord[] }
  | { kind: "new" };

const SYNONYMS: Record<string, string> = {
  ent: "enterprises", ents: "enterprises", entp: "enterprises", enterprise: "enterprises", entr: "enterprises",
  trader: "traders", trading: "traders", trds: "traders", trd: "traders",
  bro: "brothers", bros: "brothers", brother: "brothers",
  ind: "industries", inds: "industries", industry: "industries",
  agency: "agencies", agencys: "agencies",
  store: "stores", str: "stores",
  co: "company", comp: "company",
  intl: "international", corp: "corporation",
  sons: "sons", son: "sons",
};

/** Legal and filler words that don't tell two parties apart. */
const DROP = new Set(["m", "s", "ms", "messrs", "pvt", "private", "ltd", "limited", "llp", "opc", "inc", "the", "and", "firm", "shri", "sri", "mr", "mrs"]);

export function partyTokens(name: string): string[] {
  return name
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/m\/s\.?/g, " ")
    .replace(/[^a-z0-9\u0900-\u097f]+/g, " ")
    .split(" ")
    .filter(Boolean)
    .map((word) => SYNONYMS[word] ?? word)
    .filter((word) => !DROP.has(word));
}

export function partyKey(name: string): string {
  return partyTokens(name).join(" ");
}

function editDistance(a: string, b: string): number {
  const row = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i += 1) {
    let previous = row[0]!;
    row[0] = i;
    for (let j = 1; j <= b.length; j += 1) {
      const current = row[j]!;
      row[j] = Math.min(row[j]! + 1, row[j - 1]! + 1, previous + (a[i - 1] === b[j - 1] ? 0 : 1));
      previous = current;
    }
  }
  return row[b.length]!;
}

/** "ayush" vs "ayush enterprises", or a one-letter typo in a longer name. */
function isClose(a: string[], b: string[]): boolean {
  if (!a.length || !b.length) return false;
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  if (short.every((word, index) => long[index] === word) && short.join("").length >= 4) {
    return true;
  }
  const left = a.join(" ");
  const right = b.join(" ");
  return Math.min(left.length, right.length) >= 6 && editDistance(left, right) <= (Math.min(left.length, right.length) >= 12 ? 2 : 1);
}

function digits(value: string): string {
  const only = value.replace(/\D/g, "");
  return only.length > 10 ? only.slice(-10) : only;
}

export function matchParty(parties: PartyRecord[], wanted: { name: string; gstin?: string; phone?: string }): PartyMatch {
  const gstin = (wanted.gstin ?? "").toUpperCase();
  if (/^\d{2}[A-Z0-9]{13}$/.test(gstin)) {
    const byGstin = parties.filter((party) => party.gstin.toUpperCase() === gstin);
    if (byGstin.length === 1) return { kind: "existing", party: byGstin[0]!, by: "gstin" };
    if (byGstin.length > 1) return { kind: "choose", parties: byGstin };
  }
  const phone = digits(wanted.phone ?? "");
  if (phone.length === 10) {
    const byPhone = parties.filter((party) => digits(party.phone) === phone);
    if (byPhone.length === 1) return { kind: "existing", party: byPhone[0]!, by: "phone" };
    if (byPhone.length > 1) return { kind: "choose", parties: byPhone };
  }
  const tokens = partyTokens(wanted.name);
  if (!tokens.length) return { kind: "new" };
  const key = tokens.join(" ");
  const same = parties.filter((party) => partyKey(party.name) === key);
  if (same.length === 1) return { kind: "existing", party: same[0]!, by: "name" };
  if (same.length > 1) return { kind: "choose", parties: same };
  const close = parties.filter((party) => isClose(tokens, partyTokens(party.name)));
  // A name that only looks like an existing party is not swapped in silently: ask which one.
  if (close.length === 1) return { kind: "choose", parties: close };
  if (close.length > 1) return { kind: "choose", parties: close.slice(0, 5) };
  return { kind: "new" };
}

/** Details from the message that the existing party is missing. Existing values stay unless overwrite is asked for. */
export function partyUpdates(existing: PartyRecord, incoming: { gstin?: string; phone?: string; email?: string }, overwrite = false): Partial<PartyRecord> & { state?: string } {
  const updates: Partial<PartyRecord> & { state?: string } = {};
  for (const field of ["gstin", "phone", "email"] as const) {
    const value = (incoming[field] ?? "").trim();
    if (value && value !== "UNREGISTERED" && (overwrite || !existing[field]) && existing[field] !== value) {
      updates[field] = value;
    }
  }
  if (updates.gstin) updates.state = updates.gstin.slice(0, 2);
  return updates;
}

/** "2", "Ayush Enterprises" or "naya" in answer to the which-party question. */
export function pickParty(answer: string, choices: { id: string; name: string }[]): string | "new" | null {
  const value = answer.trim().toLowerCase();
  if (/^(naya|nayi|new|alag|dusra|doosra|koi nahi|none)\b/.test(value)) return "new";
  const number = value.match(/^(\d{1,2})\b/);
  if (number) {
    const choice = choices[Number(number[1]) - 1];
    return choice ? choice.id : null;
  }
  const key = partyKey(answer);
  const exact = choices.find((choice) => partyKey(choice.name) === key);
  if (exact) return exact.id;
  const starts = choices.filter((choice) => key && partyKey(choice.name).startsWith(key));
  return starts.length === 1 ? starts[0]!.id : null;
}

export function wantsOverwrite(text: string): boolean {
  return /\b(update|badlo|badal do|change|replace|sahi karo|naya number|new number)\b/i.test(text);
}
