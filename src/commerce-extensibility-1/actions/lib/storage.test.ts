import { test } from "node:test";
import assert from "node:assert/strict";
import { findAttempt, type HistoryCollection } from "./storage.ts";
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
