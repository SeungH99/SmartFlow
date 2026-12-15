// Shared request code for every API call from the frontend. It is imported by node --test
// directly, so it uses only erasable TypeScript syntax (no enum or namespace) and relative
// imports with the .ts extension.

// Must equal the keys of PROBLEMS in backend/config/problems.py; tests/api.test.mjs compares them.
export const problemCodes = [
  "INVALID_INPUT",
  "AUTH_REQUIRED",
  "CSRF_FAILED",
  "ROLE_REQUIRED",
  "PASSWORD_CHANGE_REQUIRED",
  "MEMBERSHIP_INACTIVE",
  "CANNOT_CHANGE_SELF",
  "MEMBER_SHARED_ACCOUNT",
  "DEMO_ACCOUNT_PROTECTED",
  "INVALID_CURRENT_PASSWORD",
  "NOT_FOUND",
  "METHOD_NOT_ALLOWED",
  "NOT_ACCEPTABLE",
  "UNSUPPORTED_MEDIA_TYPE",
  "RATE_LIMITED",
  "IDEMPOTENCY_KEY_CONFLICT",
  "INSUFFICIENT_STOCK",
  "ORDER_STATE_CONFLICT",
  "USERNAME_ALREADY_EXISTS",
  "SKU_ALREADY_EXISTS",
  "SHIP_QUANTITY_EXCEEDS_REMAINING",
  "RETURN_EXCEEDS_RETURNABLE",
  "EXTERNAL_ORDER_NO_ALREADY_EXISTS",
  "CUSTOMER_NAME_ALREADY_EXISTS",
  "SUPPLIER_NAME_ALREADY_EXISTS",
  "IMPORT_CONFLICT",
  "PO_STATE_CONFLICT",
  "PO_RECEIPT_EXCEEDS_REMAINING",
  "PRODUCT_HAS_RESERVATION",
  "PRODUCT_HAS_HISTORY",
  "PRODUCT_INACTIVE",
  "UNIT_PRICE_REQUIRED",
  "STOCK_CHANGED",
  "STORAGE_BUSY",
  "STORAGE_INTEGRITY_ERROR",
  "INTERNAL_ERROR",
] as const;

export type ProblemCode = (typeof problemCodes)[number];

// `code` is present only on an error the screen must tell by value, not by its sentence (1.0 기능 3: BELOW_RESERVED on /counted_quantity).
export type FieldError = { field: string; message: string; code?: string };

// One row of the INSUFFICIENT_STOCK shortage list (API spec section 6): the quantity asked for
// and the quantity that was sellable when the server decided.
export type Shortage = { sku: string; requestedQuantity: number; available: number };

// The machine-readable part of ORDER_STATE_CONFLICT (expected_status, current_status,
// provided_version and current_version in the response body). PO_STATE_CONFLICT (2.0 I-6, a purchase order) carries the same four fields.
export type StateConflict = {
  expectedStatus: string;
  // 2.0 I-4: a ship starts from CONFIRMED or PARTIALLY_SHIPPED, so its conflict also lists every expected status (absent when there is only one).
  expectedStatuses?: string[];
  currentStatus: string;
  providedVersion: number;
  currentVersion: number;
};

// 409 PRODUCT_INACTIVE (1.0 기능 2, D3): the draft holds products that are switched off. `products` lists them (id and SKU).
export type InactiveProduct = { id: string; sku: string };

// 409 UNIT_PRICE_REQUIRED (1.0 기능 7, Eng Review 2 D10): the draft has lines without a unit price. `missingPrices` names them: the line
// id, the SKU and the 1-based position in the order.
export type MissingPrice = { lineId: string; sku: string; position: number };

// 409 EXTERNAL_ORDER_NO_ALREADY_EXISTS (2.0 I-1, 원본 주문번호): another order of the organization that is not cancelled already has the number.
// `existingOrder` is that order (id and order number) so the screen can link to it.
export type ExistingOrder = { id: string; orderNo: string };

