import { initialize, getConfigurationByKey, byCodeAndLevel } from "@adobe/aio-commerce-lib-config";
import schema from "../../../commerce-configuration-1/.generated/configuration-schema.json" with { type: "json" };
import { CaptureError, sendWelcomeCapture } from "./aisenseClient.ts";

const DEFAULT_URL = "https://aisenseapi.com/services/v1/webhook_capture";

type Params = { data?: { value?: { email?: unknown; created_at?: unknown; updated_at?: unknown } } };
type Dependencies = {
  readUrl: () => Promise<string | null | undefined>;
  send: (url: string, payload: { email: string; created_at: string }) => Promise<string>;
  log: (record: { operation: string; errorType: string; capture_id?: string }) => void;
};

const defaults: Dependencies = {
  readUrl: async () => {
    // JSON imports widen discriminants; the generated schema originates from the validated typed config.
    await initialize({ schema: schema as Parameters<typeof initialize>[0]["schema"] });
    const { config } = await getConfigurationByKey("welcome_service_base_url", byCodeAndLevel("global", "global"));
    return typeof config?.value === "string" ? config.value : null;
  },
  send: sendWelcomeCapture,
  log: (record) => console.error(JSON.stringify(record)),
};

export function createHandler(deps: Dependencies = defaults) {
  return async function main(params: Params) {
    const value = params?.data?.value;
    if (!value || typeof value.email !== "string" || !value.email.trim() ||
        typeof value.created_at !== "string" || !value.created_at.trim() ||
        typeof value.updated_at !== "string" || !value.updated_at.trim()) {
      return { statusCode: 400, body: { error: "invalid_customer_event" } };
    }
    if (value.created_at !== value.updated_at) {
      return { statusCode: 200, body: { skipped: true } };
    }
    let operation = "read_configuration";
    try {
      const configuredUrl = await deps.readUrl();
      operation = "send_welcome_capture";
      const capture_id = await deps.send(configuredUrl?.trim() || DEFAULT_URL, {
        email: value.email,
        created_at: value.created_at,
      });
      return { statusCode: 200, body: { capture_id } };
    } catch (error) {
      deps.log({
        operation: error instanceof CaptureError ? error.phase : operation,
        errorType: error instanceof Error ? error.name : "UnknownError",
        ...(error instanceof CaptureError && error.captureId ? { capture_id: error.captureId } : {}),
      });
      return { statusCode: 502, body: { error: "welcome_notification_failed" } };
    }
  };
}

export const main = createHandler();
