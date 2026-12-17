import { generateAccessToken } from "@adobe/aio-lib-core-auth";
import * as libDb from "@adobe/aio-lib-db";
import * as stateLib from "@adobe/aio-lib-state";
import { HISTORY_COLLECTION, STORAGE_REGION, type DeliveryAttempt, type DeliveryStatus } from "./history.ts";

type HistoryCursor = { toArray(): Promise<DeliveryAttempt[]> };

/**
 * Typed view of the aio-lib-db collection methods this app uses.
 * findOne is deliberately absent: aio-lib-db 1.1.0 throws DbError "Document not found"
 * instead of returning null, so lookups use find().limit(1) (see findAttempt).
 */
export type HistoryCollection = {
  insertOne(doc: DeliveryAttempt): Promise<unknown>;
  updateOne(
    filter: Record<string, unknown>, update: Record<string, unknown>, options?: { upsert?: boolean },
  ): Promise<{ matchedCount?: number }>;
  find(filter: Record<string, unknown>): {
    limit(n: number): HistoryCursor;
    sort(sort: Record<string, 1 | -1>): { limit(n: number): HistoryCursor };
  };
  createIndex(spec: Record<string, 1 | -1>, options?: { unique?: boolean; name?: string }): Promise<unknown>;
};

/**
 * Opens the welcome-delivery history collection with the action's injected IMS credentials
 * (requires `include-ims-credentials: true`), runs `fn`, and always closes the client.
 */
export async function withHistoryCollection<T>(
  params: Record<string, unknown>,
  fn: (collection: HistoryCollection) => Promise<T>,
): Promise<T> {
  const token = await generateAccessToken(params as Parameters<typeof generateAccessToken>[0]);
  const db = await libDb.init({ token: token.access_token, region: STORAGE_REGION });
  const client = await db.connect();
  try {
    return await fn(client.collection(HISTORY_COLLECTION) as unknown as HistoryCollection);
  } finally {
    await client.close().catch(() => undefined);
  }
}

/** Current welcome status per customer, kept in App Builder State (latest attempt only). */
export type CurrentStatus = { attempt_id: string; status: DeliveryStatus; capture_id: string | null; updated_at: string };

/** Maximum State TTL (365 days); the current status should outlive normal redelivery windows. */
const STATE_TTL_SECONDS = 31536000;

export function stateKey(customerKey: string): string {
  return `welcome.${customerKey}`;
}

export async function putCurrentStatus(customerKey: string, record: CurrentStatus): Promise<void> {
  const state = await stateLib.init({ region: STORAGE_REGION });
  await state.put(stateKey(customerKey), JSON.stringify(record), { ttl: STATE_TTL_SECONDS });
}

/** Returns the attempt with this id, or null when there is none. */
export async function findAttempt(collection: HistoryCollection, attemptId: string): Promise<DeliveryAttempt | null> {
  const [attempt] = await collection.find({ attempt_id: attemptId }).limit(1).toArray();
  return attempt ?? null;
}

/** True when Database Storage rejected a write because of a unique-index conflict (HTTP 409 / E11000). */
export function isDuplicateKeyError(error: unknown): boolean {
  const e = error as { httpStatusCode?: unknown; message?: unknown } | null;
  return e?.httpStatusCode === 409 || (typeof e?.message === "string" && e.message.includes("E11000"));
}

/**
 * Atomically claims an attempt so that only one concurrent invocation may send for it.
 * - No previous row: insertOne; the unique attempt_id index lets exactly one concurrent insert win.
 * - Previous row (failed or stale received): compare-and-set on the status/updated_at that was read,
 *   so a second invocation that read the same row matches nothing.
 * Returns false when another invocation claimed it first.
 */
export async function claimAttempt(
  collection: HistoryCollection, attempt: DeliveryAttempt, previous: DeliveryAttempt | null,
): Promise<boolean> {
  if (!previous) {
    try {
      await collection.insertOne({ ...attempt }); // copy: a driver may add _id to the passed object
      return true;
    } catch (error) {
      if (isDuplicateKeyError(error)) return false;
      throw error;
    }
  }
  const result = await collection.updateOne(
    { attempt_id: attempt.attempt_id, status: previous.status, updated_at: previous.updated_at },
    { $set: attempt },
  );
  return result.matchedCount === 1;
}
