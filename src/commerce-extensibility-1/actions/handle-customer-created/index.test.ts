import test from "node:test";
import assert from "node:assert/strict";
import { createHandler, IN_FLIGHT_WINDOW_MS, type HistoryStore, type LogRecord } from "./index.ts";
import { CaptureError } from "./aisenseClient.ts";
import { attemptId, customerKey, type DeliveryAttempt } from "../lib/history.ts";
import type { CurrentStatus } from "../lib/storage.ts";

const SECRET = "test-secret";
const value = { entity_id: "42", email: "customer@example.com", created_at: "2026-01-01 01:02:03", updated_at: "2026-01-01 01:02:03" };
const DEFAULT_URL = "https://aisenseapi.com/services/v1/webhook_capture";
const NOW = new Date("2026-01-01T01:02:10.000Z");
const KEY = customerKey("42", SECRET);
const ID = attemptId(KEY, "2026-01-01T01:02:03.000Z");

type Fail = Partial<Record<"open" | "find" | "claim" | "save" | "state", boolean>>;

function harness(opts: {
  readUrl?: () => Promise<string | null>;
  send?: (url: string, payload: { email: string; created_at: string }) => Promise<string>;
  rows?: DeliveryAttempt[];
  fail?: Fail;
  now?: Date;
} = {}) {
  const rows = new Map((opts.rows ?? []).map((r) => [r.attempt_id, { ...r }]));
  const sent: unknown[] = [];
  const logs: LogRecord[] = [];
  const state = new Map<string, CurrentStatus>();
  const fail = opts.fail ?? {};
  const store: HistoryStore = {
    find: async (id) => {
      if (fail.find) throw new Error("db down");
      const row = rows.get(id); // snapshot first, then yield: concurrent reads see the same state
      await new Promise((r) => setImmediate(r));
      return row ? { ...row } : null;
    },
    // Mirrors claimAttempt: insert-if-absent, or compare-and-set on the previously read row.
    claim: async (a, previous) => {
      if (fail.claim) throw new Error("db down");
      const current = rows.get(a.attempt_id);
      if (previous ? !current || current.status !== previous.status || current.updated_at !== previous.updated_at : current) {
        return false;
      }
      rows.set(a.attempt_id, { ...a });
      return true;
    },
    save: async (a) => { if (fail.save) throw new Error("db down"); rows.set(a.attempt_id, { ...a }); },
  };
  const handler = createHandler({
    readUrl: opts.readUrl ?? (async () => null),
    send: async (url, payload) => {
      sent.push({ url, payload });
      return opts.send ? opts.send(url, payload) : "cap-42";
    },
    log: (r) => logs.push(r),
    withHistory: async (_params, fn) => { if (fail.open) throw new Error("connect failed"); return fn(store); },
    putState: async (k, r) => { if (fail.state) throw new Error("state down"); state.set(k, r); },
    now: () => opts.now ?? NOW,
  });
  const run = (v: Record<string, unknown> = value, extra: Record<string, unknown> = {}) =>
    handler({ CUSTOMER_KEY_SECRET: SECRET, data: { value: v }, ...extra });
  return { run, rows, sent, logs, state };
}

const attempt = (over: Partial<DeliveryAttempt>): DeliveryAttempt => ({
  attempt_id: ID, customer_key: KEY, status: "received", capture_id: null,
  event_time: "2026-01-01T01:02:03.000Z", completed_at: null, error_category: null,
  updated_at: NOW.toISOString(), ...over,
});

