export type NormalizedMode = "cash" | "bank" | "credit" | null;

const HINDI_UNITS: Record<string, number> = {
  ek: 1,
  do: 2,
  teen: 3,
  char: 4,
  chaar: 4,
  paanch: 5,
  panch: 5,
  chhe: 6,
  cheh: 6,
  saat: 7,
  aath: 8,
  nau: 9,
  das: 10,
  gyarah: 11,
  barah: 12,
  pandrah: 15,
  bees: 20,
  pachis: 25,
  pachees: 25,
  tees: 30,
  chalis: 40,
  pachas: 50,
  saath: 60,
  sattar: 70,
  assi: 80,
  nabbe: 90,
  dedh: 1.5,
  dhai: 2.5,
  sawa: 1.25,
  sadhe: 0.5,
};

const MULTIPLIERS: Record<string, number> = {
  sau: 100,
  so: 100,
  hundred: 100,
  k: 1000,
  hazar: 1000,
  hazaar: 1000,
  thousand: 1000,
  lakh: 100000,
  lac: 100000,
  lacs: 100000,
  lakhs: 100000,
  cr: 10000000,
  crore: 10000000,
  crores: 10000000,
};

/**
 * Normalizes Hinglish / Indian shorthand amounts into a rupee number.
 * Examples: "5k" -> 5000, "5 hazar" -> 5000, "1.5 lakh" -> 150000,
 * "dedh lakh" -> 150000, "paanch sau" -> 500, "do hazar paanch sau" -> 2500.
 */
export function parseHinglishAmount(text: string): number | null {
  const cleaned = text
    .replace(/\b\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]\b/gi, " ")
    .replace(/\b\d{1,2}[\/\-.]\d{1,2}[\/\-.]\d{2,4}\b/g, " ")
    .replace(/\b\d{1,2}\s*%/g, " ")
    .replace(/\b\d{10,12}\b/g, " ")
    .toLowerCase();

  const compoundWord = cleaned.match(
    /\b(ek|do|teen|char|chaar|paanch|panch|chhe|cheh|saat|aath|nau|das|bees|pachas|dedh|dhai|sawa)\s+(hazar|hazaar|thousand|lakh|lac|lacs|lakhs|cr|crore|crores|sau|so|hundred)(?:\s+(ek|do|teen|char|chaar|paanch|panch|chhe|cheh|saat|aath|nau)\s+(sau|so|hundred))?\b/,
  );
  if (compoundWord) {
    const base = HINDI_UNITS[compoundWord[1]] ?? 0;
    const mult = MULTIPLIERS[compoundWord[2]] ?? 1;
    let total = base * mult;
    if (compoundWord[3] && compoundWord[4]) {
      total += (HINDI_UNITS[compoundWord[3]] ?? 0) * (MULTIPLIERS[compoundWord[4]] ?? 1);
    }
    if (total > 0) return Math.round(total * 100) / 100;
  }

  const numMult = cleaned.match(/\b(\d+(?:,\d+)*(?:\.\d+)?)\s*(k|hazar|hazaar|thousand|lakh|lac|lacs|lakhs|cr|crore|crores|sau|so|hundred)\b/);
  if (numMult) {
    const n = Number(numMult[1].replace(/,/g, ""));
    const mult = MULTIPLIERS[numMult[2]] ?? 1;
    if (Number.isFinite(n) && n > 0) {
      return Math.round(n * mult * 100) / 100;
    }
  }

  const rupee = cleaned.match(/(?:rs\.?|inr|₹)\s*(\d+(?:,\d+)*(?:\.\d{1,2})?)/);
  if (rupee) {
    const n = Number(rupee[1].replace(/,/g, ""));
    if (Number.isFinite(n) && n > 0) return Math.round(n * 100) / 100;
  }

  return null;
}

const WEEKDAYS: Record<string, number> = {
  sunday: 0, sun: 0, ravivar: 0, itwar: 0,
  monday: 1, mon: 1, somvar: 1, somwar: 1,
  tuesday: 2, tue: 2, mangalvar: 2, mangalwar: 2,
  wednesday: 3, wed: 3, budhvar: 3, budhwar: 3,
  thursday: 4, thu: 4, guruvar: 4, guruwar: 4, brihaspativar: 4,
  friday: 5, fri: 5, shukravar: 5, shukrawar: 5,
  saturday: 6, sat: 6, shanivar: 6, shaniwar: 6,
};

function istDateString(date: Date): string {
  return new Date(date.getTime() + 330 * 60 * 1000).toISOString().slice(0, 10);
}

function shiftDays(isoDate: string, deltaDays: number): string {
  const base = new Date(isoDate + "T00:00:00Z");
  base.setUTCDate(base.getUTCDate() + deltaDays);
  return base.toISOString().slice(0, 10);
}

