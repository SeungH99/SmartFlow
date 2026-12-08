// Shared request code for every API call from the frontend. It is imported by node --test
// directly, so it uses only erasable TypeScript syntax (no enum or namespace) and relative
// imports with the .ts extension.

// Must equal the keys of PROBLEMS in backend/config/problems.py; tests/api.test.mjs compares them.
export const problemCodes = [
  "INVALID_INPUT",
  "AUTH_REQUIRED",
  "CSRF_FAILED",
  "ROLE_REQUIRED",
  "NOT_FOUND",
  "METHOD_NOT_ALLOWED",
  "NOT_ACCEPTABLE",
  "UNSUPPORTED_MEDIA_TYPE",
  "IDEMPOTENCY_KEY_CONFLICT",
  "INSUFFICIENT_STOCK",
  "ORDER_STATE_CONFLICT",
  "STORAGE_BUSY",
  "STORAGE_INTEGRITY_ERROR",
  "INTERNAL_ERROR",
] as const;

export type ProblemCode = (typeof problemCodes)[number];

export type FieldError = { field: string; message: string };

// The server writes title, detail and recovery for people to read. The frontend shows them as
// they are and branches only on code and the HTTP status.
type ProblemText = {
  status: number;
  title?: string;
  detail?: string;
  recovery?: string;
  requestId?: string;
};

export type Problem =
  | (ProblemText & { code: "INVALID_INPUT"; errors: FieldError[] })
  | (ProblemText & { code: Exclude<ProblemCode, "INVALID_INPUT"> });

export type ApiResult =
  | { kind: "success"; status: number; data: unknown }
  | { kind: "problem"; problem: Problem }
  // Network failure, the eight-second limit, a redirect, or a body that is not a known problem.
  // From apiWrite it also means the write may or may not have been applied: retry with the
  // same idempotency key.
  | { kind: "unavailable" }
  // The caller cancelled through its own signal before anything was written, for example a
  // stale search. apiWrite never returns it once the POST has been sent.
  | { kind: "aborted" };

type RequestOptions = {
  // Absolute origin for server-side reads (readSession). Browser calls stay relative to the page.
  // apiWrite also accepts it, but outside a browser there is no cookie jar to carry the CSRF
  // cookie from the token request to the POST, so a real backend rejects that write.
  origin?: string;
  headers?: HeadersInit;
  signal?: AbortSignal;
};

export type FetchOptions = RequestOptions & { method?: string; body?: string };
export type WriteOptions = RequestOptions & { body?: unknown; idempotencyKey?: string };

// Applies to each request on its own: apiWrite makes two requests, so it can take up to twice this.
const timeLimitMs = 8000;
const csrfPath = "/api/v1/auth/csrf/";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isProblemCode(value: unknown): value is ProblemCode {
  return typeof value === "string" && (problemCodes as readonly string[]).includes(value);
}

function isFieldError(value: unknown): value is FieldError {
  return isRecord(value) && typeof value.field === "string" && typeof value.message === "string";
}

export function parseProblem(status: number, body: unknown): Problem | null {
  if (!isRecord(body) || !isProblemCode(body.code)) return null;

  const text: ProblemText = { status };
  if (typeof body.title === "string") text.title = body.title;
  if (typeof body.detail === "string") text.detail = body.detail;
  if (typeof body.recovery === "string") text.recovery = body.recovery;
  if (typeof body.request_id === "string") text.requestId = body.request_id;

  if (body.code === "INVALID_INPUT") {
    const errors = Array.isArray(body.errors) ? body.errors.filter(isFieldError) : [];
    return { code: body.code, ...text, errors: errors.map(({ field, message }) => ({ field, message })) };
  }
  return { code: body.code, ...text };
}

// AbortSignal.any is missing from some browsers Next.js 16 supports (Chrome 111+, Safari 16.4+).
function eitherSignal(first: AbortSignal, second: AbortSignal): AbortSignal {
  if (typeof AbortSignal.any === "function") return AbortSignal.any([first, second]);
  const either = new AbortController();
  for (const source of [first, second]) {
    if (source.aborted) {
      either.abort(source.reason);
      break;
    }
    source.addEventListener("abort", () => either.abort(source.reason), { once: true, signal: either.signal });
  }
  return either.signal;
}

export async function apiFetch(path: string, options: FetchOptions = {}): Promise<ApiResult> {
  const { origin, headers, signal, method, body } = options;
  // Every request gets its own eight-second limit. A caller's signal cancels in addition to it.
  const limit = AbortSignal.timeout(timeLimitMs);
  try {
    const response = await fetch(origin ? new URL(path, origin) : path, {
      method,
      headers,
      body,
      cache: "no-store",
      credentials: "same-origin",
      redirect: "error",
      signal: signal ? eitherSignal(limit, signal) : limit,
    });
    const text = await response.text();
    let data: unknown = null;
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        return { kind: "unavailable" };
      }
    }
    if (response.ok) return { kind: "success", status: response.status, data };

    const problem = parseProblem(response.status, data);
    return problem ? { kind: "problem", problem } : { kind: "unavailable" };
  } catch {
    // An abort by the caller is not a failure of the backend.
    return signal?.aborted && !limit.aborted ? { kind: "aborted" } : { kind: "unavailable" };
  }
}

// Fetches a fresh CSRF token, then POSTs. The same idempotencyKey must be reused when the
// same intent is sent again (a retry after a lost response), so the caller owns the key.
export async function apiWrite(path: string, options: WriteOptions = {}): Promise<ApiResult> {
  const { origin, headers, signal, body, idempotencyKey } = options;

  const csrf = await apiFetch(csrfPath, { origin, signal });
  if (csrf.kind === "aborted") return csrf;
  if (csrf.kind !== "success" || !isRecord(csrf.data) ||
      typeof csrf.data.csrf_token !== "string" || !csrf.data.csrf_token) {
    return { kind: "unavailable" };
  }

  let writeHeaders: Headers;
  let json: string | undefined;
  try {
    writeHeaders = new Headers(headers);
    writeHeaders.set("X-CSRFToken", csrf.data.csrf_token);
    if (idempotencyKey) writeHeaders.set("Idempotency-Key", idempotencyKey);
    if (body !== undefined) writeHeaders.set("Content-Type", "application/json");
    json = body === undefined ? undefined : JSON.stringify(body);
  } catch {
    // An invalid header or a body JSON cannot encode (BigInt, a cycle). Nothing was sent.
    return { kind: "unavailable" };
  }

  if (signal?.aborted) return { kind: "aborted" };
  const result = await apiFetch(path, { origin, signal, method: "POST", headers: writeHeaders, body: json });
  // The POST may have reached the server before the caller cancelled it.
  return result.kind === "aborted" ? { kind: "unavailable" } : result;
}
