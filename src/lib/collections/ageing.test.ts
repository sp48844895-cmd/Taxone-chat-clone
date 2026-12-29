import test from "node:test";
import assert from "node:assert/strict";

import { ageBuckets, DEFAULT_REMINDER_POLICY, isStopMessage, parseCollectionCommand, skipReason, type ReminderCandidate } from "./ageing";

test("each unpaid bill falls into the bucket of its own age", () => {
  const b = ageBuckets(
    [
      { number: "A", date: "2026-11-25", pendingPaise: 100 },
      { number: "B", date: "2026-10-31", pendingPaise: 200 },
      { number: "C", date: "2026-10-30", pendingPaise: 400 },
      { number: "D", date: "2026-09-15", pendingPaise: 800 },
      { number: "E", date: "2026-01-01", pendingPaise: 1600 },
      { number: "F", date: "2026-11-01", pendingPaise: 0 },
    ],
    "2026-11-30",
  );
  assert.deepEqual([b.d0_30, b.d31_60, b.d61_90, b.d90plus, b.totalPaise], [300, 400, 800, 1600, 3100]);
  assert.equal(b.oldestDate, "2026-01-01");
  assert.equal(b.daysOverdue, 333);
});

test("a party is reminded only when it agreed, is overdue enough and was not reminded lately", () => {
  const ok: ReminderCandidate = { phone: "919811122233", allowed: true, optedOut: false, totalPaise: 5_000_00, daysOverdue: 20, lastSentOn: "" };
  const today = "2026-11-30";
  assert.equal(skipReason(ok, DEFAULT_REMINDER_POLICY, today), null);
  assert.match(skipReason({ ...ok, allowed: false }, DEFAULT_REMINDER_POLICY, today) ?? "", /not agreed/);
  assert.match(skipReason({ ...ok, phone: "" }, DEFAULT_REMINDER_POLICY, today) ?? "", /No phone/);
  assert.match(skipReason({ ...ok, daysOverdue: 3 }, DEFAULT_REMINDER_POLICY, today) ?? "", /Not overdue/);
  assert.match(skipReason({ ...ok, totalPaise: 50_00 }, DEFAULT_REMINDER_POLICY, today) ?? "", /minimum/);
  assert.match(skipReason({ ...ok, lastSentOn: "2026-11-27" }, DEFAULT_REMINDER_POLICY, today) ?? "", /Reminded 3 day/);
  assert.equal(skipReason({ ...ok, lastSentOn: "2026-11-20" }, DEFAULT_REMINDER_POLICY, today), null);
  // A STOP outranks everything, including the party having agreed earlier.
  assert.match(skipReason({ ...ok, optedOut: true }, DEFAULT_REMINDER_POLICY, today) ?? "", /Asked not/);
});

test("stop messages and owner commands are read exactly", () => {
  for (const text of ["STOP", "stop.", "unsubscribe", "band karo", "reminder mat bhejo", "mat bhejo"]) assert.equal(isStopMessage(text), true, text);
  for (const text of ["stop loss kya hai", "Ramesh ko reminder bhejo", "ok"]) assert.equal(isStopMessage(text), false, text);
  assert.deepEqual(parseCollectionCommand("reminders"), { action: "prepare" });
  assert.deepEqual(parseCollectionCommand("Send reminders 12"), { action: "send", seq: 12 });
  assert.deepEqual(parseCollectionCommand("cancel reminders #7"), { action: "cancel", seq: 7 });
  assert.equal(parseCollectionCommand("send reminders"), null);
  assert.equal(parseCollectionCommand("Ramesh ko payment reminder bhejo"), null);
});
