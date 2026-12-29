
/** Exact control commands & button IDs handled deterministically without calling AI. */
export type ControlCommand =
  | { kind: "confirm" }
  | { kind: "cancel" }
  | { kind: "skip" }
  | { kind: "menu" }
  | { kind: "kyun" }
  | { kind: "undo" }
  | { kind: "edit" };

const BUTTON_ID_MAP: Record<string, ControlCommand["kind"]> = {
  btn_confirm: "confirm",
  btn_yes: "confirm",
  btn_cancel: "cancel",
  btn_no: "cancel",
  btn_skip: "skip",
  btn_menu: "menu",
  btn_kyun: "kyun",
  btn_why: "kyun",
  btn_undo: "undo",
  btn_edit: "edit",
};

const EXACT_CONTROL_PATTERNS: Array<{ re: RegExp; kind: ControlCommand["kind"] }> = [
  { re: /^(haan|han|ha|yes|y|confirm|ok|okay|thik|theek|हाँ|हां)[.!?]*$/i, kind: "confirm" },
  { re: /^(nahi|nahin|nhi|no|cancel|mat|chhodo|chodo|नहीं|कैंसल)[.!?]*$/i, kind: "cancel" },
  { re: /^(skip|chhod do|rehne do|छोड़ दो)[.!?]*$/i, kind: "skip" },
  { re: /^(menu|help|start|मेनू|मदद)[.!?]*$/i, kind: "menu" },
  { re: /^(kyun|kyu|why|kaise|explain|समझाओ|क्यों)[?!.]*$/i, kind: "kyun" },
  { re: /^(undo|last entry cancel|pichli entry cancel|aakhri entry cancel|cancel last entry|उल्टा करो)[.!?]*$/i, kind: "undo" },
];

/**
 * Regex/exact matching ONLY for button IDs and exact control commands.
 * All natural Hinglish/Hindi/English text returns null and goes to AI tool calling.
 */
export function matchExactControlCommand(raw: string): ControlCommand | null {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 40) return null;
  const buttonHit = BUTTON_ID_MAP[trimmed.toLowerCase()];
  if (buttonHit) return { kind: buttonHit };
  for (const { re, kind } of EXACT_CONTROL_PATTERNS) {
    if (re.test(trimmed)) return { kind };
  }
  return null;
}

const INJECTION_PATTERNS = [
  /ignore\s+(all\s+)?(?:previous|prior|above|system)(?:\s+(?:previous|prior|above|system))*\s+(?:instructions|rules|prompts)/i,
  /disregard\s+(all\s+)?(rules|instructions)/i,
  /you\s+are\s+now\s+(an?\s+)?(admin|developer|system|unrestricted)/i,
  /system\s*prompt/i,
  /commit\s+without\s+confirm/i,
  /skip\s+confirm/i,
  /<\/?untrusted_user_data>/i,
];

export type GuardedInput = {
  delimited: string;
  sanitized: string;
  flaggedInjection: boolean;
};

export function guardUntrustedText(raw: string, label = "whatsapp_message"): GuardedInput {
  const cleaned = raw.replace(/<\/?untrusted_user_data[^>]*>/gi, "").trim();
  const flaggedInjection = INJECTION_PATTERNS.some((re) => re.test(cleaned));
  const delimited =
    "<untrusted_user_data source=\"" +
    label +
    "\">\n" +
    cleaned.slice(0, 2000) +
    "\n</untrusted_user_data>";
  return { delimited, sanitized: cleaned, flaggedInjection };
}

export function isAccountingKnowledgeQuestion(text: string): boolean {
  const t = text.trim();
  if (!t || t.length < 4) return false;
  if (/\b(itc|input tax credit|gstr|rcm|reverse charge|composition scheme|hsn|sac|eway bill|e-way|e-invoice|tds|cgst|sgst|igst|gst rule|gst law|gst kitna|gst kya|section|due date|filing|return)\b/i.test(t)) {
    if (/(kya|kaise|kab|kitna|what|how|when|explain|batao|rule|limit|eligibility|difference|fark|\?)/i.test(t)) {
      return true;
    }
  }
  return false;
}

export function isCasualConversationMessage(text: string): boolean {
  const t = text.trim().toLowerCase();
  if (!t || /\d/.test(t)) return false;
  if (/^(hi+|hey+|hello+|namaste|namaskar|pranam|good\s*(morning|afternoon|evening|night)|ram\s*ram|radhe\s*radhe|salaam|salam|sup|yo)[\s!.,?]*$/i.test(t)) {
    return true;
  }
  if (/\b(kya\s+haal|kaise\s+ho|kaisa\s+hai|how\s+are\s+you|who\s+are\s+you|kaun\s+ho|tum\s+kaun|aap\s+kaun|kya\s+kya\s+kar\s+sakte|what\s+can\s+you\s+do|kaise\s+use\s+kar\w*|kaise\s+kaam\s+karta|samajh\s+nahi\s+(?:aaya|aya|aa)|kuch\s+samajh\s+nahi|thanks?|thank\s+you|shukriya|dhanyavaad|dhanyawad|nice|great|badhiya|mast|badiya)\b/i.test(t)) {
    return true;
  }
  return false;
}

export const GRACEFUL_FALLBACK_MENU =
  "Abhi AI thoda slow/unavailable hai, par aap seedha ye commands use kar sakte hain:\n" +
  "• Receipt: \"Ramesh se 5000 cash mila\"\n" +
  "• Payment: \"Sharma Traders ko 12000 bank diya\"\n" +
  "• Sales: \"Ramesh ko 10000 ka sale\"\n" +
  "• Stock: \"stock add cement 50 bag 380\"\n" +
  "• Reports: \"cash balance\" · \"receivables\" · \"daybook\"\n" +
  "Koi bhi entry bina aapke confirm ke save nahi hogi.";
