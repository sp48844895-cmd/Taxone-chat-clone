import assert from "node:assert/strict";
import test from "node:test";

import { nextMissingField, emptyDraft } from "./desk/fields";
import { confirmWord, parseEntry } from "./desk/parse-entry";
import { classifySelfService } from "./desk/self-service";
import { checkGstin, gstinChecksum, toE164 } from "./identity";
import { decryptSecret, encryptSecret } from "./secrets";
import { mergeWhatsappConfig } from "./whatsapp/config";

test("secrets round-trip and a blank value stays blank", () => {
  const secret = "practiq-public-demo-session-secret";
  const packed = encryptSecret("graph-token", secret);
  assert.equal(decryptSecret(packed, secret), "graph-token");
  assert.equal(packed.includes("graph-token"), false);
  assert.equal(encryptSecret("", secret), "");
});

test("GSTIN checksum, state code, and Unregistered", () => {
  const body = "27AAPFU0939F1Z";
  const gstin = `${body}${gstinChecksum(body)}`;
  const checked = checkGstin(gstin);
  assert.equal(checked.ok, true);
  if (checked.ok) {
    assert.equal(checked.state, "27");
  }
  assert.equal(checkGstin(`${body}A`).ok, false);
  assert.equal(checkGstin("99AAPFU0939F1ZV").ok, false);
  assert.equal(checkGstin("unregistered").ok, true);
});

test("phone numbers become E.164", () => {
  assert.equal(toE164("5556295695"), "+915556295695");
  assert.equal(toE164("+15556295695"), "+15556295695");
  assert.equal(toE164("not-a-phone"), null);
});

test("database WhatsApp settings override env and mock stays mock", () => {
  const merged = mergeWhatsappConfig(
    {
      mode: "mock",
      phoneNumberId: "1544956465360407",
      businessAccountId: "",
      appId: "",
      displayNumber: "",
      accessToken: "db-token",
      verifyToken: "db-verify",
      appSecret: "",
    },
    {
      mode: "live",
      phoneNumberId: "env-phone",
      businessAccountId: "1107839908959373",
      accessToken: "env-token",
      verifyToken: "env-verify",
      appSecret: "env-secret",
    },
  );
  assert.equal(merged.mode, "mock");
  assert.equal(merged.phoneNumberId, "1544956465360407");
  assert.equal(merged.accessToken, "db-token");
  assert.equal(merged.businessAccountId, "1107839908959373");
  assert.equal(merged.appSecret, "env-secret");
  assert.equal(merged.source, "mixed");
});

test("a pasted bill keeps known fields and asks only for the rest", () => {
  const parsed = parseEntry("Party: Mehta Traders sales rs 11800 on 27-11-2026 inv INV-102 gstin unregistered cash");
  assert.equal(parsed.draft.party, "Mehta Traders");
  assert.equal(parsed.draft.kind, "SALES");
  assert.equal(parsed.draft.amount, "11800.00");
  assert.equal(parsed.draft.invoiceNo, "INV-102");
  assert.equal(parsed.draft.gstin, "UNREGISTERED");
  assert.equal(parsed.confident, true);
  const draft = emptyDraft();
  draft.party = "Mehta Traders";
  draft.partyKnown = true;
  assert.equal(nextMissingField(draft), "date");
  assert.equal(confirmWord("Haan"), "yes");
  assert.equal(confirmWord("Nahi"), "no");
});

test("self-service stays on the requested period", () => {
  const ask = classifySelfService("mujhe October 2026 ki sales bhejo", new Date("2026-12-10T00:00:00Z"));
  assert.equal(ask?.kind, "sales");
  assert.equal(ask?.from, "2026-10-01");
  assert.equal(ask?.to, "2026-10-31");
  assert.equal(classifySelfService("hello", new Date()), null);
});
