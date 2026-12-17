import assert from "node:assert/strict";
import { test } from "node:test";

import { daySpan, readPeriod } from "./period";
import { classifySelfService } from "./self-service";

const NOW = new Date("2026-12-17T06:00:00Z");

test("a single day: 11 dec, dec 11, 11/12/2026", () => {
  for (const text of ["11 dec ki entries dikhao", "dec 11 ka hisab", "11/12/2026 ki entry", "sirf 11 December ka"]) {
    const period = readPeriod(text, NOW);
    assert.equal(period?.from, "2026-12-11", text);
    assert.equal(period?.to, "2026-12-11", text);
  }
});

test("days of a month: 1-15 dec, 16-31, 1 se 15 december", () => {
  assert.deepEqual(pick(readPeriod("1-15 dec ki entries", NOW)), ["2026-12-01", "2026-12-15"]);
  assert.deepEqual(pick(readPeriod("16-31 ka hisab", NOW)), ["2026-12-16", "2026-12-31"]);
  assert.deepEqual(pick(readPeriod("1 se 15 december tak", NOW)), ["2026-12-01", "2026-12-15"]);
  assert.deepEqual(pick(readPeriod("16-30 nov ki sale", NOW)), ["2026-11-16", "2026-11-30"]);
  assert.deepEqual(pick(readPeriod("16-31 nov", NOW)), ["2026-11-16", "2026-11-30"]);
  assert.deepEqual(pick(readPeriod("1 dec se 10 dec tak ki entries", NOW)), ["2026-12-01", "2026-12-10"]);
});

test("a full date is never read as a day range", () => {
  assert.equal(daySpan("01-12-2026 ki entry", NOW), null);
  assert.deepEqual(pick(readPeriod("01-12-2026 ki entry", NOW)), ["2026-12-01", "2026-12-01"]);
  // Without a month, "11-12" stays a date question, not days 11 to 12.
  assert.equal(daySpan("11-12 ka", NOW), null);
});

test("relative periods and month names", () => {
  assert.deepEqual(pick(readPeriod("aaj ki entries", NOW)), ["2026-12-17", "2026-12-17"]);
  assert.deepEqual(pick(readPeriod("kal ka hisab", NOW)), ["2026-12-16", "2026-12-16"]);
  assert.deepEqual(pick(readPeriod("pichle mahine ki sale", NOW)), ["2026-11-01", "2026-11-30"]);
  assert.deepEqual(pick(readPeriod("nov ki purchase", NOW)), ["2026-11-01", "2026-11-30"]);
  assert.deepEqual(pick(readPeriod("pichle 7 din", NOW)), ["2026-12-11", "2026-12-17"]);
  assert.equal(readPeriod("Ramesh ka hisab", NOW), null);
  assert.equal(readPeriod("main may aaunga", NOW), null);
});

test("reports use the asked days too", () => {
  const ask = classifySelfService("1-15 dec sales report", NOW);
  assert.equal(ask?.from, "2026-12-01");
  assert.equal(ask?.to, "2026-12-15");
  const day = classifySelfService("11 dec ka outstanding", NOW);
  assert.equal(day?.from, "2026-12-11");
  assert.equal(day?.to, "2026-12-11");
});

function pick(period: { from: string; to: string } | null): [string, string] | null {
  return period ? [period.from, period.to] : null;
}
