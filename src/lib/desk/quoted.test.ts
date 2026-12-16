import assert from "node:assert/strict";
import { test } from "node:test";

import { amountChange, isDeleteReply, readQuotedAction } from "./quoted";
import { parseWebhook } from "../whatsapp/parse";
import { readEdits } from "../money/parse";
import { parseParty } from "./nlu";
import { cleanItemName, matchItem } from "../stock/match";
import { cleanCategoryName, matchCategory, allCategories } from "../money/categories";

test("delete replies are recognised", () => {
  for (const text of ["delete", "Delete", "hata do", "isko delete karo", "ye entry hata do", "remove", "undo"]) assert.equal(isDeleteReply(text), true, text);
  for (const text of ["haan", "delete nahi karna", "petrol 500", "delete kar do sab kuch abhi"]) assert.equal(isDeleteReply(text), false, text);
});

test("amount changes in a reply are read as written", () => {
  assert.equal(amountChange("amount 500 karo"), 500);
  assert.equal(amountChange("amount 350 karo"), 350);
  assert.equal(amountChange("500 karo"), 500);
  assert.equal(amountChange("nahi 500 tha"), 500);
  assert.equal(amountChange("amount 2 lac"), 200000);
  assert.equal(amountChange("haan"), null);
  assert.equal(amountChange("500"), null);
  assert.deepEqual(readQuotedAction("delete"), { kind: "delete" });
  assert.deepEqual(readQuotedAction("amount 500 karo"), { kind: "amount", amount: 500 });
  assert.deepEqual(readQuotedAction("haan"), { kind: "answer" });
});

test("'amount 350 karo' is 350, not 3,50,000", () => {
  assert.deepEqual(readEdits("amount 350 karo", new Date(), []), { amount: 350 });
  assert.deepEqual(readEdits("amount 5k", new Date(), []), { amount: 5000 });
});

test("the webhook keeps the id of the message the customer replied to", () => {
  const payload = {
    object: "whatsapp_business_account",
    entry: [{
      changes: [{
        value: {
          messages: [
            { from: "919999900001", id: "wamid.in.1", timestamp: "1797412742", type: "text", text: { body: "amount 500 karo" }, context: { from: "911234567890", id: "wamid.out.9" } },
            { from: "919999900001", id: "wamid.in.2", timestamp: "1797412743", type: "text", text: { body: "hello" } },
            { from: "919999900001", id: "wamid.in.3", timestamp: "1797412744", type: "interactive", interactive: { type: "button_reply", button_reply: { id: "yes", title: "haan" } }, context: { id: "wamid.out.8" } },
          ],
        },
      }],
    }],
  };
  const parsed = parseWebhook(payload);
  assert.equal(parsed.messages.length, 3);
  assert.equal(parsed.messages[0]!.quotedWaMessageId, "wamid.out.9");
  assert.equal(parsed.messages[1]!.quotedWaMessageId, null);
  assert.equal(parsed.messages[2]!.quotedWaMessageId, "wamid.out.8");
  assert.equal(parsed.messages[2]!.content.body, "haan");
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
