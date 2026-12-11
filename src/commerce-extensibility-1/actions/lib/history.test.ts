import test from "node:test";
import assert from "node:assert/strict";
import {
  ATTEMPT_ID_INDEX, CUSTOMER_HISTORY_INDEX, attemptId, customerKey, ensureHistoryIndexes, parseCustomerId, toEventTime,
} from "./history.ts";

test("parseCustomerId accepts only positive integer IDs", () => {
  assert.equal(parseCustomerId("42"), "42");
  assert.equal(parseCustomerId(" 7 "), "7");
  assert.equal(parseCustomerId(42), "42");
  for (const bad of ["0", "-1", "1.5", "abc", "", "12345678901", "1e3", 1.5, null, undefined, {}, ["1"]]) {
    assert.equal(parseCustomerId(bad), null, `accepted ${JSON.stringify(bad)}`);
  }
});

test("customerKey is deterministic, keyed and does not contain the ID", () => {
  const a = customerKey("42", "s1");
  assert.equal(a, customerKey("42", "s1"));
  assert.notEqual(a, customerKey("42", "s2"));
  assert.notEqual(a, customerKey("43", "s1"));
  assert.match(a, /^[0-9a-f]{64}$/);
});

test("attemptId is deterministic per customer key and event time", () => {
  const id = attemptId("k", "2026-01-01T01:02:03.000Z");
  assert.equal(id, attemptId("k", "2026-01-01T01:02:03.000Z"));
  assert.notEqual(id, attemptId("k", "2026-01-01T01:02:04.000Z"));
  assert.notEqual(id, attemptId("k2", "2026-01-01T01:02:03.000Z"));
});

test("toEventTime normalises Commerce and ISO timestamps", () => {
  assert.equal(toEventTime("2026-01-01 01:02:03"), "2026-01-01T01:02:03.000Z");
  assert.equal(toEventTime("2026-01-01T01:02:03Z"), "2026-01-01T01:02:03.000Z");
  assert.equal(toEventTime("nope"), null);
});

test("ensureHistoryIndexes creates a unique attempt index and a newest-first customer index", async () => {
  const calls: unknown[] = [];
  await ensureHistoryIndexes({ createIndex: async (spec, options) => { calls.push([spec, options]); } });
  assert.deepEqual(calls, [
    [{ attempt_id: 1 }, { unique: true, name: ATTEMPT_ID_INDEX }],
    [{ customer_key: 1, event_time: -1 }, { name: CUSTOMER_HISTORY_INDEX }],
  ]);
});