for (const [name, configUrl, expected] of [
  ["default URL", null, DEFAULT_URL],
  ["merchant override", "https://welcome.example.com/new-capture", "https://welcome.example.com/new-capture"],
] as const) {
  test(`new account uses ${name}, returns capture_id and records one delivered attempt`, async () => {
    const h = harness({ readUrl: async () => configUrl });
    assert.deepEqual(await h.run(), { statusCode: 200, body: { capture_id: "cap-42" } });
    assert.deepEqual(h.sent, [{ url: expected, payload: { email: value.email, created_at: value.created_at } }]);
    assert.equal(h.rows.size, 1);
    const row = h.rows.get(ID)!;
    assert.equal(row.status, "delivered");
    assert.equal(row.capture_id, "cap-42");
    assert.equal(row.customer_key, KEY);
    assert.deepEqual(h.state.get(KEY), { attempt_id: ID, status: "delivered", capture_id: "cap-42", updated_at: NOW.toISOString() });
    assert.deepEqual(h.logs, []);
  });
}

test("profile update skips configuration, history and network calls", async () => {
  const h = harness({ fail: { open: true } });
  assert.deepEqual(await h.run({ ...value, updated_at: "2026-01-02 01:02:03" }), { statusCode: 200, body: { skipped: true } });
  assert.equal(h.sent.length, 0);
  assert.deepEqual(h.logs, []);
});

test("external API failure logs only safe metadata, records a failed attempt and returns non-2xx", async () => {
  const h = harness({ send: async () => { throw new CaptureError("update_capture", "cap-42"); } });
  assert.deepEqual(await h.run(), { statusCode: 502, body: { error: "welcome_notification_failed" } });
  assert.deepEqual(h.logs, [{ operation: "update_capture", errorType: "CaptureError", attempt_id: ID, capture_id: "cap-42" }]);
  const row = h.rows.get(ID)!;
  assert.equal(row.status, "failed");
  assert.equal(row.error_category, "capture_update_failed");
  assert.equal(h.state.get(KEY)?.status, "failed");
});

test("configuration read failure is categorised as config_unavailable", async () => {
  const h = harness({ readUrl: async () => { throw new TypeError("boom"); } });
  assert.equal((await h.run()).statusCode, 502);
  assert.equal(h.rows.get(ID)?.error_category, "config_unavailable");
  assert.equal(h.sent.length, 0);
});

for (const [name, bad] of [
  ["missing entity_id", { ...value, entity_id: undefined }],
  ["non-numeric entity_id", { ...value, entity_id: "abc" }],
  ["zero entity_id", { ...value, entity_id: "0" }],
  ["negative entity_id", { ...value, entity_id: "-1" }],
  ["fractional entity_id", { ...value, entity_id: "1.5" }],
  ["missing email", { ...value, email: undefined }],
  ["unparseable created_at", { ...value, created_at: "not-a-date", updated_at: "not-a-date" }],
] as const) {
  test(`malformed event (${name}) fails closed without any outbound request`, async () => {
    const h = harness({ fail: { open: true } });
    assert.deepEqual(await h.run(bad as Record<string, unknown>), { statusCode: 400, body: { error: "invalid_customer_event" } });
    assert.equal(h.sent.length, 0);
    assert.deepEqual(h.logs, []);
  });
}

test("numeric entity_id is accepted", async () => {
  const h = harness();
  assert.equal((await h.run({ ...value, entity_id: 42 })).statusCode, 200);
  assert.ok(h.rows.has(ID));
});

test("missing CUSTOMER_KEY_SECRET fails closed without sending", async () => {
  const h = harness();
  assert.deepEqual(await h.run(value, { CUSTOMER_KEY_SECRET: "" }), { statusCode: 500, body: { error: "app_misconfigured" } });
  assert.equal(h.sent.length, 0);
});

test("duplicate delivery of the same event sends once and keeps one history row", async () => {
  const h = harness();
  await h.run();
  const second = await h.run();
  assert.deepEqual(second, { statusCode: 200, body: { capture_id: "cap-42", duplicate: true } });
  assert.equal(h.sent.length, 1);
  assert.equal(h.rows.size, 1);
  assert.equal(h.state.get(KEY)?.status, "delivered");
});