/**
 * Parses relative Hinglish/English dates ("aaj", "kal", "parso", "pichle somvar", "last monday") into YYYY-MM-DD.
 * Returns null if no relative date phrase was found.
 */
export function parseRelativeHinglishDate(text: string, now: Date = new Date()): string | null {
  const lower = text.toLowerCase();
  const today = istDateString(now);

  if (/\b(aaj|today)\b/.test(lower)) {
    return today;
  }
  if (/\b(parso|parson|day before yesterday)\b/.test(lower)) {
    return shiftDays(today, -2);
  }
  if (/\b(kal|yesterday)\b/.test(lower)) {
    return shiftDays(today, -1);
  }

  const lastWeekday = lower.match(
    /\b(?:pichle|pichhle|last|gaye)\s+(sunday|sun|ravivar|itwar|monday|mon|somvar|somwar|tuesday|tue|mangalvar|mangalwar|wednesday|wed|budhvar|budhwar|thursday|thu|guruvar|guruwar|brihaspativar|friday|fri|shukravar|shukrawar|saturday|sat|shanivar|shaniwar)\b/,
  );
  if (lastWeekday) {
    const targetDay = WEEKDAYS[lastWeekday[1]];
    if (targetDay !== undefined) {
      const current = new Date(today + "T00:00:00Z");
      const currentDay = current.getUTCDay();
      let diff = currentDay - targetDay;
      if (diff <= 0) diff += 7;
      return shiftDays(today, -diff);
    }
  }

  return null;
}

/** Normalizes payment mode: cash/nagad => cash, UPI/GPay/PhonePe/NEFT/RTGS/cheque/bank => bank, udhaar/baki/credit => credit. */
export function normalizePaymentMode(text: string | null | undefined): NormalizedMode {
  const lower = (text ?? "").toLowerCase();
  if (!lower) return null;
  if (/\b(udhaar|udhar|baki|baaki|baqi|credit|on account)\b/.test(lower)) {
    return "credit";
  }
  if (/\b(upi|gpay|google pay|phonepe|paytm|neft|rtgs|imps|cheque|check|bank|hdfc|sbi|icici|axis|kotak|bob|pnb|online|transfer)\b/.test(lower)) {
    return "bank";
  }
  if (/\b(cash|nagad|nakad|naqad|rokda)\b/.test(lower)) {
    return "cash";
  }
  return null;
}

const EXPENSE_HEAD_RULES: [RegExp, string][] = [
  [/\b(bijli|electricity|electric|light bill|power bill)\b/i, "Electricity Expense"],
  [/\b(kiraya|rent|shop rent|dukaan ka kiraya|office rent|godown rent)\b/i, "Rent Expense"],
  [/\b(salary|vetan|tankhwah|staff salary|wages|majdoori)\b/i, "Salary & Wages"],
  [/\b(chai|tea|coffee|nashta|snacks|staff food)\b/i, "Staff Welfare"],
  [/\b(petrol|diesel|fuel|conveyance|auto|cab|uber|ola|travel)\b/i, "Fuel & Conveyance"],
  [/\b(internet|wifi|broadband|mobile bill|phone bill|recharge)\b/i, "Telephone & Internet"],
  [/\b(stationery|printing|xerox|photocopy|paper)\b/i, "Printing & Stationery"],
  [/\b(repair|maintenance|service|plumber|electrician)\b/i, "Repairs & Maintenance"],
  [/\b(transport|freight|bhada|courier|delivery|shipping|packing)\b/i, "Freight & Packing"],
  [/\b(insurance|bima)\b/i, "Insurance Expense"],
  [/\b(marketing|ads|advertisement|promotion)\b/i, "Marketing & Advertising"],
];

export function matchExpenseHead(text: string): string | null {
  for (const [pattern, head] of EXPENSE_HEAD_RULES) {
    if (pattern.test(text)) {
      return head;
    }
  }
  return null;
}

export function extractBankName(text: string): string | null {
  const banks: [RegExp, string][] = [
    [/\bhdfc\b/i, "HDFC Bank"],
    [/\bsbi\b|state bank/i, "SBI Bank"],
    [/\bicici\b/i, "ICICI Bank"],
    [/\baxis\b/i, "Axis Bank"],
    [/\bkotak\b/i, "Kotak Bank"],
    [/\bbob\b|bank of baroda/i, "Bank of Baroda"],
    [/\bpnb\b|punjab national/i, "PNB Bank"],
    [/\byes bank\b/i, "Yes Bank"],
    [/\bindusind\b/i, "IndusInd Bank"],
    [/\bcanara\b/i, "Canara Bank"],
    [/\bunion bank\b/i, "Union Bank"],
    [/\bidfc\b/i, "IDFC First Bank"],
  ];
  for (const [pattern, label] of banks) {
    if (pattern.test(text)) return label;
  }
  return null;
}
