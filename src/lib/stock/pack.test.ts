import assert from "node:assert/strict";
import { test } from "node:test";

import { readFreeItem, readItemSpec, readSpecEdit, readStockCommand, applySpecEdit, type ItemSpec } from "./parse";
import { specFromAi } from "./pack";
import { qtyText, specText, StockRow, itemCard, stockValue } from "./report";
import { convertUnits, qtyWithPack, rateToItem, rateWithPack, toItemQty } from "./units";

const now = new Date("2026-12-15T10:00:00+05:30");
const cement = { id: "1", name: "Cement", aliases: [], unit: "kg" };

const rupees = (value: number) => "₹" + value;

function must(spec: ItemSpec | null): ItemSpec {
  assert.ok(spec);
  return spec;
}

test("unit conversion: kg / g, ltr / ml, dozen / pcs", () => {
  assert.equal(convertUnits(1500, "g", "kg"), 1.5);
  assert.equal(convertUnits(2, "kg", "g"), 2000);
  assert.equal(convertUnits(500, "ml", "ltr"), 0.5);
  assert.equal(convertUnits(2, "ltr", "ml"), 2000);
  assert.equal(convertUnits(2, "dozen", "pcs"), 24);
  assert.equal(convertUnits(6, "pcs", "dozen"), 0.5);
  assert.equal(convertUnits(1, "kg", "ltr"), null);
  assert.equal(convertUnits(1, "bag", "kg"), null);
  assert.equal(toItemQty(500, "g", { unit: "kg" }), 0.5);
  assert.equal(toItemQty(3, "bag", { unit: "kg" }), null);
});

test("pack conversion: bag = 30 kg", () => {
  const info = { unit: "kg", packUnit: "bag", packSize: 30, ratePer: "pack" };
  assert.equal(toItemQty(10, "bag", info), 300);
  assert.equal(toItemQty(300, "kg", info), 300);
  assert.equal(toItemQty(300, "", info), 300);
  assert.equal(toItemQty(30000, "g", info), 30);
  assert.equal(qtyWithPack(1200, info), "40 bag (1,200 kg)");
  assert.equal(qtyWithPack(1170, info), "39 bag (1,170 kg)");
  assert.equal(qtyWithPack(35, info), "1 bag + 5 kg (35 kg)");
  assert.equal(qtyWithPack(5, info), "5 kg");
  assert.equal(qtyWithPack(-60, info), "-2 bag (-60 kg)");
  assert.equal(qtyWithPack(1200, { ...info, ratePer: "unit" }), "1,200 kg (40 bag)");
  assert.equal(rateWithPack(250, info, rupees), "₹250/bag (≈ ₹8.33/kg)");
  assert.equal(rateWithPack(8, { ...info, ratePer: "unit" }, rupees), "₹8/kg (≈ ₹240/bag)");
  assert.equal(rateToItem(300, "bag", info), 300);
  assert.equal(rateToItem(10, "kg", info), 300);
  assert.equal(rateToItem(260, "", info), 260);
  assert.equal(rateToItem(300, "bag", { ...info, ratePer: "unit" }), 10);
});

test("the live message: Cement 1200kg,  30kg per bag  per bag 250 rupaye", () => {
  const text = "Cement 1200kg,  30kg per bag  per bag 250 rupaye";
  const free = must(readFreeItem(text));
  assert.deepEqual([free.name, free.unit, free.packUnit, free.packSize, free.ratePer, free.salePrice, free.opening], ["Cement", "kg", "bag", 30, "pack", 250, 1200]);
  const command = readStockCommand(text, [], now);
  assert.equal(command?.kind, "add_item");
  const reply = specText(free);
  assert.match(reply, /Naam: \*Cement\*/);
  assert.match(reply, /Unit: \*bag\* \(1 bag = 30 kg\)/);
  assert.match(reply, /Sale rate: ₹250(\.00)?\/bag \(≈ ₹8\.33\/kg\)/);
  assert.match(reply, /Opening stock: 40 bag \(1,200 kg\)/);
});

