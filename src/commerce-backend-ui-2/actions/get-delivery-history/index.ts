import { getCommerceClient } from "@adobe/aio-commerce-lib-app";
import { getForwardedImsAuthProvider } from "@adobe/aio-commerce-lib-auth";
import { getAdminUiPermissionClient } from "@adobe/aio-commerce-lib-admin-ui/api";
import { getMenuAclResourceId } from "@adobe/aio-commerce-lib-admin-ui/menu";
import appConfig from "#app.commerce.config";
import { customerKey, parseCustomerId, type DeliveryAttempt } from "../../../commerce-extensibility-1/actions/lib/history.ts";
import { withHistoryCollection } from "../../../commerce-extensibility-1/actions/lib/storage.ts";

export const DEFAULT_LIMIT = 20;
export const MAX_LIMIT = 50;
const CURSOR_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

type Params = {
  customer_id?: unknown;
  limit?: unknown;
  cursor?: unknown;
  CUSTOMER_KEY_SECRET?: unknown;
  __ow_headers?: Record<string, string>;
  [key: string]: unknown;
};

/** The only fields ever returned to the Admin. */
export type HistoryItem = Pick<DeliveryAttempt,
  "attempt_id" | "status" | "capture_id" | "event_time" | "completed_at" | "error_category">;

/** Filter built exclusively from validated scalars; never from caller-supplied objects. */
export type HistoryFilter = { customer_key: string; event_time?: { $lt: string } };

type Dependencies = {
  checkAccess: (params: Params) => Promise<boolean>;
  query: (params: Params, filter: HistoryFilter, limit: number) => Promise<DeliveryAttempt[]>;
  log: (record: { operation: string; errorType: string }) => void;
};

/**
 * The Admin ACL check applies only when the menu is ACL-protected in app.commerce.config.ts.
 * With aclProtected false, Commerce creates no ACL resource for the menu, so checking it would
 * deny everyone; access then rests on require-adobe-auth (a valid Commerce Admin IMS token).
 */
export function menuRequiresAcl(menu: { aclProtected?: boolean } | undefined): boolean {
  return menu?.aclProtected === true;
}

const defaults: Dependencies = {
  checkAccess: async (params) => {
    if (!menuRequiresAcl(appConfig.adminUi?.menu)) return true;
    const auth = getForwardedImsAuthProvider({ from: "headers", headers: params.__ow_headers ?? {} });
    const httpClient = await getCommerceClient(auth);
    const permissions = getAdminUiPermissionClient({ httpClient, cacheTtlMs: 60_000 });
    return permissions.check(getMenuAclResourceId(appConfig.metadata.id, appConfig.adminUi?.menu?.id ?? ""));
  },
  query: (params, filter, limit) => withHistoryCollection(params, (collection) =>
    collection.find(filter).sort({ event_time: -1 }).limit(limit).toArray()),
  log: (record) => console.error(JSON.stringify(record)),
};

const errorType = (error: unknown) => (error instanceof Error ? error.name : "UnknownError");
const reply = (statusCode: number, body: unknown) => ({ statusCode, headers: { "Cache-Control": "no-store" }, body });

function parseLimit(input: unknown): number | null {
  if (input === undefined || input === null || input === "") return DEFAULT_LIMIT;
  const text = typeof input === "number" ? String(input) : typeof input === "string" ? input.trim() : "";
  if (!/^\d{1,3}$/.test(text)) return null;
  const n = Number(text);
  return n >= 1 && n <= MAX_LIMIT ? n : null;
}

export function createHistoryHandler(deps: Dependencies = defaults) {
  return async function main(params: Params) {
    try {
      if (!(await deps.checkAccess(params))) return reply(403, { error: "forbidden" });
    } catch (error) {
      deps.log({ operation: "check_access", errorType: errorType(error) });
      return reply(403, { error: "forbidden" });
    }

    const customerId = parseCustomerId(params.customer_id);
    if (!customerId) return reply(400, { error: "invalid_customer_id" });
    const limit = parseLimit(params.limit);
    if (limit === null) return reply(400, { error: "invalid_limit" });
    const cursor = params.cursor;
    if (cursor !== undefined && cursor !== "" && (typeof cursor !== "string" || !CURSOR_PATTERN.test(cursor))) {
      return reply(400, { error: "invalid_cursor" });
    }
    if (typeof params.CUSTOMER_KEY_SECRET !== "string" || !params.CUSTOMER_KEY_SECRET.trim()) {
      deps.log({ operation: "read_customer_key_secret", errorType: "MissingConfiguration" });
      return reply(500, { error: "app_misconfigured" });
    }

    // The lookup key is derived on the server; the Admin only ever sends the entity ID.
    const filter: HistoryFilter = { customer_key: customerKey(customerId, params.CUSTOMER_KEY_SECRET) };
    if (typeof cursor === "string" && cursor) filter.event_time = { $lt: cursor };

    let rows: DeliveryAttempt[];
    try {
      rows = await deps.query(params, filter, limit + 1);
    } catch (error) {
      // Explicit error: an unreadable history must never look like "no attempts yet".
      deps.log({ operation: "read_history", errorType: errorType(error) });
      return reply(503, { error: "history_unavailable" });
    }

    const page = rows.slice(0, limit);
    const items: HistoryItem[] = page.map((r) => ({
      attempt_id: r.attempt_id,
      status: r.status,
      capture_id: r.capture_id ?? null,
      event_time: r.event_time,
      completed_at: r.completed_at ?? null,
      error_category: r.error_category ?? null,
    }));
    const nextCursor = rows.length > limit ? page[page.length - 1]!.event_time : null;
    return reply(200, { items, next_cursor: nextCursor });
  };
}

export const main = createHistoryHandler();
