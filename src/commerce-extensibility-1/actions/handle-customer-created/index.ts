import { initialize, getConfigurationByKey, byCodeAndLevel } from "@adobe/aio-commerce-lib-config";
import schema from "../../../commerce-configuration-1/.generated/configuration-schema.json" with { type: "json" };
import { CaptureError, sendWelcomeCapture } from "./aisenseClient.ts";
import {
  attemptId, customerKey, parseCustomerId, toEventTime,
  type DeliveryAttempt, type DeliveryStatus, type ErrorCategory,
} from "../lib/history.ts";
import { claimAttempt, findAttempt, putCurrentStatus, withHistoryCollection, type CurrentStatus, type HistoryCollection } from "../lib/storage.ts";

const DEFAULT_URL = "https://aisenseapi.com/services/v1/webhook_capture";
/** A "received" attempt younger than this is treated as in flight by another invocation. */
export const IN_FLIGHT_WINDOW_MS = 5 * 60 * 1000;

type Params = {
  CUSTOMER_KEY_SECRET?: unknown;
  data?: { value?: { entity_id?: unknown; email?: unknown; created_at?: unknown; updated_at?: unknown } };
  [key: string]: unknown;
};

/** Persistence for attempt history. Only the fields of DeliveryAttempt are ever written. */
export type HistoryStore = {
  find: (attemptId: string) => Promise<DeliveryAttempt | null>;
  /** Atomically takes ownership of an attempt; false if a concurrent invocation already did. */
  claim: (attempt: DeliveryAttempt, previous: DeliveryAttempt | null) => Promise<boolean>;
  save: (attempt: DeliveryAttempt) => Promise<void>;
};

export type LogRecord = { operation: string; errorType: string; attempt_id?: string; capture_id?: string };

type Dependencies = {
  readUrl: () => Promise<string | null | undefined>;
  send: (url: string, payload: { email: string; created_at: string }) => Promise<string>;
  log: (record: LogRecord) => void;
  withHistory: <T>(params: Params, fn: (store: HistoryStore) => Promise<T>) => Promise<T>;
  putState: (customerKey: string, record: CurrentStatus) => Promise<void>;
  now: () => Date;
};

function historyStore(collection: HistoryCollection): HistoryStore {
  return {
    find: (id) => findAttempt(collection, id),
    claim: (attempt, previous) => claimAttempt(collection, attempt, previous),
    save: async (attempt) => {
      await collection.updateOne({ attempt_id: attempt.attempt_id }, { $set: attempt }, { upsert: true });
    },
  };
}

const defaults: Dependencies = {
  readUrl: async () => {
    // JSON imports widen discriminants; the generated schema originates from the validated typed config.
    await initialize({ schema: schema as Parameters<typeof initialize>[0]["schema"] });
    const { config } = await getConfigurationByKey("welcome_service_base_url", byCodeAndLevel("global", "global"));
    return typeof config?.value === "string" ? config.value : null;
  },
  send: sendWelcomeCapture,
  log: (record) => console.error(JSON.stringify(record)),
  withHistory: (params, fn) => withHistoryCollection(params, (collection) => fn(historyStore(collection))),
  putState: putCurrentStatus,
  now: () => new Date(),
};

function errorCategory(error: unknown, operation: string): ErrorCategory {
  if (error instanceof CaptureError) {
    return ({ create_capture: "capture_create_failed", parse_capture: "capture_parse_failed",
      update_capture: "capture_update_failed" } as Record<string, ErrorCategory>)[error.phase] ?? "unknown";
  }
  return operation === "read_configuration" ? "config_unavailable" : "unknown";
}

const errorType = (error: unknown) => (error instanceof Error ? error.name : "UnknownError");
const nonEmpty = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0;