test("free-form phrasings with any order and punctuation", () => {
  const same = (text: string) => {
    const spec = must(readFreeItem(text));
    // The item name is kept as typed ("cement" stays "cement").
    assert.deepEqual([spec.name, spec.unit, spec.packUnit, spec.packSize, spec.salePrice, spec.opening, spec.ratePer], [text.startsWith("cement") ? "cement" : "Cement", "kg", "bag", 30, 250, 1200, "pack"], text);
  };
  same("Cement 1200kg, 30kg per bag, per bag 250 rupaye");
  same("cement 1200 kg 30 kg per bag 250 rs per bag");
  same("Cement 30kg ka bag 250 rs per bag stock 1200 kg");
  same("Cement,1200 kg;   30 kg ka bag;   250 rupaye per bag");
  same("Cement 1 bag = 30 kg  250 rs per bag  1200 kg");
  same("Cement 250/bag 30kg per bag 1200kg");
  same("Cement per bag 250 rupaye 30 kg per bag 1200 kg");
  same("cement 1200kg bag me 30 kg, bag ka rate 250");
  same("Cement 30 kg wala bag, 250 rs per bag, 1200 kg");
});

test("rate per kg on a pack item, and per-unit rates without a pack", () => {
  const perKg = must(readFreeItem("Cement 1200 kg 30 kg per bag 8 rs per kg"));
  assert.deepEqual([perKg.ratePer, perKg.salePrice, perKg.unit], ["unit", 8, "kg"]);
  assert.equal(specText(perKg).includes("₹8"), true);
  const rice = must(readItemSpec("Rice 50 kg 40 rs per kg"));
  assert.deepEqual([rice.unit, rice.salePrice, rice.opening, rice.packUnit, rice.ratePer], ["kg", 40, 50, "", "unit"]);
  const grams = must(readItemSpec("Atta 2000 g 50 rs per kg"));
  assert.deepEqual([grams.unit, grams.salePrice, grams.opening], ["kg", 50, 2]);
  const oil = must(readItemSpec("Oil 500 ml 90 rs per ltr"));
  assert.deepEqual([oil.unit, oil.salePrice, oil.opening], ["ltr", 90, 0.5]);
  const old = must(readItemSpec("Cement 250 rs 1200 bag"));
  assert.deepEqual([old.unit, old.salePrice, old.opening, old.packUnit], ["bag", 250, 1200, ""]);
  const surf = must(readItemSpec("Surf Excel 1kg 100 rs 50 pcs"));
  assert.deepEqual([surf.name, surf.unit, surf.opening], ["Surf Excel 1kg", "pcs", 50]);
});

test("a pack size that is not known yet is asked for", () => {
  const spec = must(readItemSpec("Atta 1200 kg 250 per bag"));
  assert.deepEqual([spec.unit, spec.packUnit, spec.packSize, spec.ratePer], ["kg", "bag", null, "pack"]);
  assert.match(specText(spec), /1 bag me kitna kg\?/);
  assert.match(specText(spec), /₹250\/bag/);
  const fixed = applySpecEdit(spec, must({ packUnit: "bag", packSize: 50, unit: "kg" } as never));
  assert.equal(fixed.packSize, 50);
  assert.match(specText(fixed), /Opening stock: 24 bag \(1,200 kg\)/);
});

test("corrections: 30 kg ka bag, bag 50 kg, rate 260 per bag", () => {
  const draft = must(readItemSpec("Cement 250 rs 1200 bag"));
  const sized = applySpecEdit(draft, readSpecEdit("30 kg ka bag")!);
  assert.deepEqual([sized.unit, sized.packUnit, sized.packSize, sized.opening, sized.salePrice, sized.ratePer], ["kg", "bag", 30, 36000, 250, "pack"]);
  const resized = applySpecEdit(sized, readSpecEdit("bag 50 kg")!);
  assert.deepEqual([resized.packSize, resized.opening, resized.unit], [50, 36000, "kg"]);
  const rate = applySpecEdit(resized, readSpecEdit("rate 260 per bag")!);
  assert.deepEqual([rate.salePrice, rate.ratePer], [260, "pack"]);
  const perKg = applySpecEdit(rate, readSpecEdit("rate 5 per kg")!);
  assert.deepEqual([perKg.salePrice, perKg.ratePer], [5, "unit"]);
  const stock = applySpecEdit(rate, readSpecEdit("stock 40 bag")!);
  assert.equal(stock.opening, 2000);
  const unitBag = applySpecEdit(perKg, readSpecEdit("unit bag")!);
  assert.equal(unitBag.ratePer, "pack");
  const noPack = must(readItemSpec("Cement 1200 kg 250 rs"));
  const asked = applySpecEdit(noPack, readSpecEdit("rate 260 per bag")!);
  assert.deepEqual([asked.packUnit, asked.packSize, asked.ratePer], ["bag", null, "pack"]);
});