// 409 STOCK_CHANGED (1.0 기능 3, D6): the on-hand the screen saw (`expectedOnHand`) is not the server's now. The numbers are the
// server's current ones and `asOf` is the time it read them (UTC ISO 8601).
export type StockChange = { expectedOnHand: number; currentOnHand: number; currentReserved: number; asOf: string };

// 409 SHIP_QUANTITY_EXCEEDS_REMAINING (2.0 I-4): a ship asked for more than a line has left. `lines` names each line that went over with the
// quantity it has left now (the server's number).
export type ShipRemaining = { lineId: string; remaining: number };

// 409 RETURN_EXCEEDS_RETURNABLE (2.0 I-5): a return asked for more than a line could still give back (someone returned first). `lines` names each line that
// went over with the quantity that can still be returned now (the server's number).
export type ReturnReturnable = { lineId: string; returnable: number };

// 409 PO_RECEIPT_EXCEEDS_REMAINING (2.0 I-7): a receipt linked to a purchase order line asked for more than the line has left (someone received first). `remaining` is
// the quantity the line has left now (the server's number).

// ship-batch reports one StateConflict per order that did not match, in `conflicts`.
export type BatchConflict = StateConflict & { id: string };

// The server writes title, detail and recovery for people to read. The frontend shows them as
// they are and branches only on code and the HTTP status.
type ProblemText = {
  status: number;
  title?: string;
  detail?: string;
  recovery?: string;
  requestId?: string;
};

// Extension fields are present only when the body carried them in the documented shape. A
// field with a wrong shape is dropped as a whole and the problem itself is kept.
export type Problem =
  // `reservedQuantity`: the 400 BELOW_RESERVED of a stock adjustment says how many confirmed orders reserve (the server's number).
  // `errorCount` and `rowCount`: the 400 of an excel import with row errors (2.0 I-9) lists at most 50 of them in `errors` and says how many there are in all and how
  // many data rows the file had (the server's numbers).
  | (ProblemText & { code: "INVALID_INPUT"; errors: FieldError[]; reservedQuantity?: number; errorCount?: number; rowCount?: number })
  | (ProblemText & { code: "INSUFFICIENT_STOCK"; shortages?: Shortage[] })
  | (ProblemText & {
      code: "ORDER_STATE_CONFLICT";
      stateConflict?: StateConflict;
      conflicts?: BatchConflict[];
    })
  // 409 PO_STATE_CONFLICT (2.0 I-6): the purchase order's status or version is not what the request expected.
  | (ProblemText & { code: "PO_STATE_CONFLICT"; stateConflict?: StateConflict })
  // 409 PRODUCT_HAS_RESERVATION: confirmed orders still reserve `reservedQuantity` of the product (turning it off is refused).
  | (ProblemText & { code: "PRODUCT_HAS_RESERVATION"; reservedQuantity?: number })
  | (ProblemText & { code: "PRODUCT_INACTIVE"; products?: InactiveProduct[] })
  | (ProblemText & { code: "UNIT_PRICE_REQUIRED"; missingPrices?: MissingPrice[] })
  | (ProblemText & { code: "STOCK_CHANGED"; stockChange?: StockChange })
  | (ProblemText & { code: "EXTERNAL_ORDER_NO_ALREADY_EXISTS"; existingOrder?: ExistingOrder })
  | (ProblemText & { code: "SHIP_QUANTITY_EXCEEDS_REMAINING"; shipRemaining?: ShipRemaining[] })
  | (ProblemText & { code: "RETURN_EXCEEDS_RETURNABLE"; returnReturnable?: ReturnReturnable[] })
  | (ProblemText & { code: "PO_RECEIPT_EXCEEDS_REMAINING"; remaining?: number })
  | (ProblemText & {
      code: Exclude<
        ProblemCode,
        | "INVALID_INPUT"
        | "INSUFFICIENT_STOCK"
        | "ORDER_STATE_CONFLICT"
        | "PO_STATE_CONFLICT"
        | "PRODUCT_HAS_RESERVATION"
        | "PRODUCT_INACTIVE"
        | "UNIT_PRICE_REQUIRED"
        | "STOCK_CHANGED"
        | "EXTERNAL_ORDER_NO_ALREADY_EXISTS"
        | "SHIP_QUANTITY_EXCEEDS_REMAINING"
        | "RETURN_EXCEEDS_RETURNABLE"
        | "PO_RECEIPT_EXCEEDS_REMAINING"
      >;
    });

