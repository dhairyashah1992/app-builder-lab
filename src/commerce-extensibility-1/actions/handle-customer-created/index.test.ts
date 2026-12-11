import test from "node:test";
import assert from "node:assert/strict";
import { createHandler } from "./index.ts";
import { CaptureError } from "./aisenseClient.ts";

const value = { email: "customer@example.com", created_at: "2026-01-01 01:02:03", updated_at: "2026-01-01 01:02:03" };
const DEFAULT_URL = "https://aisenseapi.com/services/v1/webhook_capture";

for (const [name, configUrl, expected] of [
  ["default URL", null, DEFAULT_URL],
  ["merchant override", "https://welcome.example.com/new-capture", "https://welcome.example.com/new-capture"],
] as const) {
  test(`new account uses ${name} and returns capture_id`, async () => {
    const sent: unknown[] = [];
    const handler = createHandler({
      readUrl: async () => configUrl,
      send: async (url, payload) => { sent.push({ url, payload }); return "cap-42"; },
      log: () => assert.fail("unexpected log"),
    });
    assert.deepEqual(await handler({ data: { value } }), { statusCode: 200, body: { capture_id: "cap-42" } });
    assert.deepEqual(sent, [{ url: expected, payload: { email: value.email, created_at: value.created_at } }]);
  });
}

test("profile update skips configuration and network calls", async () => {
  const handler = createHandler({
    readUrl: async () => assert.fail("unexpected config read"),
    send: async () => assert.fail("unexpected notification"),
    log: () => assert.fail("unexpected log"),
  });
  assert.deepEqual(await handler({ data: { value: { ...value, updated_at: "2026-01-02 01:02:03" } } }),
    { statusCode: 200, body: { skipped: true } });
});

test("external API failure logs only safe metadata and returns non-2xx", async () => {
  const logs: unknown[] = [];
  const handler = createHandler({
    readUrl: async () => null,
    send: async () => { throw new CaptureError("update_capture", "cap-42"); },
    log: (entry) => logs.push(entry),
  });
  assert.deepEqual(await handler({ data: { value } }), { statusCode: 502, body: { error: "welcome_notification_failed" } });
  assert.deepEqual(logs, [{ operation: "update_capture", errorType: "CaptureError", capture_id: "cap-42" }]);
});

test("malformed event fails closed without any outbound request", async () => {
  const handler = createHandler({
    readUrl: async () => assert.fail("unexpected config read"),
    send: async () => assert.fail("unexpected notification"),
    log: () => assert.fail("unexpected log"),
  });
  assert.deepEqual(await handler({ data: { value: { email: value.email } } }), { statusCode: 400, body: { error: "invalid_customer_event" } });
});