test("stock in / out in either unit, and corrections on an existing item", () => {
  const out = readStockCommand("10 bag cement becha", [cement], now);
  assert.deepEqual(out && out.kind === "move" ? [out.dir, out.qty, out.unit, out.name] : null, ["OUT", 10, "bag", "Cement"]);
  const aaya = readStockCommand("300 kg cement aaya", [cement], now);
  assert.deepEqual(aaya && aaya.kind === "move" ? [aaya.dir, aaya.qty, aaya.unit] : null, ["IN", 300, "kg"]);
  const bad = readStockCommand("cement 2 bag kharab", [cement], now);
  assert.deepEqual(bad && bad.kind === "move" ? [bad.dir, bad.qty, bad.unit, bad.reason] : null, ["OUT", 2, "bag", "Damaged"]);
  const size = readStockCommand("cement 30 kg ka bag", [cement], now);
  assert.deepEqual(size, { kind: "set", name: "Cement", field: "pack", value: "bag|30|kg" });
  assert.deepEqual(readStockCommand("cement bag 50 kg", [cement], now), { kind: "set", name: "Cement", field: "pack", value: "bag|50|kg" });
  assert.deepEqual(readStockCommand("cement rate 260 per bag", [cement], now), { kind: "set", name: "Cement", field: "salePrice", value: 260, per: "bag" });
  assert.deepEqual(readStockCommand("item rate Cement 260 per bag", [cement], now), { kind: "set", name: "Cement", field: "salePrice", value: 260, per: "bag" });
  // A party sale is still a bill, not a manual stock entry.
  assert.equal(readStockCommand("Ramesh ko 10 bag cement becha 3500", [cement], now), null);
  assert.equal(readStockCommand("ramesh ko 5000 becha", [cement], now), null);
});

test("stock value and the item card use per-base rates and show both units", () => {
  const row: StockRow = { id: "1", name: "Cement", unit: "kg", packUnit: "bag", packSize: 30, ratePer: "pack", hsn: "", gstRate: 0, sku: "", category: "", aliases: [], purchasePrice: 240, salePrice: 250, openingStock: 1200, lowStock: 0, current: 1200, value: 9600, low: false };
  assert.equal(stockValue([row]).value, 9600);
  assert.equal(stockValue([row]).saleValue, 10000);
  assert.equal(qtyText(1200, row), "40 bag (1,200 kg)");
  assert.equal(qtyText(1200, "kg"), "1,200 kg");
  const card = itemCard(row);
  assert.match(card, /Stock: \*40 bag \(1,200 kg\)\*/);
  assert.match(card, /Pack: 1 bag = 30 kg/);
  assert.match(card, /Sale rate: .*250.*\/bag \(≈ .*8\.33.*\/kg\)/);
});

test("the model's reading of a pack message is checked before it is used", () => {
  const spec = specFromAi({ name: "Cement", unit: "kg", packUnit: "bag", packSize: 30, ratePer: "pack", openUnit: "kg", salePrice: 250, opening: 1200 });
  assert.deepEqual([spec.unit, spec.packUnit, spec.packSize, spec.ratePer, spec.opening], ["kg", "bag", 30, "pack", 1200]);
  const inBags = specFromAi({ name: "Cement", unit: "kg", packUnit: "bag", packSize: 30, ratePer: "pack", openUnit: "bag", salePrice: 250, opening: 40 });
  assert.equal(inBags.opening, 1200);
  const nonsense = specFromAi({ name: "Cement", unit: "bag", packUnit: "bag", packSize: 30, salePrice: 250, opening: 5 });
  assert.deepEqual([nonsense.packUnit, nonsense.packSize, nonsense.unit], ["", null, "bag"]);
});
