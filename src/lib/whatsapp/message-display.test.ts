import assert from "node:assert/strict";
import { test } from "node:test";

import { extractThreadButtons, humanizeMessageBody, isMachineButtonBody } from "./message-display";

test("humanizes purchase confirm button payloads", () => {
  assert.equal(humanizeMessageBody("confirm_stock:cmyipvgzs0002"), "Confirm Stock Update");
  assert.equal(humanizeMessageBody("confirm_stock:cmy1dz7ov00hgqtjzem2i6p1u"), "Confirm Stock Update");
  assert.equal(humanizeMessageBody("skip_gstin:cmy1dz7ov00hgqtjzem2i6p1u"), "Skip GSTIN");
  assert.equal(humanizeMessageBody("confirm_pay:intake1234"), "Confirm Payment");
});

test("leaves normal chat text unchanged", () => {
  assert.equal(humanizeMessageBody("haan"), "haan");
  assert.equal(humanizeMessageBody("purchase from Sharma 59k"), "purchase from Sharma 59k");
});

test("detects machine button bodies", () => {
  assert.equal(isMachineButtonBody("confirm_stock:xyz12345"), true);
  assert.equal(isMachineButtonBody("Confirm Stock Update"), false);
  assert.equal(isMachineButtonBody("save_stock:intakeChair1:table1xx"), true);
  assert.equal(humanizeMessageBody("save_stock:intakeChair1:table1xx"), "Save Stock");
});

test("extracts Save Stock payloads stored under desk option bullets", () => {
  const body = [
    "📦 *Stock (2/3): Computer Table*",
    "Qty: *40 pcs*",
    "",
    "*Options (button dabayein):*",
    "• Save Stock",
    "save_stock:intakeChair1:table1xx",
    "• Edit",
    "edit_stock:intakeChair1:table1xx",
    "• Cancel",
    "cancel_stock:intakeChair1:table1xx",
  ].join("\n");
  const buttons = extractThreadButtons(body);
  assert.deepEqual(
    buttons.map((button) => button.id),
    ["save_stock:intakeChair1:table1xx", "edit_stock:intakeChair1:table1xx", "cancel_stock:intakeChair1:table1xx"],
  );
  assert.doesNotMatch(humanizeMessageBody(body), /save_stock:/);
});