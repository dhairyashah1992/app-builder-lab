import { defineCustomInstallationStep } from "@adobe/aio-commerce-lib-app/management";
import { generateAccessToken } from "@adobe/aio-lib-core-auth";
import * as libDb from "@adobe/aio-lib-db";
import { HISTORY_COLLECTION, STORAGE_REGION, ensureHistoryIndexes } from "../actions/lib/history.ts";

/** Accepts a list given as an array, a JSON array string, or a comma-separated string. */
function toList(input: unknown): string[] {
  if (Array.isArray(input)) return input.map(String);
  if (typeof input !== "string" || !input.trim()) return [];
  const text = input.trim();
  if (text.startsWith("[")) return (JSON.parse(text) as unknown[]).map(String);
  return text.split(",").map((s) => s.trim()).filter(Boolean);
}

/**
 * Creates the welcome-delivery history indexes in Database Storage during app installation:
 * a unique attempt_id index (so a redelivered event cannot create a second row) and a
 * customer_key + newest-first event_time index for the Admin history view.
 * Uses the app's OAuth Server-to-Server credential passed to the installation action.
 */
export default defineCustomInstallationStep(async (_config, { params, logger }) => {
  const [clientSecret] = toList(params.AIO_COMMERCE_AUTH_IMS_CLIENT_SECRETS);
  const token = await generateAccessToken({
    clientId: params.AIO_COMMERCE_AUTH_IMS_CLIENT_ID,
    clientSecret: clientSecret ?? "",
    orgId: params.AIO_COMMERCE_AUTH_IMS_ORG_ID,
    scopes: toList(params.AIO_COMMERCE_AUTH_IMS_SCOPES),
  });
  const db = await libDb.init({ token: token.access_token, region: STORAGE_REGION });
  const client = await db.connect();
  try {
    await ensureHistoryIndexes(client.collection(HISTORY_COLLECTION));
    logger.info(`Database Storage indexes ready on ${HISTORY_COLLECTION}`);
    return { status: "success" };
  } finally {
    await client.close().catch(() => undefined);
  }
});