export type ApiResult =
  | { kind: "success"; status: number; data: unknown }
  | { kind: "problem"; problem: Problem }
  // Network failure, the eight-second limit, a redirect, or a body that is not a known problem.
  // From apiWrite it also means the write may or may not have been applied: retry with the
  // same idempotency key.
  | { kind: "unavailable" }
  // Only from apiWrite: the POST was never sent, because the CSRF token could not be obtained or
  // the headers or body could not be built. The write cannot have been applied.
  | { kind: "not-sent" }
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

export type FetchOptions = RequestOptions & { method?: string; body?: string | FormData; timeoutMs?: number };
// method is POST unless the caller asks for PATCH (a draft save) or DELETE (a draft delete).
export type WriteOptions = RequestOptions & { method?: "POST" | "PATCH" | "DELETE"; body?: unknown; idempotencyKey?: string };

// Applies to each request on its own: apiWrite makes two requests, so it can take up to twice this.
const timeLimitMs = 8000;
// An upload carries a file of up to 2 MB and the server reads it before it answers, so it gets longer (the server's own limit is 30 seconds).
const uploadLimitMs = 30000;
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

function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

function parseShortages(value: unknown): Shortage[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const rows: Shortage[] = [];
  for (const row of value) {
    if (!isRecord(row) || typeof row.sku !== "string" || !isCount(row.requested_quantity) || !isCount(row.available)) {
      return undefined;
    }
    rows.push({ sku: row.sku, requestedQuantity: row.requested_quantity, available: row.available });
  }
  return rows;
}

function parseStateConflict(value: unknown): StateConflict | undefined {
  if (!isRecord(value) || typeof value.expected_status !== "string" || typeof value.current_status !== "string" ||
      !isCount(value.provided_version) || !isCount(value.current_version)) {
    return undefined;
  }
  const expectedStatuses =
    Array.isArray(value.expected_statuses) && value.expected_statuses.every((item) => typeof item === "string")
      ? (value.expected_statuses as string[])
      : undefined;
  return {
    expectedStatus: value.expected_status,
    ...(expectedStatuses ? { expectedStatuses } : {}),
    currentStatus: value.current_status,
    providedVersion: value.provided_version,
    currentVersion: value.current_version,
  };
}

function parseInactiveProducts(value: unknown): InactiveProduct[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const rows: InactiveProduct[] = [];
  for (const row of value) {
    if (!isRecord(row) || typeof row.id !== "string" || typeof row.sku !== "string") return undefined;
    rows.push({ id: row.id, sku: row.sku });
  }
  return rows;
}

function parseMissingPrices(value: unknown): MissingPrice[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const rows: MissingPrice[] = [];
  for (const row of value) {
    if (!isRecord(row) || typeof row.line_id !== "string" || typeof row.sku !== "string" || typeof row.position !== "number") {
      return undefined;
    }
    rows.push({ lineId: row.line_id, sku: row.sku, position: row.position });
  }
  return rows;
}

function parseBatchConflicts(value: unknown): BatchConflict[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const rows: BatchConflict[] = [];
  for (const row of value) {
    const conflict = parseStateConflict(row);
    if (!conflict || !isRecord(row) || typeof row.id !== "string") return undefined;
    rows.push({ id: row.id, ...conflict });
  }
  return rows;
}

