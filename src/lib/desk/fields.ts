export const INTAKE_FIELDS = [
  "party",
  "gstin",
  "date",
  "amount",
  "gstRate",
  "invoiceNo",
  "kind",
  "payment",
] as const;

export type IntakeField = (typeof INTAKE_FIELDS)[number];

export type IntakeDraft = {
  party: string;
  gstin: string;
  partyKnown: boolean;
  date: string;
  amount: string;
  gstRate: string;
  invoiceNo: string;
  kind: "" | "SALES" | "PURCHASE";
  payment: string;
};

export function emptyDraft(): IntakeDraft {
  return {
    party: "",
    gstin: "",
    partyKnown: false,
    date: "",
    amount: "",
    gstRate: "",
    invoiceNo: "",
    kind: "",
    payment: "",
  };
}

export function nextMissingField(draft: IntakeDraft): IntakeField | null {
  if (!draft.party) {
    return "party";
  }
  if (!draft.partyKnown && !draft.gstin) {
    return "gstin";
  }
  if (!draft.date) {
    return "date";
  }
  if (!draft.amount) {
    return "amount";
  }
  if (!draft.gstRate) {
    return "gstRate";
  }
  if (!draft.invoiceNo) {
    return "invoiceNo";
  }
  if (!draft.kind) {
    return "kind";
  }
  if (!draft.payment) {
    return "payment";
  }
  return null;
}

export function fieldQuestion(field: IntakeField, language: "HINGLISH" | "HINDI" | "ENGLISH"): string {
  const copy: Record<IntakeField, Record<"HINGLISH" | "HINDI" | "ENGLISH", string>> = {
    party: {
      HINGLISH: "Party ka naam kya hai?",
      HINDI: "पार्टी का नाम क्या है?",
      ENGLISH: "What is the party name?",
    },
    gstin: {
      HINGLISH: "Nayi party ka GSTIN bhejo, ya 'Unregistered' likho.",
      HINDI: "नई पार्टी का GSTIN भेजें, या Unregistered लिखें।",
      ENGLISH: "Send the new party's GSTIN, or reply Unregistered.",
    },
    date: {
      HINGLISH: "Bill ki date kya hai? (DD-MM-YYYY)",
      HINDI: "बिल की तारीख क्या है? (DD-MM-YYYY)",
      ENGLISH: "What is the bill date? (DD-MM-YYYY)",
    },
    amount: {
      HINGLISH: "Total amount kitna hai?",
      HINDI: "कुल राशि कितनी है?",
      ENGLISH: "What is the total amount?",
    },
    gstRate: {
      HINGLISH: "GST rate kitna hai? (jaise 18)",
      HINDI: "GST दर कितनी है? (जैसे 18)",
      ENGLISH: "What is the GST rate? (for example 18)",
    },
    invoiceNo: {
      HINGLISH: "Invoice number kya hai?",
      HINDI: "इनवॉइस नंबर क्या है?",
      ENGLISH: "What is the invoice number?",
    },
    kind: {
      HINGLISH: "Yeh Sales hai ya Purchase?",
      HINDI: "यह Sales है या Purchase?",
      ENGLISH: "Is this Sales or Purchase?",
    },
    payment: {
      HINGLISH: "Payment mode kya hai? Cash, Bank, ya Credit.",
      HINDI: "भुगतान का तरीका क्या है? Cash, Bank, या Credit।",
      ENGLISH: "What is the payment mode? Cash, Bank, or Credit.",
    },
  };
  return copy[field][language];
}
