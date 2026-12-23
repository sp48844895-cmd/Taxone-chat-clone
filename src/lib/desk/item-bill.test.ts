import assert from "node:assert/strict";
import test from "node:test";

import { priceLinesFromSavedRates, type ItemBillLine, type StockPriceRow } from "./item-bill";

const ROWS: StockPriceRow[] = [
  { name: "Glass", aliases: [], unit: "box", hsn: "6089", gstRate: 18, salePrice: 1000, purchasePrice: 1000 },
  { name: "Dairy", aliases: [], unit: "pcs", hsn: "4567", gstRate: 18, salePrice: 80, purchasePrice: 80 },
];

function line(patch: Partial<ItemBillLine>): ItemBillLine {
  return { name: "", qty: null, unit: "", rate: null, gstRate: null, amount: null, ...patch };
}

test("a saved item is priced from its own rate, not asked about", () => {
  const priced = priceLinesFromSavedRates([line({ name: "Dairy", qty: 50 })], ROWS, "sale");
  assert.ok(priced);
  assert.equal(priced.total, 4000);
  assert.equal(priced.lines[0]!.rate, 80);
  assert.equal(priced.lines[0]!.unit, "pcs");
});

test("two saved items in one bill are each priced and summed", () => {
  const priced = priceLinesFromSavedRates([line({ name: "Dairy", qty: 50 }), line({ name: "Glass", qty: 20 })], ROWS, "sale");
  assert.ok(priced);
  assert.equal(priced.total, 24000, "50 x 80 plus 20 x 1000");
  assert.deepEqual(
    priced.lines.map((l) => [l.name, l.qty, l.rate, l.amount]),
    [
      ["Dairy", 50, 80, 4000],
      ["Glass", 20, 1000, 20000],
    ],
  );
});

test("a rate the user stated wins over the saved one", () => {
  const priced = priceLinesFromSavedRates([line({ name: "Dairy", qty: 50, rate: 90 })], ROWS, "sale");
  assert.equal(priced?.total, 4500);
});

test("a purchase uses the purchase rate", () => {
  const rows: StockPriceRow[] = [{ name: "Glass", aliases: [], unit: "box", salePrice: 1200, purchasePrice: 1000 }];
  assert.equal(priceLinesFromSavedRates([line({ name: "Glass", qty: 2 })], rows, "purchase")?.total, 2000);
  assert.equal(priceLinesFromSavedRates([line({ name: "Glass", qty: 2 })], rows, "sale")?.total, 2400);
});

test("an unknown item leaves the bill unpriced so the user is asked once", () => {
  assert.equal(priceLinesFromSavedRates([line({ name: "Sofa", qty: 3 })], ROWS, "sale"), null);
  assert.equal(
    priceLinesFromSavedRates([line({ name: "Dairy", qty: 50 }), line({ name: "Sofa", qty: 3 })], ROWS, "sale"),
    null,
    "a half-priced bill is worse than one question",
  );
});

test("saved HSN and GST ride along with the price", () => {
  const priced = priceLinesFromSavedRates([line({ name: "Glass", qty: 20 })], ROWS, "sale");
  assert.equal(priced?.lines[0]!.hsn, "6089");
  assert.equal(priced?.lines[0]!.gstRate, 18);
});