function parseStockChange(body: Record<string, unknown>): StockChange | null {
  const { expected_on_hand: expected, current_on_hand: current, current_reserved: reserved, as_of: asOf } = body;
  if (!isCount(expected) || !isCount(current) || !isCount(reserved) || typeof asOf !== "string" || Number.isNaN(Date.parse(asOf))) {
    return null;
  }
  return { expectedOnHand: expected, currentOnHand: current, currentReserved: reserved, asOf };
}

function parseShipRemaining(value: unknown): ShipRemaining[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const rows: ShipRemaining[] = [];
  for (const row of value) {
    if (!isRecord(row) || typeof row.line_id !== "string" || row.line_id === "" || !isCount(row.remaining)) return undefined;
    rows.push({ lineId: row.line_id, remaining: row.remaining });
  }
  return rows;
}

function parseReturnReturnable(value: unknown): ReturnReturnable[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const rows: ReturnReturnable[] = [];
  for (const row of value) {
    if (!isRecord(row) || typeof row.line_id !== "string" || row.line_id === "" || !isCount(row.returnable)) return undefined;
    rows.push({ lineId: row.line_id, returnable: row.returnable });
  }
  return rows;
}

function parseExistingOrder(value: unknown): ExistingOrder | undefined {
  if (!isRecord(value) || typeof value.id !== "string" || value.id === "" || typeof value.order_no !== "string" || value.order_no === "") {
    return undefined;
  }
  return { id: value.id, orderNo: value.order_no };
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
    const parsed = errors.map(({ field, message, code }) => ({ field, message, ...(typeof code === "string" ? { code } : {}) }));
    return {
      code: body.code,
      ...text,
      errors: parsed,
      ...(isCount(body.reserved_quantity) ? { reservedQuantity: body.reserved_quantity } : {}),
      ...(isCount(body.error_count) ? { errorCount: body.error_count } : {}),
      ...(isCount(body.row_count) ? { rowCount: body.row_count } : {}),
    };
  }
  if (body.code === "INSUFFICIENT_STOCK") {
    const shortages = parseShortages(body.shortages);
    return shortages ? { code: body.code, ...text, shortages } : { code: body.code, ...text };
  }
  if (body.code === "ORDER_STATE_CONFLICT") {
    const stateConflict = parseStateConflict(body);
    const conflicts = parseBatchConflicts(body.conflicts);
    return {
      code: body.code,
      ...text,
      ...(stateConflict ? { stateConflict } : {}),
      ...(conflicts ? { conflicts } : {}),
    };
  }
  if (body.code === "PO_STATE_CONFLICT") {
    const stateConflict = parseStateConflict(body);
    return stateConflict ? { code: body.code, ...text, stateConflict } : { code: body.code, ...text };
  }
  if (body.code === "PRODUCT_HAS_RESERVATION") {
    return isCount(body.reserved_quantity)
      ? { code: body.code, ...text, reservedQuantity: body.reserved_quantity }
      : { code: body.code, ...text };
  }
  if (body.code === "PRODUCT_INACTIVE") {
    const products = parseInactiveProducts(body.products);
    return products ? { code: body.code, ...text, products } : { code: body.code, ...text };
  }
  if (body.code === "UNIT_PRICE_REQUIRED") {
    const missingPrices = parseMissingPrices(body.missing_prices);
    return missingPrices ? { code: body.code, ...text, missingPrices } : { code: body.code, ...text };
  }
  if (body.code === "EXTERNAL_ORDER_NO_ALREADY_EXISTS") {
    const existingOrder = parseExistingOrder(body.existing_order);
    return existingOrder ? { code: body.code, ...text, existingOrder } : { code: body.code, ...text };
  }
  if (body.code === "SHIP_QUANTITY_EXCEEDS_REMAINING") {
    const shipRemaining = parseShipRemaining(body.lines);
    return shipRemaining ? { code: body.code, ...text, shipRemaining } : { code: body.code, ...text };
  }
  if (body.code === "RETURN_EXCEEDS_RETURNABLE") {
    const returnReturnable = parseReturnReturnable(body.lines);
    return returnReturnable ? { code: body.code, ...text, returnReturnable } : { code: body.code, ...text };
  }
  if (body.code === "PO_RECEIPT_EXCEEDS_REMAINING") {
    return isCount(body.remaining) ? { code: body.code, ...text, remaining: body.remaining } : { code: body.code, ...text };
  }
  if (body.code === "STOCK_CHANGED") {
    const stockChange = parseStockChange(body);
    return stockChange ? { code: body.code, ...text, stockChange } : { code: body.code, ...text };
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

// 어느 화면에서든 서버가 이 두 가지로 답하면 화면이 따로 다루지 않고 같은 곳으로 보낸다(1.0 기능 5).
//   403 PASSWORD_CHANGE_REQUIRED: 임시 비밀번호 사용자는 비밀번호 변경 화면(/password)으로.
//   403 MEMBERSHIP_INACTIVE: 이 조직의 소속이 꺼졌다. 같은 주소를 다시 열면 서버가 「이 조직에 접근할 수 없습니다」를 그린다.
// 앱 셸(SessionBoundary)이 브라우저에서만 처리기를 등록하므로 서버 읽기와 node --test는 영향이 없다.
export type ProblemListener = (problem: Problem) => void;
let problemListener: ProblemListener | null = null;

export function setProblemListener(listener: ProblemListener | null): void {
  problemListener = listener;
}

function notify(result: ApiResult): ApiResult {
  if (result.kind === "problem" && problemListener && result.problem.status === 403 &&
      (result.problem.code === "PASSWORD_CHANGE_REQUIRED" || result.problem.code === "MEMBERSHIP_INACTIVE")) {
    try {
      problemListener(result.problem);
    } catch {
      // 처리기의 실패가 요청 결과를 바꾸지 않는다.
    }
  }
  return result;
}

export async function apiFetch(path: string, options: FetchOptions = {}): Promise<ApiResult> {
  return notify(await fetchOnce(path, options));
}

async function fetchOnce(path: string, options: FetchOptions): Promise<ApiResult> {
  const { origin, headers, signal, method, body, timeoutMs = timeLimitMs } = options;
  // Every request gets its own eight-second limit (an upload more). A caller's signal cancels in addition to it.
  const limit = AbortSignal.timeout(timeoutMs);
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

// Fetches a fresh CSRF token, then sends the write (POST unless options.method says PATCH or DELETE). The
// same idempotencyKey must be reused when the same intent is sent again (a retry after a lost
// response), so the caller owns the key. "not-sent" means nothing reached the write endpoint.
export async function apiWrite(path: string, options: WriteOptions = {}): Promise<ApiResult> {
  const { origin, headers, signal, method = "POST", body, idempotencyKey } = options;

  const csrf = await apiFetch(csrfPath, { origin, signal });
  if (csrf.kind === "aborted") return csrf;
  if (csrf.kind !== "success" || !isRecord(csrf.data) ||
      typeof csrf.data.csrf_token !== "string" || !csrf.data.csrf_token) {
    return { kind: "not-sent" };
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
    return { kind: "not-sent" };
  }

  if (signal?.aborted) return { kind: "aborted" };
  const result = await apiFetch(path, { origin, signal, method, headers: writeHeaders, body: json });
  // The POST may have reached the server before the caller cancelled it.
  return result.kind === "aborted" ? { kind: "unavailable" } : result;
}

export type UploadOptions = RequestOptions & {
  file: Blob;
  // The name the server sees (it never trusts or echoes it).
  fileName?: string;
  // Absent for the check (?dry_run=1), which writes nothing and needs no key. The apply needs one, and the same key goes with the same file when it is sent again.
  idempotencyKey?: string;
};

// Sends one file as multipart/form-data (the two excel import paths only, 2.0 I-9). Like apiWrite it fetches a fresh CSRF token first and returns "not-sent" when
// the POST never went out. The Content-Type is left to the browser so it writes the boundary. The upload has its own, longer time limit.
export async function apiUpload(path: string, options: UploadOptions): Promise<ApiResult> {
  const { origin, headers, signal, file, fileName, idempotencyKey } = options;

  const csrf = await apiFetch(csrfPath, { origin, signal });
  if (csrf.kind === "aborted") return csrf;
  if (csrf.kind !== "success" || !isRecord(csrf.data) ||
      typeof csrf.data.csrf_token !== "string" || !csrf.data.csrf_token) {
    return { kind: "not-sent" };
  }

  let uploadHeaders: Headers;
  let form: FormData;
  try {
    uploadHeaders = new Headers(headers);
    uploadHeaders.set("X-CSRFToken", csrf.data.csrf_token);
    if (idempotencyKey) uploadHeaders.set("Idempotency-Key", idempotencyKey);
    form = new FormData();
    if (fileName === undefined) form.append("file", file);
    else form.append("file", file, fileName);
  } catch {
    return { kind: "not-sent" };
  }

  if (signal?.aborted) return { kind: "aborted" };
  const result = await apiFetch(path, { origin, signal, method: "POST", headers: uploadHeaders, body: form, timeoutMs: uploadLimitMs });
  // The POST may have reached the server before the caller cancelled it.
  return result.kind === "aborted" ? { kind: "unavailable" } : result;
}

// An excel export has the time of a read that builds a whole file (the server's limit is 30 seconds), so it gets the upload's limit.
export type DownloadResult =
  | { kind: "success"; blob: Blob; fileName: string | null }
  | Exclude<ApiResult, { kind: "success" } | { kind: "not-sent" }>;

export type DownloadOptions = RequestOptions;

// The file name the server chose, from Content-Disposition (2.0 I-10). `filename*=UTF-8''...` (RFC 5987, the Korean name) wins over the ASCII
// `filename="..."`. A value that cannot be decoded, or a name with a path in it, is dropped (null): the caller then names the file itself.
export function parseContentDisposition(value: string | null): string | null {
  if (!value) return null;
  const extended = /filename\*\s*=\s*UTF-8''([^;]+)/i.exec(value);
  let name: string | null = null;
  if (extended) {
    try {
      name = decodeURIComponent(extended[1].trim());
    } catch {
      name = null;
    }
  }
  if (name === null) {
    const plain = /filename\s*=\s*"([^"]*)"/i.exec(value) ?? /filename\s*=\s*([^;\s]+)/i.exec(value);
    name = plain ? plain[1] : null;
  }
  if (name === null || name === "" || /[\\/\u0000-\u001f]/.test(name)) return null;
  return name;
}

