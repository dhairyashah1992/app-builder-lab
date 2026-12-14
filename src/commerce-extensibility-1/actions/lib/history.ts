import { createHash, createHmac } from "node:crypto";

/** Database Storage collection holding one row per welcome-delivery attempt. */
export const HISTORY_COLLECTION = "welcome_delivery_history";
/** Region chosen once for this app; must match app.config.yaml application.runtimeManifest.database.region. */
export const STORAGE_REGION = "amer";

export const ATTEMPT_ID_INDEX = "attempt_id_unique";
export const CUSTOMER_HISTORY_INDEX = "customer_key_event_time";

export type DeliveryStatus = "received" | "delivered" | "failed";

/** Bounded error categories. Never store raw upstream responses or error messages. */
export type ErrorCategory =
  | "config_unavailable"
  | "capture_create_failed"
  | "capture_parse_failed"
  | "capture_update_failed"
  | "unknown";

/**
 * One welcome-delivery attempt. Deliberately contains no name, email, address,
 * customer ID, token or raw event payload.
 */
export type DeliveryAttempt = {
  attempt_id: string;
  customer_key: string;
  status: DeliveryStatus;
  capture_id: string | null;
  event_time: string;
  completed_at: string | null;
  error_category: ErrorCategory | null;
  updated_at: string;
};

const CUSTOMER_ID_PATTERN = /^[1-9]\d{0,9}$/;

/** Accepts a positive integer customer entity ID (number or numeric string). Returns its canonical string or null. */
export function parseCustomerId(input: unknown): string | null {
  const text = typeof input === "number" && Number.isSafeInteger(input) ? String(input)
    : typeof input === "string" ? input.trim() : "";
  return CUSTOMER_ID_PATTERN.test(text) ? text : null;
}

/** One-way, keyed customer key. Without the secret it cannot be reversed by enumerating customer IDs. */
export function customerKey(customerId: string, secret: string): string {
  return createHmac("sha256", secret).update(`customer:${customerId}`).digest("hex");
}

/**
 * Deterministic attempt ID: the same customer creation always maps to the same attempt,
 * so a redelivered event resolves to the existing row instead of a second send.
 */
export function attemptId(key: string, eventTime: string): string {
  return createHash("sha256").update(`welcome:v1:${key}:${eventTime}`).digest("hex");
}

/** Converts Commerce "YYYY-MM-DD HH:MM:SS" (UTC) or an ISO string into a canonical ISO-8601 timestamp. */
export function toEventTime(input: string): string | null {
  const trimmed = input.trim();
  const commerce = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})$/.exec(trimmed);
  const date = new Date(commerce ? `${commerce[1]}T${commerce[2]}Z` : trimmed);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

/** Minimal collection surface used to create indexes (satisfied by @adobe/aio-lib-db collections). */
export type IndexableCollection = {
  createIndex(spec: Record<string, 1 | -1>, options?: { unique?: boolean; name?: string }): Promise<unknown>;
};

/** Creates the history indexes. Safe to run repeatedly: identical index definitions are a no-op. */
export async function ensureHistoryIndexes(collection: IndexableCollection): Promise<void> {
  await collection.createIndex({ attempt_id: 1 }, { unique: true, name: ATTEMPT_ID_INDEX });
  await collection.createIndex({ customer_key: 1, event_time: -1 }, { name: CUSTOMER_HISTORY_INDEX });
}
