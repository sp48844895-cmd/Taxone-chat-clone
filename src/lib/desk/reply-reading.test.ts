import assert from "node:assert/strict";
import { test } from "node:test";

import { parseWebhook } from "../whatsapp/parse";
import { readEdits } from "../money/parse";
import { parseParty } from "./nlu";
import { cleanItemName, matchItem } from "../stock/match";
import { cleanCategoryName, matchCategory, allCategories } from "../money/categories";

test("'amount 350 karo' is 350, not 3,50,000", () => {
  assert.deepEqual(readEdits("amount 350 karo", new Date(), []), { amount: 350 });
  assert.deepEqual(readEdits("amount 5k", new Date(), []), { amount: 5000 });
});

test("a tap on a reply button is read as its title", () => {
  const payload = {
    object: "whatsapp_business_account",
    entry: [{
      changes: [{
        value: {
          messages: [
            { from: "919999900001", id: "wamid.in.3", timestamp: "1797412744", type: "interactive", interactive: { type: "button_reply", button_reply: { id: "yes", title: "haan" } } },
          ],
        },
      }],
    }],
  };
  const parsed = parseWebhook(payload);
  assert.equal(parsed.messages.length, 1);
  assert.equal(parsed.messages[0]!.content.body, "haan");
  const haan = parsed.messages[0]!.content;
  assert.equal(haan.kind, "text");
  if (haan.kind === "text") assert.equal(haan.buttonPayload, undefined);
});

test("Save Stock taps keep save_stock payload separate from the visible title", () => {
  const payload = {
    object: "whatsapp_business_account",
    entry: [{
      changes: [{
        value: {
          messages: [{
            from: "919999900001",
            id: "wamid.in.save.1",
            timestamp: "1797412746",
            type: "interactive",
            interactive: {
              type: "button_reply",
              button_reply: { id: "save_stock:intakeChair1:table1xx", title: "Save Stock" },
            },
          }],
        },
      }],
    }],
  };
  const parsed = parseWebhook(payload);
  const content = parsed.messages[0]!.content;
  assert.equal(content.kind, "text");
  if (content.kind !== "text") return;
  assert.equal(content.body, "Save Stock");
  assert.equal(content.buttonPayload, "save_stock:intakeChair1:table1xx");
});

test("purchase confirm taps keep payload separate from display title", () => {
  const payload = {
    object: "whatsapp_business_account",
    entry: [{
      changes: [{
        value: {
          messages: [{
            from: "919999900001",
            id: "wamid.in.4",
            timestamp: "1797412745",
            type: "interactive",
            interactive: {
              type: "button_reply",
              button_reply: { id: "confirm_stock:intake1234", title: "Confirm Stock Update" },
            },
          }],
        },
      }],
    }],
  };
  const parsed = parseWebhook(payload);
  const content = parsed.messages[0]!.content;
  assert.equal(content.kind, "text");
  if (content.kind !== "text") return;
  assert.equal(content.body, "Confirm Stock Update");
  assert.equal(content.buttonPayload, "confirm_stock:intake1234");
});

test("names are kept exactly as typed", () => {
  assert.equal(parseParty("sale to ramesh traders rs 100"), "ramesh traders");
  assert.equal(cleanItemName("iPhone cover"), "iPhone cover");
  assert.equal(cleanItemName("cement"), "cement");
  assert.equal(cleanCategoryName("chai nashta"), "chai nashta");
  assert.equal(matchCategory("food", allCategories("EXPENSE", [])), "");
  assert.equal(matchCategory("fuel", allCategories("EXPENSE", [])), "Fuel");
});

test("a similar item name is a choice, not a silent match", () => {
  const items = [{ id: "1", name: "Maggi", aliases: [], unit: "pcs" }, { id: "2", name: "Cement", aliases: [], unit: "bag" }];
  assert.equal(matchItem("Magi", items).kind, "ambiguous");
  assert.equal(matchItem("maggi", items).kind, "match");
});
