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