test("two concurrent deliveries of the same new customer send exactly once", async () => {
  // Real Stage case: Commerce emitted customer_save_commit_after twice for one signup
  // (different event ids, same entity_id/created_at), delivered in the same moment.
  const h = harness();
  const results = await Promise.all([h.run(), h.run()]);
  assert.equal(h.sent.length, 1);
  assert.deepEqual(results.map((r) => r.statusCode).sort(), [200, 409]);
  assert.equal(h.rows.size, 1);
  assert.equal(h.rows.get(ID)?.status, "delivered");
});

test("two concurrent retries of a failed attempt send exactly once", async () => {
  const h = harness({ rows: [attempt({ status: "failed", error_category: "capture_create_failed" })] });
  const results = await Promise.all([h.run(), h.run()]);
  assert.equal(h.sent.length, 1);
  assert.deepEqual(results.map((r) => r.statusCode).sort(), [200, 409]);
});

test("redelivery while an attempt is in flight does not send", async () => {
  const h = harness({ rows: [attempt({ updated_at: new Date(NOW.getTime() - 1000).toISOString() })] });
  assert.deepEqual(await h.run(), { statusCode: 409, body: { error: "attempt_in_progress" } });
  assert.equal(h.sent.length, 0);
});

test("a stale received attempt is retried on the same attempt id", async () => {
  const stale = new Date(NOW.getTime() - IN_FLIGHT_WINDOW_MS - 1000).toISOString();
  const h = harness({ rows: [attempt({ updated_at: stale })] });
  assert.equal((await h.run()).statusCode, 200);
  assert.equal(h.sent.length, 1);
  assert.equal(h.rows.size, 1);
  assert.equal(h.rows.get(ID)?.status, "delivered");
});

test("a previously failed attempt is retried on the same attempt id", async () => {
  const h = harness({ rows: [attempt({ status: "failed", error_category: "capture_create_failed" })] });
  assert.equal((await h.run()).statusCode, 200);
  assert.equal(h.sent.length, 1);
  assert.equal(h.rows.get(ID)?.status, "delivered");
  assert.equal(h.rows.get(ID)?.error_category, null);
});

test("history read failure returns an explicit error and never sends", async () => {
  const h = harness({ fail: { find: true } });
  assert.deepEqual(await h.run(), { statusCode: 503, body: { error: "history_unavailable" } });
  assert.equal(h.sent.length, 0);
  assert.deepEqual(h.logs, [{ operation: "read_history", errorType: "Error", attempt_id: ID }]);
});

test("history connection failure returns an explicit error and never sends", async () => {
  const h = harness({ fail: { open: true } });
  assert.deepEqual(await h.run(), { statusCode: 503, body: { error: "history_unavailable" } });
  assert.equal(h.sent.length, 0);
  assert.equal(h.logs[0]?.operation, "open_history");
});

test("history write failure before sending returns an explicit error and never sends", async () => {
  const h = harness({ fail: { claim: true } });
  assert.deepEqual(await h.run(), { statusCode: 503, body: { error: "history_unavailable" } });
  assert.equal(h.sent.length, 0);
});

test("State failure does not block delivery and is logged without customer data", async () => {
  const h = harness({ fail: { state: true } });
  assert.equal((await h.run()).statusCode, 200);
  assert.equal(h.rows.get(ID)?.status, "delivered");
  assert.ok(h.logs.every((l) => l.operation === "write_state" && l.attempt_id === ID));
});

test("State and Database Storage agree on the latest attempt", async () => {
  const h = harness();
  await h.run();
  const row = h.rows.get(ID)!;
  const current = h.state.get(KEY)!;
  assert.equal(current.attempt_id, row.attempt_id);
  assert.equal(current.status, row.status);
  assert.equal(current.capture_id, row.capture_id);
});

test("no email, customer id or raw payload reaches stored rows, State or logs", async () => {
  const h = harness({ send: async () => { throw new CaptureError("update_capture", "cap-42"); } });
  await h.run();
  const persisted = JSON.stringify([...h.rows.values(), ...h.state.values(), ...h.logs]);
  for (const forbidden of [value.email, "example.com", "entity_id", "email", value.created_at]) {
    assert.ok(!persisted.includes(forbidden), `found ${forbidden}`);
  }
});
