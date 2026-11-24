import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import test from "node:test";

import { isValidGstin } from "./gstin";
import { formatPhone, normalizePhone } from "./phone";
import { missingTemplateKeys, renderTemplate } from "./templates";
import { parseWebhook, shouldApplyStatus } from "./whatsapp/parse";
import { verifyMetaSignature } from "./whatsapp/signature";

test("normalizes Indian mobiles and formats them", () => {
  assert.equal(normalizePhone("98200 11223"), "919820011223");
  assert.equal(normalizePhone("+91 98200 11223"), "919820011223");
  assert.equal(normalizePhone("09820011223"), "919820011223");
  assert.equal(formatPhone("919820011223"), "+91 98200 11223");
  assert.equal(normalizePhone("123"), null);
});

test("checks GSTIN shape", () => {
  assert.equal(isValidGstin("27AABCM1234R1ZV"), true);
  assert.equal(isValidGstin("27AABCM1234R0ZV"), false);
  assert.equal(isValidGstin(""), false);
});

test("renders template placeholders and reports blanks", () => {
  const body = "Hello {{1}}, from {{2}}.";
  assert.equal(renderTemplate(body, { "1": "Mehta Traders", "2": "Ananya" }), "Hello Mehta Traders, from Ananya.");
  assert.deepEqual(missingTemplateKeys(body, { "1": "Mehta Traders" }), ["2"]);
});

test("advances delivery status without moving backwards", () => {
  assert.equal(shouldApplyStatus("QUEUED", "SENT"), true);
  assert.equal(shouldApplyStatus("DELIVERED", "SENT"), false);
  assert.equal(shouldApplyStatus("SENT", "FAILED"), true);
  assert.equal(shouldApplyStatus("READ", "FAILED"), false);
  assert.equal(shouldApplyStatus("MOCK", "DELIVERED"), false);
  assert.equal(shouldApplyStatus("RECEIVED", "READ"), false);
});

test("parses a Cloud API text, document, and status payload", () => {
  const parsed = parseWebhook({
    object: "whatsapp_business_account",
    entry: [
      {
        changes: [
          {
            value: {
              contacts: [{ wa_id: "919820011223", profile: { name: "Nikhil Mehta" } }],
              messages: [
                {
                  from: "919820011223",
                  id: "wamid.TEXT",
                  timestamp: "1764000000",
                  type: "text",
                  text: { body: "Sending the sales register." },
                },
                {
                  from: "919833445566",
                  id: "wamid.DOC",
                  timestamp: "1764000100",
                  type: "document",
                  document: {
                    id: "media-1",
                    mime_type: "application/pdf",
                    filename: "HDFC-statement.pdf",
                    sha256: "abc",
                    caption: "October statement",
                  },
                },
              ],
              statuses: [
                {
                  id: "wamid.OUT",
                  status: "failed",
                  recipient_id: "919820011223",
                  errors: [{ title: "Message undeliverable" }],
                },
              ],
            },
          },
        ],
      },
    ],
  });

  assert.equal(parsed.messages.length, 2);
  assert.equal(parsed.messages[0]?.content.kind, "text");
  assert.equal(parsed.messages[0]?.profileName, "Nikhil Mehta");
  assert.equal(parsed.messages[0]?.content.kind === "text" ? parsed.messages[0].content.body : "", "Sending the sales register.");
  const document = parsed.messages[1]?.content;
  assert.equal(document?.kind, "document");
  if (document?.kind === "document") {
    assert.equal(document.media.filename, "HDFC-statement.pdf");
    assert.equal(document.media.mime, "application/pdf");
    assert.equal(document.body, "October statement");
  }
  assert.equal(parsed.statuses[0]?.status, "FAILED");
  assert.equal(parsed.statuses[0]?.error, "Message undeliverable");
});

test("ignores payloads that are not from WhatsApp", () => {
  assert.deepEqual(parseWebhook({ object: "page" }), { messages: [], statuses: [] });
  assert.deepEqual(parseWebhook(null), { messages: [], statuses: [] });
});

test("verifies the Meta webhook signature", () => {
  const body = '{"ok":true}';
  const secret = "app-secret";
  const digest = createHmac("sha256", secret).update(body).digest("hex");
  assert.equal(verifyMetaSignature(body, `sha256=${digest}`, secret), true);
  assert.equal(verifyMetaSignature(body, `sha256=${"0".repeat(digest.length)}`, secret), false);
  assert.equal(verifyMetaSignature(body, "sha1=abc", secret), false);
});
