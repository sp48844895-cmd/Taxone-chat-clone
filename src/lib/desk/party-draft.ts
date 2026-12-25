import type { EntryDraft } from "./nlu";
import { partyLookupKey } from "./nlu";
import { isCashParty } from "./items";
import { matchParty, type PartyRecord } from "./party-match";

const BILL_PARTY_KINDS = new Set<EntryDraft["kind"]>(["sale", "purchase", "credit_note", "debit_note"]);

export function partyMatchNeeded(draft: EntryDraft): boolean {
  if (!BILL_PARTY_KINDS.has(draft.kind)) return false;
  if (!draft.party.trim() || isCashParty(draft.party)) return false;
  if (draft.asking === "partyChoice" && draft.partyChoices.length) return false;
  const key = partyLookupKey(draft);
  if (draft.partyFor === key && draft.partyStatus === "existing" && draft.partyId) return false;
  if (draft.partyFor === key && draft.partyStatus === "new") return false;
  return true;
}

/** Links the draft to an existing ledger party or opens the numbered pick list (sale / purchase). */
export function applyPartyMatchToDraft(draft: EntryDraft, parties: PartyRecord[]): { draft: EntryDraft; needsChoice: boolean } {
  if (!partyMatchNeeded(draft)) {
    return { draft, needsChoice: false };
  }
  const key = partyLookupKey(draft);
  const found = matchParty(parties, { name: draft.party, gstin: draft.gstin, phone: draft.phone });
  const cleared: EntryDraft = { ...draft, partyFor: key, partyChoices: [] };

  if (found.kind === "existing") {
    return {
      draft: {
        ...cleared,
        partyId: found.party.id,
        partyStatus: "existing",
        gstin: cleared.gstin || found.party.gstin,
      },
      needsChoice: false,
    };
  }
  if (found.kind === "choose") {
    return {
      draft: {
        ...cleared,
        partyId: "",
        partyStatus: "",
        partyChoices: found.parties.map((party) => ({ id: party.id, name: party.name })),
        asking: "partyChoice",
      },
      needsChoice: true,
    };
  }
  return {
    draft: { ...cleared, partyId: "", partyStatus: "new" },
    needsChoice: false,
  };
}

export type QuickReplyButton = { id: string; title: string };

/** Up to two ledger matches plus "Naya party" (WhatsApp allows three reply buttons). */
export function parsePartyButton(
  body: string,
): { kind: "pick"; intakeId: string; index: number } | { kind: "new"; intakeId: string } | null {
  const raw = body.trim();
  const pick = /^party_pick:([A-Za-z0-9_-]{4,128}):(\d)$/.exec(raw);
  if (pick?.[1] && pick[2] !== undefined) return { kind: "pick", intakeId: pick[1], index: Number(pick[2]) };
  const neu = /^party_new:([A-Za-z0-9_-]{4,128})$/.exec(raw);
  if (neu?.[1]) return { kind: "new", intakeId: neu[1] };
  return null;
}

export function partyChoiceButtons(intakeId: string, choices: { id: string; name: string }[]): QuickReplyButton[] {
  const buttons: QuickReplyButton[] = choices.slice(0, 2).map((choice, index) => ({
    id: "party_pick:" + intakeId + ":" + index,
    title: choice.name.slice(0, 20),
  }));
  if (buttons.length < 3) {
    buttons.push({ id: "party_new:" + intakeId, title: "Naya party" });
  }
  return buttons;
}