export function createHandler(deps: Dependencies = defaults) {
  return async function main(params: Params) {
    const value = params?.data?.value;
    const customerId = parseCustomerId(value?.entity_id);
    if (!value || !customerId || !nonEmpty(value.email) || !nonEmpty(value.created_at) || !nonEmpty(value.updated_at)) {
      return { statusCode: 400, body: { error: "invalid_customer_event" } };
    }
    if (value.created_at !== value.updated_at) {
      return { statusCode: 200, body: { skipped: true } };
    }
    const eventTime = toEventTime(value.created_at);
    if (!eventTime) {
      return { statusCode: 400, body: { error: "invalid_customer_event" } };
    }
    if (!nonEmpty(params.CUSTOMER_KEY_SECRET)) {
      deps.log({ operation: "read_customer_key_secret", errorType: "MissingConfiguration" });
      return { statusCode: 500, body: { error: "app_misconfigured" } };
    }

    const key = customerKey(customerId, params.CUSTOMER_KEY_SECRET);
    const id = attemptId(key, eventTime);
    const email = value.email;
    const createdAt = value.created_at;

    // State is a best-effort mirror of the latest attempt; Database Storage is the source of truth.
    const syncState = async (status: DeliveryStatus, captureId: string | null, at: string) => {
      try {
        await deps.putState(key, { attempt_id: id, status, capture_id: captureId, updated_at: at });
      } catch (error) {
        deps.log({ operation: "write_state", errorType: errorType(error), attempt_id: id });
      }
    };

    try {
      return await deps.withHistory(params, async (history) => {
        let existing: DeliveryAttempt | null;
        try {
          existing = await history.find(id);
        } catch (error) {
          // Fail closed: without history we cannot prove this is not a duplicate.
          deps.log({ operation: "read_history", errorType: errorType(error), attempt_id: id });
          return { statusCode: 503, body: { error: "history_unavailable" } };
        }

        if (existing?.status === "delivered") {
          await syncState("delivered", existing.capture_id, existing.updated_at);
          return { statusCode: 200, body: { capture_id: existing.capture_id, duplicate: true } };
        }
        const now = deps.now();
        if (existing?.status === "received" &&
            now.getTime() - new Date(existing.updated_at).getTime() < IN_FLIGHT_WINDOW_MS) {
          return { statusCode: 409, body: { error: "attempt_in_progress" } };
        }

        const attempt: DeliveryAttempt = {
          attempt_id: id, customer_key: key, status: "received", capture_id: null,
          event_time: eventTime, completed_at: null, error_category: null, updated_at: now.toISOString(),
        };
        // Concurrent deliveries (Commerce can emit the same save twice in one moment) all read
        // "no attempt yet"; only the invocation that wins the atomic claim may send.
        let claimed: boolean;
        try {
          claimed = await history.claim(attempt, existing);
        } catch (error) {
          deps.log({ operation: "write_history", errorType: errorType(error), attempt_id: id });
          return { statusCode: 503, body: { error: "history_unavailable" } };
        }
        if (!claimed) {
          return { statusCode: 409, body: { error: "attempt_in_progress" } };
        }
        await syncState("received", null, attempt.updated_at);

        let operation = "read_configuration";
        try {
          const configuredUrl = await deps.readUrl();
          operation = "send_welcome_capture";
          const captureId = await deps.send(configuredUrl?.trim() || DEFAULT_URL, { email, created_at: createdAt });
          const done = deps.now().toISOString();
          try {
            await history.save({ ...attempt, status: "delivered", capture_id: captureId, completed_at: done, updated_at: done });
          } catch (error) {
            deps.log({ operation: "write_history", errorType: errorType(error), attempt_id: id, capture_id: captureId });
          }
          await syncState("delivered", captureId, done);
          return { statusCode: 200, body: { capture_id: captureId } };
        } catch (error) {
          const captureId = error instanceof CaptureError && error.captureId ? error.captureId : null;
          const done = deps.now().toISOString();
          deps.log({
            operation: error instanceof CaptureError ? error.phase : operation,
            errorType: errorType(error),
            attempt_id: id,
            ...(captureId ? { capture_id: captureId } : {}),
          });
          try {
            await history.save({
              ...attempt, status: "failed", capture_id: captureId, completed_at: done,
              error_category: errorCategory(error, operation), updated_at: done,
            });
          } catch (saveError) {
            deps.log({ operation: "write_history", errorType: errorType(saveError), attempt_id: id });
          }
          await syncState("failed", captureId, done);
          return { statusCode: 502, body: { error: "welcome_notification_failed" } };
        }
      });
    } catch (error) {
      deps.log({ operation: "open_history", errorType: errorType(error), attempt_id: id });
      return { statusCode: 503, body: { error: "history_unavailable" } };
    }
  };
}

export const main = createHandler();