// GET a file with the session cookie (no CSRF: a read). A 2xx answer is the file as a Blob and its server-chosen name. Anything else is
// read as the JSON problem it is, by the same parser as every other call (so a 400 INVALID_INPUT of the row limit keeps its message and a
// 403 PASSWORD_CHANGE_REQUIRED reaches the shell's listener). No special Accept header goes out: the server's JSON renderer answers `*/*`.
export async function apiDownload(path: string, options: DownloadOptions = {}): Promise<DownloadResult> {
  const { origin, headers, signal } = options;
  const limit = AbortSignal.timeout(uploadLimitMs);
  try {
    const response = await fetch(origin ? new URL(path, origin) : path, {
      method: "GET",
      headers,
      cache: "no-store",
      credentials: "same-origin",
      redirect: "error",
      signal: signal ? eitherSignal(limit, signal) : limit,
    });
    if (response.ok) {
      const blob = await response.blob();
      return { kind: "success", blob, fileName: parseContentDisposition(response.headers.get("Content-Disposition")) };
    }
    const text = await response.text();
    let data: unknown = null;
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        return { kind: "unavailable" };
      }
    }
    const problem = parseProblem(response.status, data);
    const result: ApiResult = problem ? { kind: "problem", problem } : { kind: "unavailable" };
    notify(result);
    return result as DownloadResult;
  } catch {
    return signal?.aborted && !limit.aborted ? { kind: "aborted" } : { kind: "unavailable" };
  }
}
