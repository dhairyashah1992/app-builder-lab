import test from "node:test";
import assert from "node:assert/strict";
import { CaptureError, sendWelcomeCapture } from "./aisenseClient.ts";

const payload = { email: "customer@example.com", created_at: "2026-01-01 01:02:03" };

test("creates an empty capture and posts the original timestamp to update_url", async () => {
  const requests: { url: string; init: RequestInit }[] = [];
  const fetcher = async (url: string | URL | Request, init?: RequestInit) => {
    requests.push({ url: String(url), init: init! });
    return new Response(requests.length === 1 ? JSON.stringify({ capture_id: "cap-1", update_url: "https://aisenseapi.com/update/1" }) : "", { status: 200 });
  };
  const result = await sendWelcomeCapture("https://aisenseapi.com/services/v1/webhook_capture", payload, fetcher as typeof fetch);
  assert.equal(result, "cap-1");
  assert.deepEqual(requests.map((r) => r.url), ["https://aisenseapi.com/services/v1/webhook_capture", "https://aisenseapi.com/update/1"]);
  assert.deepEqual(requests.map((r) => JSON.parse(r.init.body as string)), [{}, payload]);
  assert.ok(requests.every((r) => r.init.method === "POST"));
});

test("invalid capture response fails without sending the notification", async () => {
  let count = 0;
  await assert.rejects(sendWelcomeCapture("https://aisenseapi.com/services/v1/webhook_capture", payload, async () => {
    count++;
    return new Response(JSON.stringify({ capture_id: "cap-1" }));
  }), (error: unknown) => error instanceof CaptureError && error.phase === "parse_capture");
  assert.equal(count, 1);
});

test("update failure includes capture id and refuses insecure update URLs", async () => {
  let count = 0;
  await assert.rejects(sendWelcomeCapture("https://aisenseapi.com/services/v1/webhook_capture", payload, async () => {
    count++;
    return new Response(count === 1 ? JSON.stringify({ capture_id: "cap-1", update_url: "http://localhost/private" }) : "", { status: 200 });
  }), (error: unknown) => error instanceof CaptureError && error.phase === "update_capture" && error.captureId === "cap-1");
  assert.equal(count, 1);
});

test("retries transient create failures with a capped backoff", async () => {
  let count = 0;
  const result = await sendWelcomeCapture("https://aisenseapi.com/services/v1/webhook_capture", payload, async () => {
    count++;
    return count === 1 ? new Response("", { status: 503 }) :
      new Response(JSON.stringify({ capture_id: "cap-2", update_url: "https://aisenseapi.com/update/2" }));
  });
  assert.equal(result, "cap-2");
  assert.equal(count, 3);
});

const timeoutError = () => Object.assign(new Error("The operation was aborted due to timeout"), { name: "TimeoutError" });

test("upstream timeout is retried at most 3 times, then fails as create_capture", async () => {
  let count = 0;
  await assert.rejects(sendWelcomeCapture("https://aisenseapi.com/services/v1/webhook_capture", payload, async () => {
    count++;
    throw timeoutError();
  }), (error: unknown) => error instanceof CaptureError && error.phase === "create_capture" && !error.captureId);
  assert.equal(count, 3);
});

test("upstream timeout followed by success recovers", async () => {
  let count = 0;
  const result = await sendWelcomeCapture("https://aisenseapi.com/services/v1/webhook_capture", payload, async () => {
    count++;
    if (count === 1) throw timeoutError();
    return new Response(JSON.stringify({ capture_id: "cap-3", update_url: "https://aisenseapi.com/update/3" }));
  });
  assert.equal(result, "cap-3");
});

for (const status of [400, 401, 403, 404, 422, 500]) {
  test(`upstream rejection (HTTP ${status}) is not retried and fails as create_capture`, async () => {
    let count = 0;
    await assert.rejects(sendWelcomeCapture("https://aisenseapi.com/services/v1/webhook_capture", payload, async () => {
      count++;
      return new Response(JSON.stringify({ error: "rejected", echo: payload.email }), { status });
    }), (error: unknown) => error instanceof CaptureError && error.phase === "create_capture" &&
      !error.message.includes(payload.email));
    assert.equal(count, 1);
  });
}

test("upstream rejection of the update keeps the capture id and never retries", async () => {
  let count = 0;
  await assert.rejects(sendWelcomeCapture("https://aisenseapi.com/services/v1/webhook_capture", payload, async () => {
    count++;
    return count === 1
      ? new Response(JSON.stringify({ capture_id: "cap-4", update_url: "https://aisenseapi.com/update/4" }))
      : new Response("", { status: 422 });
  }), (error: unknown) => error instanceof CaptureError && error.phase === "update_capture" && error.captureId === "cap-4");
  assert.equal(count, 2);
});
