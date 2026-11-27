import type { VoucherKind } from "@/lib/tally/mapping";

export type SuggestionSource = "LEARNED" | "MOCK_AI";

export type LedgerSuggestion = {
  ledger: string;
  voucherKind: VoucherKind;
  source: SuggestionSource;
  note: string;
};

const GENERIC = new Set([
  "UPI", "NEFT", "IMPS", "RTGS", "CR", "DR", "REF", "PAYMENT", "TRANSFER",
  "FROM", "BANK", "ATM", "WDL", "CREDIT", "DEBIT", "ACH", "INR", "P2A",
]);

export function memoryToken(narration: string): string | null {
  const tokens = narration.toUpperCase().split(/[^A-Z0-9]+/).filter((token) => token.length >= 4 && !GENERIC.has(token));
  return tokens[0] ?? null;
}

export function suggestLedger(
  narration: string,
  memory: { token: string; ledger: string }[],
): LedgerSuggestion {
  const upper = narration.toUpperCase();
  const learned = memory.find((item) => upper.includes(item.token.toUpperCase()));
  if (learned) {
    return {
      ledger: learned.ledger,
      voucherKind: kindFor(upper, learned.ledger),
      source: "LEARNED",
      note: `Matched a ledger you confirmed earlier for “${learned.token}”.`,
    };
  }
  return mockAi(upper);
}

function mockAi(narration: string): LedgerSuggestion {
  if (/CASH DEPOSIT|SELF TRF|TRF TO CASH|CONTRA|TRANSFER TO CASH/.test(narration)) {
    return suggestion("Cash", "CONTRA", "Mock AI: this looks like cash moving against the bank, so it is a contra.");
  }
  if (/ATM WDL|CASH WDL|CASH WITHDRAWAL/.test(narration)) {
    return suggestion("Cash", "CONTRA", "Mock AI: an ATM withdrawal is cash withdrawn from the bank.");
  }
  if (/GST|CBDT|INCOME TAX|TDS/.test(narration)) {
    return suggestion("Duties & Taxes", "PAYMENT", "Mock AI: the narration mentions a tax payment.");
  }
  if (/INTEREST|INT\.PD/.test(narration)) {
    return suggestion("Interest Received", "RECEIPT", "Mock AI: bank interest credited to the account.");
  }
  if (/BANK CHARGE|SMS CHARGE|CHARGES/.test(narration)) {
    return suggestion("Bank Charges", "PAYMENT", "Mock AI: a bank fee debited from the account.");
  }
  if (/SALARY/.test(narration)) {
    return suggestion("Salary", "RECEIPT", "Mock AI: a salary credit. Change this if the client is the employer.");
  }
  if (/RENT/.test(narration)) {
    return suggestion("Rent", narrationHasCredit(narration) ? "RECEIPT" : "PAYMENT", "Mock AI: the narration mentions rent.");
  }
  if (/SWIGGY|ZOMATO/.test(narration)) {
    return suggestion("Staff Welfare", "PAYMENT", "Mock AI: a food delivery UPI payment.");
  }
  const party = partyName(narration);
  if (party && /CR|CREDIT/.test(narration)) {
    return suggestion(party, "RECEIPT", `Mock AI: money received, suggested party “${party}”.`);
  }
  if (party) {
    return suggestion(party, "PAYMENT", `Mock AI: money paid, suggested party “${party}”.`);
  }
  return suggestion("Suspense", narrationHasCredit(narration) ? "RECEIPT" : "PAYMENT", "Mock AI: no rule matched. Pick the ledger before posting.");
}

export function kindFromAmounts(debit: string, credit: string, narration: string): VoucherKind {
  const suggested = suggestLedger(narration, []);
  if (suggested.voucherKind === "CONTRA") {
    return "CONTRA";
  }
  return debit ? "PAYMENT" : credit ? "RECEIPT" : suggested.voucherKind;
}

function suggestion(ledger: string, voucherKind: VoucherKind, note: string): LedgerSuggestion {
  return { ledger, voucherKind, source: "MOCK_AI", note };
}

function kindFor(narration: string, ledger: string): VoucherKind {
  if (/CASH|CONTRA|ATM WDL|SELF TRF/.test(narration) || ledger === "Cash") {
    return "CONTRA";
  }
  return narrationHasCredit(narration) ? "RECEIPT" : "PAYMENT";
}

function narrationHasCredit(narration: string): boolean {
  return /\bCR\b|CREDIT|INT\.PD|DEPOSIT/.test(narration);
}

function partyName(narration: string): string | null {
  const neft = narration.match(/(?:NEFT|IMPS|RTGS)[^A-Z0-9]+(?:CR|DR|CREDIT|P2A)?[^A-Z0-9]*([A-Z][A-Z ]{3,})/);
  const raw = neft?.[1]?.trim();
  if (!raw) {
    return null;
  }
  const cleaned = raw.replace(/\b(INV|PAYMENT|RECEIPT|CREDIT|DEBIT)\b/g, "").trim();
  return cleaned.length >= 4 ? toTitle(cleaned) : null;
}

function toTitle(value: string): string {
  return value
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .map((word) => word.slice(0, 1).toUpperCase() + word.slice(1))
    .join(" ");
}
