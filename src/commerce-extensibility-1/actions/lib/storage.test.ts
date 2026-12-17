import { test } from "node:test";
import assert from "node:assert/strict";
import { claimAttempt, findAttempt, isDuplicateKeyError, type HistoryCollection } from "./storage.ts";
import type { DeliveryAttempt } from "./history.ts";

function fakeCollection(rows: DeliveryAttempt[]) {
  const calls: unknown[] = [];
  const collection = {
    // aio-lib-db 1.1.0 throws on a miss; findAttempt must never call it.
    findOne: () => Promise.reject(Object.assign(new Error("Document not found"), { name: "DbError" })),
    find: (filter: Record<string, unknown>) => {
      calls.push(filter);
      const match = rows.filter((r) => r.attempt_id === filter.attempt_id);
      return { limit: (n: number) => ({ toArray: async () => match.slice(0, n) }) };
    },
  } as unknown as HistoryCollection;
  return { collection, calls };
}

test("findAttempt returns null when no attempt exists (no DbError)", async () => {
  const { collection, calls } = fakeCollection([]);
  assert.equal(await findAttempt(collection, "a1"), null);
  assert.deepEqual(calls, [{ attempt_id: "a1" }]);
});

test("findAttempt returns the matching attempt", async () => {
  const row = { attempt_id: "a1", status: "delivered" } as DeliveryAttempt;
  const { collection } = fakeCollection([row]);
  assert.equal(await findAttempt(collection, "a1"), row);
});

// Shape observed from Stage Database Storage for a unique-index conflict on insertOne.
const dupError = () => Object.assign(
  new Error("Request r to v1/collection/c/insertOne failed with code 409: E11000 duplicate key error"),
  { name: "DbError", httpStatusCode: 409 },
);
const row = (over: Partial<DeliveryAttempt> = {}) =>
  ({ attempt_id: "a1", status: "received", updated_at: "t1", ...over }) as DeliveryAttempt;

test("isDuplicateKeyError recognises only unique-index conflicts", () => {
  assert.equal(isDuplicateKeyError(dupError()), true);
  assert.equal(isDuplicateKeyError(Object.assign(new Error("Document not found"), { httpStatusCode: 200 })), false);
  assert.equal(isDuplicateKeyError(new Error("network")), false);
  assert.equal(isDuplicateKeyError(null), false);
});

test("claimAttempt inserts a new attempt and loses on duplicate key", async () => {
  let inserted = 0;
  const collection = {
    insertOne: async () => { if (inserted++ > 0) throw dupError(); return {}; },
  } as unknown as HistoryCollection;
  assert.equal(await claimAttempt(collection, row(), null), true);
  assert.equal(await claimAttempt(collection, row(), null), false);
});

test("claimAttempt rethrows non-duplicate insert errors", async () => {
  const collection = { insertOne: async () => { throw new Error("db down"); } } as unknown as HistoryCollection;
  await assert.rejects(claimAttempt(collection, row(), null), /db down/);
});

test("claimAttempt retakes a previous attempt only if it is unchanged (compare-and-set)", async () => {
  const filters: unknown[] = [];
  let matched = 1;
  const collection = {
    updateOne: async (filter: unknown) => { filters.push(filter); return { matchedCount: matched }; },
  } as unknown as HistoryCollection;
  const previous = row({ status: "failed", updated_at: "t0" });
  assert.equal(await claimAttempt(collection, row({ updated_at: "t2" }), previous), true);
  assert.deepEqual(filters[0], { attempt_id: "a1", status: "failed", updated_at: "t0" });
  matched = 0;
  assert.equal(await claimAttempt(collection, row({ updated_at: "t3" }), previous), false);
});
