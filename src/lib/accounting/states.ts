import { gstinChecksum } from "@/lib/identity";

export const INDIAN_GST_STATES: Record<string, string> = {
  "01": "Jammu and Kashmir",
  "02": "Himachal Pradesh",
  "03": "Punjab",
  "04": "Chandigarh",
  "05": "Uttarakhand",
  "06": "Haryana",
  "07": "Delhi",
  "08": "Rajasthan",
  "09": "Uttar Pradesh",
  "10": "Bihar",
  "11": "Sikkim",
  "12": "Arunachal Pradesh",
  "13": "Nagaland",
  "14": "Manipur",
  "15": "Mizoram",
  "16": "Tripura",
  "17": "Meghalaya",
  "18": "Assam",
  "19": "West Bengal",
  "20": "Jharkhand",
  "21": "Odisha",
  "22": "Chhattisgarh",
  "23": "Madhya Pradesh",
  "24": "Gujarat",
  "25": "Daman and Diu",
  "26": "Dadra and Nagar Haveli",
  "27": "Maharashtra",
  "28": "Andhra Pradesh (Old)",
  "29": "Karnataka",
  "30": "Goa",
  "31": "Lakshadweep",
  "32": "Kerala",
  "33": "Tamil Nadu",
  "34": "Puducherry",
  "35": "Andaman and Nicobar Islands",
  "36": "Telangana",
  "37": "Andhra Pradesh",
  "38": "Ladakh",
};

const STATE_ALIASES: Record<string, string> = {
  jk: "01",
  "j&k": "01",
  hp: "02",
  pb: "03",
  ch: "04",
  uk: "05",
  ua: "05",
  uttaranchal: "05",
  hr: "06",
  dl: "07",
  "new delhi": "07",
  rj: "08",
  up: "09",
  br: "10",
  sk: "11",
  ar: "12",
  nl: "13",
  mn: "14",
  mz: "15",
  tr: "16",
  ml: "17",
  as: "18",
  wb: "19",
  jh: "20",
  od: "21",
  or: "21",
  orissa: "21",
  cg: "22",
  chattisgarh: "22",
  raipur: "22",
  bhilai: "22",
  bilaspur: "22",
  mp: "23",
  indore: "23",
  bhopal: "23",
  gj: "24",
  ahmedabad: "24",
  surat: "24",
  mh: "27",
  mumbai: "27",
  pune: "27",
  nagpur: "27",
  ka: "29",
  bangalore: "29",
  bengaluru: "29",
  ga: "30",
  kl: "32",
  tn: "33",
  chennai: "33",
  py: "34",
  ts: "36",
  tg: "36",
  hyderabad: "36",
  ap: "37",
  la: "38",
};

const GSTIN_REGEX = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;

export type GstinValidation =
  | { ok: true; gstin: string; stateCode: string; stateName: string }
  | { ok: false; error: string };

/** Resolves a 2-digit GST state code from a GSTIN, 2-digit code, state name, or common Indian city/abbreviation. */
export function resolveStateCode(input: string | null | undefined): string {
  const raw = (input ?? "").trim();
  if (!raw) return "";
  const upper = raw.toUpperCase();
  if (GSTIN_REGEX.test(upper)) {
    const code = upper.slice(0, 2);
    return INDIAN_GST_STATES[code] ? code : "";
  }
  if (/^\d{2}$/.test(upper) && INDIAN_GST_STATES[upper]) {
    return upper;
  }
  const lower = raw.toLowerCase().replace(/[^a-z&\s]/g, " ").replace(/\s+/g, " ").trim();
  if (STATE_ALIASES[lower]) {
    return STATE_ALIASES[lower];
  }
  for (const [code, name] of Object.entries(INDIAN_GST_STATES)) {
    const clean = name.toLowerCase();
    if (clean === lower || clean.includes(lower) || lower.includes(clean)) {
      return code;
    }
  }
  return "";
}

export function stateNameFromCode(code: string | null | undefined): string {
  const c = (code ?? "").trim();
  return INDIAN_GST_STATES[c] ?? "";
}

export function extractStateFromGstin(gstin: string | null | undefined): { code: string; name: string } | null {
  const value = (gstin ?? "").trim().toUpperCase();
  if (!GSTIN_REGEX.test(value)) return null;
  const code = value.slice(0, 2);
  const name = INDIAN_GST_STATES[code];
  if (!name) return null;
  return { code, name };
}

export function validatePartyGstin(gstin: string | null | undefined, declaredState?: string | null): GstinValidation {
  const value = (gstin ?? "").trim().toUpperCase();
  if (!value) {
    return { ok: false, error: "GSTIN khaali hai." };
  }
  if (value.length !== 15 || !GSTIN_REGEX.test(value)) {
    return { ok: false, error: "GSTIN 15 character ke valid format me hona chahiye (e.g. 22ABCDE1234F1Z5)." };
  }
  const stateCode = value.slice(0, 2);
  const stateName = INDIAN_GST_STATES[stateCode];
  if (!stateName) {
    return { ok: false, error: "GSTIN ka state code (" + stateCode + ") valid Indian state code nahi hai." };
  }
  // The 15th character is a check digit. A GSTIN that fails it was mistyped
  // or misread, and a wrong GSTIN on an invoice costs the buyer their credit.
  if (gstinChecksum(value.slice(0, 14)) !== value[14]) {
    return { ok: false, error: "GSTIN ka check digit match nahi karta — ek baar number dobara dekh lein." };
  }
  if (declaredState && declaredState.trim()) {
    const declaredCode = resolveStateCode(declaredState);
    if (declaredCode && declaredCode !== stateCode) {
      return {
        ok: false,
        error: "GSTIN ka state (" + stateName + ", " + stateCode + ") aur batayi gayi state (" + declaredState.trim() + ") match nahi karti.",
      };
    }
  }
  return { ok: true, gstin: value, stateCode, stateName };
}

/**
 * Intra-state (business state == party state) => CGST + SGST.
 * Inter-state (different states) => IGST.
 * When either state is unknown (e.g. unregistered walk-in), defaults to intra-state (true).
 */
export function isIntraState(
  businessStateOrGstin: string | null | undefined,
  partyStateOrGstin: string | null | undefined,
): boolean {
  const own = resolveStateCode(businessStateOrGstin);
  const party = resolveStateCode(partyStateOrGstin);
  if (!own || !party) return true;
  return own === party;
}


export type PlaceOfSupply = { known: boolean; intraState: boolean; partyStateCode: string };

/**
 * Whether a supply is within the state (CGST + SGST) or across states (IGST).
 * The party's GSTIN decides when there is one; otherwise the stated state.
 * `known` is false when neither side's state can be worked out: the caller
 * should then ask rather than assume, because the split cannot be fixed later
 * without amending the invoice.
 */
export function placeOfSupply(businessState: string | null | undefined, partyState: string | null | undefined, partyGstin?: string | null): PlaceOfSupply {
  const own = resolveStateCode(businessState);
  const party = extractStateFromGstin(partyGstin)?.code || resolveStateCode(partyState);
  if (!own || !party) return { known: false, intraState: true, partyStateCode: party };
  return { known: true, intraState: own === party, partyStateCode: party };
}
