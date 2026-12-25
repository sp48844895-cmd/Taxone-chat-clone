import assert from "node:assert/strict";
import { test } from "node:test";

import { matchParty, partyKey, partyUpdates, pickParty, type PartyRecord } from "./party-match";

const party = (id: string, name: string, gstin = "", phone = ""): PartyRecord => ({ id, name, gstin, phone, email: "" });
const BOOK = [party("p1", "Ayush Enterprises Pvt Ltd"), party("p2", "Sharma Steel", "22AAAAA0000A1Z5", "9876543210"), party("p3", "Gupta Kirana Store")];

test("name variants of the same party give the same key", () => {
  assert.equal(partyKey("Ayush Ent."), "ayush enterprises");
  assert.equal(partyKey("ayush enterprises"), "ayush enterprises");
  assert.equal(partyKey("M/s Ayush Enterprises Pvt. Ltd."), "ayush enterprises");
});

test("finds the existing party by name variants, GSTIN or phone", () => {
  for (const name of ["Ayush Ent.", "ayush enterprises", "AYUSH ENTERPRISES PVT LTD"]) {
    const found = matchParty(BOOK, { name });
    assert.equal(found.kind, "existing", name);
    assert.equal(found.kind === "existing" && found.party.id, "p1", name);
  }
  const byGstin = matchParty(BOOK, { name: "Some Other Name", gstin: "22aaaaa0000a1z5" });
  assert.equal(byGstin.kind === "existing" && byGstin.by, "gstin");
  const byPhone = matchParty(BOOK, { name: "S Steel", phone: "+91 98765 43210" });
  assert.equal(byPhone.kind === "existing" && byPhone.party.id, "p2");
});

test("a name that only looks like an existing party is asked about, not swapped in", () => {
  for (const name of ["Ayush", "Ayush Enterprses", "Sharma Steal"]) {
    const found = matchParty(BOOK, { name });
    assert.equal(found.kind, "choose", name);
  }
});

test("no match means a new party, several close ones means ask", () => {
  assert.equal(matchParty(BOOK, { name: "Ramesh Traders" }).kind, "new");
  const many = matchParty([...BOOK, party("p4", "Ayush Enterprises Raipur")], { name: "Ayush" });
  assert.equal(many.kind, "choose");
  assert.deepEqual(many.kind === "choose" && many.parties.map((item) => item.id), ["p1", "p4"]);
  const trio = matchParty(
    [party("e1", "Ayush Enterprises"), party("a1", "Ayush Agricare"), party("a0", "Ayush")],
    { name: "Ayush" },
  );
  assert.equal(trio.kind, "choose");
  assert.equal(trio.kind === "choose" && trio.parties.length, 3);
  const choices = [{ id: "p1", name: "Ayush Enterprises Pvt Ltd" }, { id: "p4", name: "Ayush Enterprises Raipur" }];
  assert.equal(pickParty("2", choices), "p4");
  assert.equal(pickParty("naya", choices), "new");
  assert.equal(pickParty("ayush enterprises raipur", choices), "p4");
});

test("new details are added without overwriting existing ones unless asked", () => {
  assert.deepEqual(partyUpdates(BOOK[0]!, { phone: "9123456789", gstin: "22BBBBB1111B1Z5" }), { phone: "9123456789", gstin: "22BBBBB1111B1Z5", state: "22" });
  assert.deepEqual(partyUpdates(BOOK[1]!, { phone: "9000000000" }), {});
  assert.deepEqual(partyUpdates(BOOK[1]!, { phone: "9000000000" }, true), { phone: "9000000000" });
});
