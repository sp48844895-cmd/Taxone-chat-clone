/** How this row shows up in the unified Clients list (customer / supplier / both / WhatsApp-only contact). */

export type PartyKind = "CUSTOMER" | "SUPPLIER" | "BOTH" | "CONTACT";

export type BalanceStatus = "receivable" | "payable" | "settled";

export function derivePartyKind(sales: number, purchases: number, entries: number): PartyKind {
  const hasSales = sales > 0.004;
  const hasPurchase = purchases > 0.004;
  if (hasSales && hasPurchase) return "BOTH";
  if (hasSales) return "CUSTOMER";
  if (hasPurchase) return "SUPPLIER";
  if (entries > 0) return "CUSTOMER";
  return "CONTACT";
}

export function deriveBalanceStatus(net: number): BalanceStatus {
  if (net > 0.004) return "receivable";
  if (net < -0.004) return "payable";
  return "settled";
}

export function partyKindLabel(kind: PartyKind): string {
  switch (kind) {
    case "CUSTOMER":
      return "Customer";
    case "SUPPLIER":
      return "Supplier";
    case "BOTH":
      return "Both";
    case "CONTACT":
      return "Contact";
    default: {
      const exhausted: never = kind;
      return exhausted;
    }
  }
}

export function ledgerPartyId(clientId: string, partyId: string, partyName: string): string {
  if (partyId) return partyId;
  return `name:${clientId}:${encodeURIComponent(partyName.trim())}`;
}