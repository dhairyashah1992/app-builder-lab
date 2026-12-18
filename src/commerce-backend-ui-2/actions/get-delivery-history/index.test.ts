import test from "node:test";
import assert from "node:assert/strict";
import { createHistoryHandler, DEFAULT_LIMIT, MAX_LIMIT, menuRequiresAcl, type HistoryFilter } from "./index.ts";
import { customerKey, type DeliveryAttempt } from "../../../commerce-extensibility-1/actions/lib/history.ts";

const SECRET = "test-secret";
const KEY = customerKey("42", SECRET);

const row = (i: number, over: Partial<DeliveryAttempt> = {}): DeliveryAttempt => ({
  attempt_id: `a${i}`, customer_key: KEY, status: "delivered", capture_id: `cap-${i}`,
  event_time: new Date(Date.UTC(2026, 0, 1, 0, 0, 60 - i)).toISOString(),
  completed_at: null, error_category: null, updated_at: "2026-01-01T00:00:00.000Z", ...over,
});

function harness(opts: { rows?: DeliveryAttempt[]; access?: boolean | "throw"; queryFails?: boolean } = {}) {
  const queries: { filter: HistoryFilter; limit: number }[] = [];
  const logs: unknown[] = [];
  const handler = createHistoryHandler({
    checkAccess: async () => { if (opts.access === "throw") throw new Error("401"); return opts.access ?? true; },
    query: async (_p, filter, limit) => {
      queries.push({ filter, limit });
      if (opts.queryFails) throw new Error("db down");
      return (opts.rows ?? []).slice(0, limit);
    },
    log: (r) => logs.push(r),
  });
  const run = (p: Record<string, unknown> = {}) => handler({ CUSTOMER_KEY_SECRET: SECRET, customer_id: "42", ...p });
  return { run, queries, logs };
}

test("returns newest-first items with only safe fields and derives the key on the server", async () => {
  const h = harness({ rows: [row(1, { email: "x@example.com" } as never), row(2)] });
  const res = await h.run();
  assert.equal(res.statusCode, 200);
  const body = res.body as { items: Record<string, unknown>[]; next_cursor: string | null };
  assert.deepEqual(Object.keys(body.items[0]!).sort(),
    ["attempt_id", "capture_id", "completed_at", "error_category", "event_time", "status"]);
  assert.ok(!JSON.stringify(body).includes("example.com"));
  assert.ok(!JSON.stringify(body).includes(KEY));
  assert.equal(body.next_cursor, null);
  assert.deepEqual(h.queries, [{ filter: { customer_key: KEY }, limit: DEFAULT_LIMIT + 1 }]);
});

test("no history returns an empty list, distinct from an error", async () => {
  const res = await harness({ rows: [] }).run();
  assert.deepEqual(res.body, { items: [], next_cursor: null });
  assert.equal(res.statusCode, 200);
});

test("database failure returns an explicit 503, not an empty result", async () => {
  const h = harness({ queryFails: true });
  const res = await h.run();
  assert.equal(res.statusCode, 503);
  assert.deepEqual(res.body, { error: "history_unavailable" });
  assert.deepEqual(h.logs, [{ operation: "read_history", errorType: "Error" }]);
});

test("pagination returns a cursor and applies it as a scalar $lt filter", async () => {
  const rows = [row(1), row(2), row(3)];
  const h = harness({ rows });
  const first = await h.run({ limit: "2" });
  const body = first.body as { items: unknown[]; next_cursor: string };
  assert.equal(body.items.length, 2);
  assert.equal(body.next_cursor, rows[1]!.event_time);
  await h.run({ limit: 2, cursor: body.next_cursor });
  assert.deepEqual(h.queries[1], { filter: { customer_key: KEY, event_time: { $lt: rows[1]!.event_time } }, limit: 3 });
});

for (const [name, params, error] of [
  ["missing customer id", { customer_id: undefined }, "invalid_customer_id"],
  ["non-numeric customer id", { customer_id: "abc" }, "invalid_customer_id"],
  ["object customer id", { customer_id: { $ne: null } }, "invalid_customer_id"],
  ["limit too large", { limit: MAX_LIMIT + 1 }, "invalid_limit"],
  ["limit zero", { limit: "0" }, "invalid_limit"],
  ["limit not a number", { limit: "ten" }, "invalid_limit"],
  ["cursor object injection", { cursor: { $gt: "" } }, "invalid_cursor"],
  ["cursor free text", { cursor: "yesterday" }, "invalid_cursor"],
] as const) {
  test(`rejects ${name} without querying`, async () => {
    const h = harness();
    const res = await h.run(params as Record<string, unknown>);
    assert.deepEqual(res.body, { error });
    assert.equal(res.statusCode, 400);
    assert.equal(h.queries.length, 0);
  });
}

test("caller-supplied filter fields are ignored", async () => {
  const h = harness();
  await h.run({ filter: { customer_key: { $exists: true } }, customer_key: "other" });
  assert.deepEqual(h.queries[0]!.filter, { customer_key: KEY });
});

test("denied or failing ACL check returns 403 without querying", async () => {
  for (const access of [false, "throw"] as const) {
    const h = harness({ access });
    const res = await h.run();
    assert.equal(res.statusCode, 403);
    assert.equal(h.queries.length, 0);
  }
});

test("missing CUSTOMER_KEY_SECRET fails closed", async () => {
  const h = harness();
  const res = await h.run({ CUSTOMER_KEY_SECRET: "" });
  assert.equal(res.statusCode, 500);
  assert.equal(h.queries.length, 0);
});

test("ACL check applies only when the menu is aclProtected", () => {
  assert.equal(menuRequiresAcl({ aclProtected: true }), true);
  assert.equal(menuRequiresAcl({ aclProtected: false }), false);
  assert.equal(menuRequiresAcl({}), false);
  assert.equal(menuRequiresAcl(undefined), false);
});
