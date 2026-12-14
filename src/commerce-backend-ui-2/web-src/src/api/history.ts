import actionUrls from "#web/config.json";

export type HistoryItem = {
  attempt_id: string;
  status: "received" | "delivered" | "failed";
  capture_id: string | null;
  event_time: string;
  completed_at: string | null;
  error_category: string | null;
};

export type HistoryPage = { items: HistoryItem[]; next_cursor: string | null };

export class HistoryRequestError extends Error {
  readonly code: string;
  constructor(code: string) {
    super(code);
    this.name = "HistoryRequestError";
    this.code = code;
  }
}

const ACTION_URL = actionUrls["welcome-history/get-delivery-history"] ?? actionUrls["get-delivery-history"];

/** Calls the protected history action with the Admin user's IMS token and org. */
export async function fetchHistory(
  ims: { imsToken: string; imsOrgId: string },
  customerId: string,
  cursor?: string | null,
): Promise<HistoryPage> {
  if (!ACTION_URL) throw new HistoryRequestError("action_url_missing");
  const url = new URL(ACTION_URL);
  url.searchParams.set("customer_id", customerId);
  url.searchParams.set("limit", "20");
  if (cursor) url.searchParams.set("cursor", cursor);

  const response = await fetch(url, {
    headers: { Authorization: `Bearer ${ims.imsToken}`, "x-gw-ims-org-id": ims.imsOrgId },
  });
  const body = (await response.json().catch(() => null)) as (HistoryPage & { error?: string }) | null;
  if (!response.ok || !body || !Array.isArray(body.items)) {
    throw new HistoryRequestError(body?.error ?? `http_${response.status}`);
  }
  return { items: body.items, next_cursor: body.next_cursor ?? null };
}
