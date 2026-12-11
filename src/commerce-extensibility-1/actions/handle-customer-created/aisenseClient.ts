export class CaptureError extends Error {
  readonly phase: string;
  readonly captureId?: string;

  constructor(phase: string, captureId?: string) {
    super(`Capture operation failed: ${phase}`);
    this.name = "CaptureError";
    this.phase = phase;
    this.captureId = captureId;
  }
}

function captureUrl(input: string): string {
  const url = new URL(input);
  if (url.protocol !== "https:" || url.username || url.password) {
    throw new Error("Capture URL must be HTTPS without credentials");
  }
  return url.toString();
}

async function postJson(url: string, payload: object, fetcher: typeof fetch): Promise<Response> {
  let lastError: unknown;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const response = await fetcher(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(10000),
      });
      if (response.ok) return response;
      if (![502, 503, 504].includes(response.status) || attempt === 2) {
        throw new Error(`Capture HTTP ${response.status}`);
      }
      lastError = new Error(`Capture HTTP ${response.status}`);
    } catch (error) {
      if (attempt === 2 || !(error instanceof Error) ||
          (!["TimeoutError", "AbortError"].includes(error.name) &&
           (error as NodeJS.ErrnoException).code !== "ETIMEDOUT")) {
        throw error;
      }
      lastError = error;
    }
    await new Promise((resolve) => setTimeout(resolve, 150 * 2 ** attempt));
  }
  throw lastError;
}

export async function sendWelcomeCapture(
  baseUrl: string,
  payload: { email: string; created_at: string },
  fetcher: typeof fetch = fetch,
): Promise<string> {
  let session: unknown;
  try {
    const response = await postJson(captureUrl(baseUrl), {}, fetcher);
    session = await response.json();
  } catch {
    throw new CaptureError("create_capture");
  }
  if (!session || typeof session !== "object" || !("capture_id" in session) ||
      typeof session.capture_id !== "string" || !session.capture_id ||
      !("update_url" in session) || typeof session.update_url !== "string") {
    throw new CaptureError("parse_capture");
  }
  try {
    await postJson(captureUrl(session.update_url), payload, fetcher);
  } catch {
    throw new CaptureError("update_capture", session.capture_id);
  }
  return session.capture_id;
}
