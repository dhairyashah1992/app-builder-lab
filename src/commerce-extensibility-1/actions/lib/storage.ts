import { generateAccessToken } from "@adobe/aio-lib-core-auth";
import * as libDb from "@adobe/aio-lib-db";
import * as stateLib from "@adobe/aio-lib-state";
import { HISTORY_COLLECTION, STORAGE_REGION, type DeliveryAttempt, type DeliveryStatus } from "./history.ts";

/** Typed view of the aio-lib-db collection methods this app uses. */
export type HistoryCollection = {
  findOne(filter: Record<string, unknown>): Promise<DeliveryAttempt | null>;
  updateOne(filter: Record<string, unknown>, update: Record<string, unknown>, options?: { upsert?: boolean }): Promise<unknown>;
  find(filter: Record<string, unknown>): {
    sort(sort: Record<string, 1 | -1>): { limit(n: number): { toArray(): Promise<DeliveryAttempt[]> } };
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
