import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { after, before, test } from "node:test";
import { apiFetch, apiUpload, apiWrite, parseProblem, problemCodes, setProblemListener } from "../lib/api.ts";

let respond;
let received;
let server;
let serverUrl;

before(async () => {
  server = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    received.push({
      method: request.method,
      url: request.url,
      headers: request.headers,
      body: Buffer.concat(chunks).toString(),
    });
    if (request.url === "/api/v1/auth/csrf/" && respond.csrf) return respond.csrf(response);
    respond.main(response);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  serverUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
});

function serve(main, csrf = (response) => response.writeHead(200).end(JSON.stringify({ csrf_token: "virtual-token" }))) {
  respond = { main, csrf };
  received = [];
}

const json = (status, body) => (response) => response.writeHead(status).end(JSON.stringify(body));

// Waits until the stub has received count requests, and fails instead of hanging when a
// request is never sent.
async function requestsReceived(count) {
  const deadline = Date.now() + 2000;
  while (received.length < count) {
    if (Date.now() > deadline) assert.fail(`expected ${count} requests, received ${received.length}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

// The backend keeps every problem code as a key of PROBLEMS in config/problems.py. The frontend
// branches on the same strings, so a code added or renamed on one side only fails here.
test("the frontend problem codes are exactly the backend PROBLEMS keys", () => {
  const source = readFileSync(new URL("../../backend/config/problems.py", import.meta.url), "utf8");
  // \r?\n: a Windows checkout may have CRLF line endings.
  const block = source.match(/^PROBLEMS = \{\r?\n([\s\S]*?)^\}/m);
  assert.ok(block, "PROBLEMS dict not found in backend/config/problems.py");
  const backendCodes = [...block[1].matchAll(/^ {4}"([A-Z_]+)": \(/gm)].map((match) => match[1]);
  assert.ok(backendCodes.length > 0, "no codes parsed from PROBLEMS");
  assert.deepEqual([...problemCodes].sort(), backendCodes.sort());
});

// RATE_LIMITED is not raised by Django. The gateway's nginx answers it (deploy/nginx/prod.conf.template, @erp_429) and has to word it
// exactly like PROBLEMS, because the login screen shows that wording and the code is documented there.
test("the gateway's 429 body carries the RATE_LIMITED strings of the backend PROBLEMS", () => {
  const source = readFileSync(new URL("../../backend/config/problems.py", import.meta.url), "utf8");
  const entry = source.match(/^ {4}"RATE_LIMITED": \(\r?\n\s+(\d+),\r?\n\s+"([^"]+)",\r?\n\s+"([^"]+)",\r?\n\s+"([^"]+)",\r?\n\s+\),/m);
  assert.ok(entry, "RATE_LIMITED entry not found in backend/config/problems.py");
  const [, status, title, detail, recovery] = entry;
  const template = readFileSync(new URL("../../deploy/nginx/prod.conf.template", import.meta.url), "utf8");
  const block = template.match(/location @erp_429 \{[\s\S]*?\n {4}\}/);
  assert.ok(block, "location @erp_429 not found in deploy/nginx/prod.conf.template");
  const returned = block[0].match(/return (\d+) '(\{.*\})';/);
  assert.ok(returned, "return of @erp_429 not found");
  assert.equal(returned[1], status);
  // nginx fills $request_id when it answers; the rest of the body is a fixed JSON document.
  const body = JSON.parse(returned[2].replace("$request_id", "0".repeat(32)));
  assert.deepEqual(body, {
    type: "urn:smartflow:problem:rate-limited",
    title,
    status: Number(status),
    detail,
    code: "RATE_LIMITED",
    request_id: "0".repeat(32),
    recovery,
  });
});

test("a 2xx response is a success that carries the parsed JSON body, or null when there is no body", async () => {
  serve(json(200, { organizations: [] }));
  assert.deepEqual(await apiFetch("/api/v1/auth/session/", { origin: serverUrl }), {
    kind: "success", status: 200, data: { organizations: [] },
  });

  serve((response) => response.writeHead(204).end());
  assert.deepEqual(await apiFetch("/api/v1/auth/logout/", { origin: serverUrl, method: "POST" }), {
    kind: "success", status: 204, data: null,
  });

  serve((response) => response.writeHead(200).end("<html>not json</html>"));
  assert.deepEqual(await apiFetch("/api/v1/auth/session/", { origin: serverUrl }), { kind: "unavailable" });
});

test("an error response with a known code becomes a typed problem, and anything else is unavailable", async () => {
  serve(json(400, {
    type: "urn:smartflow:problem:invalid-input",
    title: "입력값을 확인하세요",
    status: 400,
    detail: "요청 형식이나 필수 입력값이 올바르지 않습니다.",
    code: "INVALID_INPUT",
    request_id: "virtual-request",
    recovery: "표시된 입력값을 수정해 다시 시도하세요.",
    errors: [{ field: "/username", message: "올바른 문자열을 입력하세요." }],
  }));
  assert.deepEqual(await apiFetch("/api/v1/auth/login/", { origin: serverUrl }), {
    kind: "problem",
    problem: {
      code: "INVALID_INPUT",
      status: 400,
      title: "입력값을 확인하세요",
      detail: "요청 형식이나 필수 입력값이 올바르지 않습니다.",
      recovery: "표시된 입력값을 수정해 다시 시도하세요.",
      requestId: "virtual-request",
      errors: [{ field: "/username", message: "올바른 문자열을 입력하세요." }],
    },
  });

  serve(json(403, { code: "ROLE_REQUIRED" }));
  assert.deepEqual(await apiFetch("/api/v1/orders/", { origin: serverUrl }), {
    kind: "problem", problem: { code: "ROLE_REQUIRED", status: 403 },
  });

  for (const unusable of [
    json(409, { code: "NOT_A_BACKEND_CODE" }),
    json(500, ["INTERNAL_ERROR"]),
    (response) => response.writeHead(502).end("<html>Bad Gateway</html>"),
    (response) => response.writeHead(503).end(),
    (response) => response.writeHead(302, { Location: "/followed" }).end(),
  ]) {
    serve(unusable);
    assert.deepEqual(await apiFetch("/api/v1/orders/", { origin: serverUrl }), { kind: "unavailable" });
  }
  assert.ok(received.every((request) => request.url !== "/followed"), "a redirect was followed");
});

test("parseProblem keeps only well-formed field errors on INVALID_INPUT and drops errors elsewhere", () => {
  assert.deepEqual(parseProblem(400, { code: "INVALID_INPUT", errors: [{ field: "", message: "올바른 JSON을 입력하세요." }, { field: 1 }, "x"] }), {
    code: "INVALID_INPUT", status: 400, errors: [{ field: "", message: "올바른 JSON을 입력하세요." }],
  });
  assert.deepEqual(parseProblem(400, { code: "INVALID_INPUT" }), { code: "INVALID_INPUT", status: 400, errors: [] });
  assert.deepEqual(parseProblem(404, { code: "NOT_FOUND", errors: [{ field: "", message: "x" }], title: 7 }), {
    code: "NOT_FOUND", status: 404,
  });
  assert.equal(parseProblem(404, null), null);
  assert.equal(parseProblem(404, { code: "toString" }), null);
});

// Value: protects=the shortage table and the state-conflict panel have their numbers;
// fails_when=a backend field name or shape is read wrongly. The bodies are the backend's own
// (API spec section 6 and backend/tests/test_order_confirm.py), not made up here.
test("409 problems keep the shortages and the state-conflict fields, and drop a field of the wrong shape", () => {
  const stock = {
    type: "urn:smartflow:problem:insufficient-stock", title: "재고가 부족합니다", status: 409, code: "INSUFFICIENT_STOCK",
    request_id: "req-example-1",
    shortages: [{ sku: "A-01", requested_quantity: 2, available: 1 }, { sku: "B-02", requested_quantity: 5, available: 0 }],
  };
  assert.deepEqual(parseProblem(409, stock), {
    code: "INSUFFICIENT_STOCK", status: 409, title: "재고가 부족합니다", requestId: "req-example-1",
    shortages: [{ sku: "A-01", requestedQuantity: 2, available: 1 }, { sku: "B-02", requestedQuantity: 5, available: 0 }],
  });
  for (const shortages of [undefined, null, "A-01", [{ sku: "A-01", requested_quantity: "2", available: 1 }], [{ sku: "A-01", requested_quantity: 2, available: 1 }, null], [{ sku: "A-01", requested_quantity: 1.5, available: 1 }]]) {
    assert.deepEqual(parseProblem(409, { ...stock, shortages }), {
      code: "INSUFFICIENT_STOCK", status: 409, title: "재고가 부족합니다", requestId: "req-example-1",
    });
  }

  const state = { code: "ORDER_STATE_CONFLICT", expected_status: "DRAFT", current_status: "CONFIRMED", provided_version: 1, current_version: 2 };
  assert.deepEqual(parseProblem(409, state), {
    code: "ORDER_STATE_CONFLICT", status: 409,
    stateConflict: { expectedStatus: "DRAFT", currentStatus: "CONFIRMED", providedVersion: 1, currentVersion: 2 },
  });
  for (const broken of [{ current_version: "2" }, { expected_status: 7 }, { provided_version: undefined }]) {
    assert.deepEqual(parseProblem(409, { ...state, ...broken }), { code: "ORDER_STATE_CONFLICT", status: 409 });
  }

  // ship-batch: only a top-level `conflicts` array, one entry per order that did not match.
  const batch = { code: "ORDER_STATE_CONFLICT", conflicts: [{ id: "o-1", expected_status: "CONFIRMED", current_status: "SHIPPED", provided_version: 3, current_version: 4 }] };
  assert.deepEqual(parseProblem(409, batch), {
    code: "ORDER_STATE_CONFLICT", status: 409,
    conflicts: [{ id: "o-1", expectedStatus: "CONFIRMED", currentStatus: "SHIPPED", providedVersion: 3, currentVersion: 4 }],
  });
  assert.deepEqual(parseProblem(409, { code: "ORDER_STATE_CONFLICT", conflicts: [{ id: "o-1" }] }), { code: "ORDER_STATE_CONFLICT", status: 409 });
  // Extension fields of one code are not read for another.
  assert.deepEqual(parseProblem(409, { ...stock, code: "IDEMPOTENCY_KEY_CONFLICT" }), {
    code: "IDEMPOTENCY_KEY_CONFLICT", status: 409, title: "재고가 부족합니다", requestId: "req-example-1",
  });
});

test("a request cancelled through the caller's signal reports aborted, not unavailable", async (t) => {
  const timeouts = t.mock.method(AbortSignal, "timeout");

  serve(() => {});
  const controller = new AbortController();
  const pending = apiFetch("/api/v1/products/", { origin: serverUrl, signal: controller.signal });
  await requestsReceived(1);
  controller.abort();
  assert.deepEqual(await pending, { kind: "aborted" });

  const cancelled = new AbortController();
  cancelled.abort();
  assert.deepEqual(await apiFetch("/api/v1/products/", { origin: serverUrl, signal: cancelled.signal }), { kind: "aborted" });

  // The caller's signal adds to the eight-second limit; it does not replace it.
  assert.deepEqual(timeouts.mock.calls.map((call) => call.arguments[0]), [8000, 8000]);
});

test("an expired time limit reports unavailable even when the caller also passed a signal", async (t) => {
  const limits = [];
  t.mock.method(AbortSignal, "timeout", () => {
    limits.push(new AbortController());
    return limits.at(-1).signal;
  });
  serve(() => {
    for (const limit of limits.splice(0)) limit.abort(new DOMException("time limit expired", "TimeoutError"));
  });
  const caller = new AbortController();
  assert.deepEqual(await apiFetch("/api/v1/products/", { origin: serverUrl, signal: caller.signal }), { kind: "unavailable" });
  assert.equal(caller.signal.aborted, false);
});

// Next.js 16 supports Chrome 111+ and Safari 16.4+, which lack AbortSignal.any (Chrome 116,
// Safari 17.4). Without it the caller's signal and the time limit must still both work.
test("cancelling and the time limit still work where AbortSignal.any is missing", async (t) => {
  const any = AbortSignal.any;
  delete AbortSignal.any;
  try {
    serve(() => {});
    const controller = new AbortController();
    const pending = apiFetch("/api/v1/products/", { origin: serverUrl, signal: controller.signal });
    await requestsReceived(1);
    controller.abort();
    assert.deepEqual(await pending, { kind: "aborted" });

    const cancelled = new AbortController();
    cancelled.abort();
    assert.deepEqual(await apiFetch("/api/v1/products/", { origin: serverUrl, signal: cancelled.signal }), { kind: "aborted" });

    const limits = [];
    t.mock.method(AbortSignal, "timeout", () => {
      limits.push(new AbortController());
      return limits.at(-1).signal;
    });
    serve(() => {
      for (const limit of limits.splice(0)) limit.abort(new DOMException("time limit expired", "TimeoutError"));
    });
    assert.deepEqual(await apiFetch("/api/v1/products/", { origin: serverUrl, signal: new AbortController().signal }), {
      kind: "unavailable",
    });
  } finally {
    AbortSignal.any = any;
  }
});

test("apiWrite posts JSON with a fresh CSRF token and the idempotency key when one is given", async () => {
  serve(json(201, { id: "order-1" }));
  assert.deepEqual(await apiWrite("/api/v1/orders/", {
    origin: serverUrl, body: { lines: [{ sku: "SKU-1", quantity: 2 }] }, idempotencyKey: "virtual-key-1",
  }), { kind: "success", status: 201, data: { id: "order-1" } });

  assert.deepEqual(received.map(({ method, url }) => [method, url]), [
    ["GET", "/api/v1/auth/csrf/"],
    ["POST", "/api/v1/orders/"],
  ]);
  const post = received[1];
  assert.equal(post.headers["x-csrftoken"], "virtual-token");
  assert.equal(post.headers["idempotency-key"], "virtual-key-1");
  assert.equal(post.headers["content-type"], "application/json");
  assert.deepEqual(JSON.parse(post.body), { lines: [{ sku: "SKU-1", quantity: 2 }] });

  serve((response) => response.writeHead(204).end());
  assert.deepEqual(await apiWrite("/api/v1/auth/logout/", { origin: serverUrl }), { kind: "success", status: 204, data: null });
  const bare = received[1];
  assert.equal(bare.method, "POST");
  assert.equal(bare.headers["idempotency-key"], undefined);
  assert.equal(bare.headers["content-type"], undefined);
  assert.equal(bare.body, "");
});

// Value: protects=a draft save goes out as PATCH and every other write stays a POST;
// fails_when=the method option is ignored or the default changes.
test("apiWrite sends PATCH when asked and POST otherwise", async () => {
  serve(json(200, { id: "order-1" }));
  await apiWrite("/api/v1/orders/order-1/", { origin: serverUrl, method: "PATCH", body: { version: 1 }, idempotencyKey: "virtual-key-3" });
  await apiWrite("/api/v1/orders/", { origin: serverUrl, body: {} });
  assert.deepEqual(received.filter(({ url }) => !url.includes("csrf")).map(({ method }) => method), ["PATCH", "POST"]);
  assert.equal(received[1].headers["idempotency-key"], "virtual-key-3");
});

test("apiWrite never posts when the CSRF token cannot be obtained", async () => {
  for (const csrf of [
    (response) => response.writeHead(503).end(),
    json(403, { code: "AUTH_REQUIRED" }),
    json(200, { csrf_token: "" }),
    json(200, { csrf_token: 7 }),
    (response) => response.writeHead(200).end("<html>not json</html>"),
  ]) {
    serve(json(201, {}), csrf);
    assert.deepEqual(await apiWrite("/api/v1/orders/", { origin: serverUrl, body: {} }), { kind: "not-sent" });
    assert.deepEqual(received.map(({ url }) => url), ["/api/v1/auth/csrf/"]);
  }

  const controller = new AbortController();
  serve(json(201, {}), () => controller.abort());
  assert.deepEqual(await apiWrite("/api/v1/orders/", { origin: serverUrl, body: {}, signal: controller.signal }), { kind: "aborted" });
  assert.deepEqual(received.map(({ url }) => url), ["/api/v1/auth/csrf/"]);
  // Cancelled after the token arrived but before the POST went out: still nothing written.
  const late = new AbortController();
  serve(json(201, {}), (response) => {
    response.writeHead(200).end(JSON.stringify({ csrf_token: "virtual-token" }));
    late.abort();
  });
  assert.deepEqual(await apiWrite("/api/v1/orders/", { origin: serverUrl, body: {}, signal: late.signal }), { kind: "aborted" });
  assert.deepEqual(received.map(({ url }) => url), ["/api/v1/auth/csrf/"]);
});

// Once the POST is sent the server may already have applied it. Reporting "aborted" would let
// the caller treat the write as never sent; "unavailable" tells it to retry with the same key.
test("apiWrite reports unavailable, not aborted, when cancelled after the POST was sent", async () => {
  serve(() => {});
  const controller = new AbortController();
  const pending = apiWrite("/api/v1/orders/", { origin: serverUrl, body: {}, idempotencyKey: "virtual-key-2", signal: controller.signal });
  await requestsReceived(2);
  controller.abort();
  assert.deepEqual(await pending, { kind: "unavailable" });
});

test("apiWrite resolves to not-sent instead of throwing when the request cannot be built", async () => {
  serve(json(201, {}));
  assert.deepEqual(await apiWrite("/api/v1/orders/", { origin: serverUrl, body: { quantity: 10n } }), { kind: "not-sent" });
  assert.deepEqual(await apiWrite("/api/v1/orders/", { origin: serverUrl, headers: { "Bad Header": "x" } }), { kind: "not-sent" });
  assert.ok(received.every(({ method }) => method !== "POST"), "a request that could not be built was posted");
});

test("requests stay uncached, on the same origin for credentials, and relative when no origin is given", async (t) => {
  const fetched = t.mock.method(globalThis, "fetch", async () => new Response(null, { status: 204 }));
  await apiFetch("/api/v1/auth/session/", { headers: { Cookie: "sessionid=virtual" } });
  const [input, init] = fetched.mock.calls[0].arguments;
  assert.equal(input, "/api/v1/auth/session/");
  assert.equal(init.cache, "no-store");
  assert.equal(init.credentials, "same-origin");
  assert.equal(init.redirect, "error");
  assert.equal(new Headers(init.headers).get("cookie"), "sessionid=virtual");
});

test("the product problems keep their extension fields only in the documented shape", () => {
  assert.deepEqual(parseProblem(409, { code: "PRODUCT_HAS_RESERVATION", reserved_quantity: 3, request_id: "r1" }), {
    code: "PRODUCT_HAS_RESERVATION", status: 409, requestId: "r1", reservedQuantity: 3,
  });
  assert.deepEqual(parseProblem(409, { code: "PRODUCT_HAS_RESERVATION", reserved_quantity: "3" }), {
    code: "PRODUCT_HAS_RESERVATION", status: 409,
  });
  assert.deepEqual(parseProblem(409, { code: "PRODUCT_INACTIVE", products: [{ id: "p1", sku: "BLK-150-CH" }] }), {
    code: "PRODUCT_INACTIVE", status: 409, products: [{ id: "p1", sku: "BLK-150-CH" }],
  });
  // One bad row drops the whole list and keeps the problem.
  assert.deepEqual(parseProblem(409, { code: "PRODUCT_INACTIVE", products: [{ id: "p1" }] }), { code: "PRODUCT_INACTIVE", status: 409 });
  for (const code of ["SKU_ALREADY_EXISTS", "PRODUCT_HAS_HISTORY"]) {
    assert.deepEqual(parseProblem(409, { code }), { code, status: 409 });

test("an INVALID_INPUT error keeps its code and the reserved quantity when the server gave them, and nothing extra otherwise", () => {
  const body = {
    code: "INVALID_INPUT",
    errors: [{ field: "/counted_quantity", message: "예약보다 적습니다", code: "BELOW_RESERVED" }, { field: "/note", message: "x" }],
    reserved_quantity: 360,
  };
  assert.deepEqual(parseProblem(400, body), {
    code: "INVALID_INPUT", status: 400, reservedQuantity: 360,
    errors: [{ field: "/counted_quantity", message: "예약보다 적습니다", code: "BELOW_RESERVED" }, { field: "/note", message: "x" }],
  });
  // A code that is not text and a quantity that is not a count are dropped; the error itself stays.
  assert.deepEqual(parseProblem(400, { code: "INVALID_INPUT", errors: [{ field: "/a", message: "m", code: 5 }], reserved_quantity: -1 }), {
    code: "INVALID_INPUT", status: 400, errors: [{ field: "/a", message: "m" }],
  });
});

test("a STOCK_CHANGED problem carries the server's current numbers and time, and a wrong shape drops them as a whole", () => {
  const body = { code: "STOCK_CHANGED", expected_on_hand: 1600, current_on_hand: 1640, current_reserved: 360, as_of: "2026-12-10T00:30:00Z" };
  assert.deepEqual(parseProblem(409, body), {
    code: "STOCK_CHANGED", status: 409,
    stockChange: { expectedOnHand: 1600, currentOnHand: 1640, currentReserved: 360, asOf: "2026-12-10T00:30:00Z" },
  });
  for (const patch of [{ expected_on_hand: "1600" }, { current_on_hand: -1 }, { current_reserved: 1.5 }, { as_of: "x" }, { as_of: undefined }]) {
    assert.deepEqual(parseProblem(409, { ...body, ...patch }), { code: "STOCK_CHANGED", status: 409 }, JSON.stringify(patch));
  }
});
  }
});

// 2.0 I-1: the 409 names the order that already has the original order number; a wrong shape drops the field as a whole and keeps the problem.
test("an EXTERNAL_ORDER_NO_ALREADY_EXISTS problem carries the existing order's id and number, and a wrong shape drops them as a whole", () => {
  const body = { code: "EXTERNAL_ORDER_NO_ALREADY_EXISTS", existing_order: { id: "o-9", order_no: "SO-2026-001279" } };
  assert.deepEqual(parseProblem(409, body), {
    code: "EXTERNAL_ORDER_NO_ALREADY_EXISTS", status: 409,
    existingOrder: { id: "o-9", orderNo: "SO-2026-001279" },
  });
  for (const existing_order of [undefined, null, "SO-2026-001279", { id: "o-9" }, { order_no: "SO-2026-001279" }, { id: "", order_no: "SO-2026-001279" }, { id: 9, order_no: "x" }]) {
    assert.deepEqual(parseProblem(409, { ...body, existing_order }), { code: "EXTERNAL_ORDER_NO_ALREADY_EXISTS", status: 409 }, JSON.stringify(existing_order));
  }
});

// 2.0 I-4: the 409 of a ship that asked for more than a line had left names the lines that went over and what each has left now.
test("a SHIP_QUANTITY_EXCEEDS_REMAINING problem carries the lines with their remaining, and a wrong shape drops them as a whole", () => {
  const body = { code: "SHIP_QUANTITY_EXCEEDS_REMAINING", lines: [{ line_id: "l-1", remaining: 160 }, { line_id: "l-2", remaining: 0 }] };
  assert.deepEqual(parseProblem(409, body), {
    code: "SHIP_QUANTITY_EXCEEDS_REMAINING", status: 409,
    shipRemaining: [{ lineId: "l-1", remaining: 160 }, { lineId: "l-2", remaining: 0 }],
  });
  for (const lines of [undefined, null, "l-1", [{ line_id: "l-1" }], [{ remaining: 3 }], [{ line_id: "", remaining: 3 }], [{ line_id: "l-1", remaining: -1 }], [{ line_id: "l-1", remaining: 1.5 }]]) {
    assert.deepEqual(parseProblem(409, { ...body, lines }), { code: "SHIP_QUANTITY_EXCEEDS_REMAINING", status: 409 }, JSON.stringify(lines));
  }
});

// 2.0 I-5: the 409 of a return that asked for more than a line could still give back names the lines that went over and what can still be returned.
test("a RETURN_EXCEEDS_RETURNABLE problem carries the lines with their returnable quantity, and a wrong shape drops them as a whole", () => {
  const body = { code: "RETURN_EXCEEDS_RETURNABLE", lines: [{ line_id: "l-1", returnable: 340 }, { line_id: "l-2", returnable: 0 }] };
  assert.deepEqual(parseProblem(409, body), {
    code: "RETURN_EXCEEDS_RETURNABLE", status: 409,
    returnReturnable: [{ lineId: "l-1", returnable: 340 }, { lineId: "l-2", returnable: 0 }],
  });
  for (const lines of [undefined, null, "l-1", [{ line_id: "l-1" }], [{ returnable: 3 }], [{ line_id: "", returnable: 3 }], [{ line_id: "l-1", returnable: -1 }], [{ line_id: "l-1", returnable: 1.5 }]]) {
    assert.deepEqual(parseProblem(409, { ...body, lines }), { code: "RETURN_EXCEEDS_RETURNABLE", status: 409 }, JSON.stringify(lines));
  }
});

// 2.0 I-7: the 409 of a receipt linked to a purchase order line that asked for more than the line had left carries the quantity it has left now.
test("a PO_RECEIPT_EXCEEDS_REMAINING problem carries the remaining quantity, and a wrong value drops it", () => {
  const body = { code: "PO_RECEIPT_EXCEEDS_REMAINING", remaining: 90 };
  assert.deepEqual(parseProblem(409, body), { code: "PO_RECEIPT_EXCEEDS_REMAINING", status: 409, remaining: 90 });
  assert.deepEqual(parseProblem(409, { ...body, remaining: 0 }), { code: "PO_RECEIPT_EXCEEDS_REMAINING", status: 409, remaining: 0 });
  for (const remaining of [undefined, null, "90", -1, 1.5]) {
    assert.deepEqual(parseProblem(409, { ...body, remaining }), { code: "PO_RECEIPT_EXCEEDS_REMAINING", status: 409 }, JSON.stringify(remaining));
  }
});

// 2.0 I-4 (E2-7): the ship's ORDER_STATE_CONFLICT lists every status it could have started from; the single-status conflicts do not carry the list.
test("an ORDER_STATE_CONFLICT carries expected_statuses only when the server sent them as a list of text", () => {
  const body = { code: "ORDER_STATE_CONFLICT", expected_status: "CONFIRMED", current_status: "CLOSED", provided_version: 3, current_version: 4 };
  assert.deepEqual(parseProblem(409, body).stateConflict, { expectedStatus: "CONFIRMED", currentStatus: "CLOSED", providedVersion: 3, currentVersion: 4 });
  assert.deepEqual(parseProblem(409, { ...body, expected_statuses: ["CONFIRMED", "PARTIALLY_SHIPPED"] }).stateConflict, {
    expectedStatus: "CONFIRMED", expectedStatuses: ["CONFIRMED", "PARTIALLY_SHIPPED"], currentStatus: "CLOSED", providedVersion: 3, currentVersion: 4,
  });
  for (const expected_statuses of ["CONFIRMED", [1], null]) {
    assert.deepEqual(parseProblem(409, { ...body, expected_statuses }).stateConflict, { expectedStatus: "CONFIRMED", currentStatus: "CLOSED", providedVersion: 3, currentVersion: 4 });
  }
});

// 1.0 기능 5: 어느 요청이든 403 PASSWORD_CHANGE_REQUIRED나 403 MEMBERSHIP_INACTIVE를 받으면 앱 셸이 등록한 처리기가 한 번 불린다.
test("the problem listener hears only 403 PASSWORD_CHANGE_REQUIRED and 403 MEMBERSHIP_INACTIVE, from reads and writes, and cannot break a request", async () => {
  const heard = [];
  setProblemListener((problem) => heard.push(`${problem.status} ${problem.code}`));
  try {
    const answer = (status, code) => (response) => response.writeHead(status).end(JSON.stringify({ code }));
    for (const [status, code] of [[403, "PASSWORD_CHANGE_REQUIRED"], [403, "MEMBERSHIP_INACTIVE"]]) {
      serve(answer(status, code));
      const read = await apiFetch("/api/v1/organizations/o/orders/", { origin: serverUrl });
      assert.equal(read.kind, "problem");
      assert.equal(read.problem.code, code);
      serve(answer(status, code));
      const write = await apiWrite("/api/v1/organizations/o/orders/", { origin: serverUrl, body: {}, idempotencyKey: "k" });
      assert.equal(write.kind, "problem");
    }
    assert.deepEqual(heard, ["403 PASSWORD_CHANGE_REQUIRED", "403 PASSWORD_CHANGE_REQUIRED", "403 MEMBERSHIP_INACTIVE", "403 MEMBERSHIP_INACTIVE"]);

    heard.length = 0;
    for (const [status, code] of [[403, "ROLE_REQUIRED"], [403, "AUTH_REQUIRED"], [404, "NOT_FOUND"], [400, "INVALID_CURRENT_PASSWORD"], [409, "USERNAME_ALREADY_EXISTS"]]) {
      serve(answer(status, code));
      await apiFetch("/api/v1/x/", { origin: serverUrl });
    }
    assert.deepEqual(heard, []);

    // A listener that throws does not change what the caller gets.
    setProblemListener(() => {
      throw new Error("boom");
    });
    serve(answer(403, "PASSWORD_CHANGE_REQUIRED"));
    const result = await apiFetch("/api/v1/x/", { origin: serverUrl });
    assert.equal(result.kind, "problem");
    assert.equal(result.problem.code, "PASSWORD_CHANGE_REQUIRED");
  } finally {
    setProblemListener(null);
  }
  // Without a listener (the server side, node) nothing happens.
  serve((response) => response.writeHead(403).end(JSON.stringify({ code: "PASSWORD_CHANGE_REQUIRED" })));
  assert.equal((await apiFetch("/api/v1/x/", { origin: serverUrl })).kind, "problem");
});

test("a 409 UNIT_PRICE_REQUIRED carries the lines without a price; a malformed list is dropped and the problem kept", () => {
  const missing = [
    { line_id: "66666666-6666-4666-8666-666666666666", sku: "MUG-350-CR", position: 2 },
    { line_id: "77777777-7777-4777-8777-777777777777", sku: "PLW-5070-BG", position: 3 },
  ];
  assert.deepEqual(parseProblem(409, { code: "UNIT_PRICE_REQUIRED", request_id: "req-1", missing_prices: missing }), {
    code: "UNIT_PRICE_REQUIRED",
    status: 409,
    requestId: "req-1",
    missingPrices: [
      { lineId: "66666666-6666-4666-8666-666666666666", sku: "MUG-350-CR", position: 2 },
      { lineId: "77777777-7777-4777-8777-777777777777", sku: "PLW-5070-BG", position: 3 },
    ],
  });
  assert.deepEqual(parseProblem(409, { code: "UNIT_PRICE_REQUIRED", missing_prices: [{ line_id: 5 }] }), { code: "UNIT_PRICE_REQUIRED", status: 409 });
  assert.deepEqual(parseProblem(409, { code: "UNIT_PRICE_REQUIRED" }), { code: "UNIT_PRICE_REQUIRED", status: 409 });
});

// Value: protects=an excel upload goes out as multipart with the browser's own boundary, a fresh CSRF token and the idempotency key, and the check
// (no key) sends none; fails_when=a JSON Content-Type is forced on the form, the key is dropped, or the file field is renamed.
test("apiUpload posts the file as multipart with the CSRF token and the key when one is given", async () => {
  serve(json(201, { kind: "products", created_count: 1 }));
  const file = new File(["SKU,상품명\r\nA-1,가상"], "상품.csv", { type: "text/csv" });
  assert.deepEqual(await apiUpload("/api/v1/organizations/o/products/import/", { origin: serverUrl, file, idempotencyKey: "virtual-key-9" }), {
    kind: "success", status: 201, data: { kind: "products", created_count: 1 },
  });
  assert.deepEqual(received.map(({ method, url }) => [method, url]), [
    ["GET", "/api/v1/auth/csrf/"],
    ["POST", "/api/v1/organizations/o/products/import/"],
  ]);
  const post = received[1];
  assert.equal(post.headers["x-csrftoken"], "virtual-token");
  assert.equal(post.headers["idempotency-key"], "virtual-key-9");
  assert.match(post.headers["content-type"], /^multipart\/form-data; boundary=/);
  assert.match(post.body, /name="file"; filename="[^"]*"/);
  assert.ok(post.body.includes("A-1,가상"));

  serve(json(200, { kind: "products", dry_run: true }));
  await apiUpload("/api/v1/organizations/o/products/import/?dry_run=1", { origin: serverUrl, file, fileName: "다른 이름.csv" });
  assert.equal(received[1].headers["idempotency-key"], undefined);
  assert.equal(received[1].url, "/api/v1/organizations/o/products/import/?dry_run=1");
});

test("apiUpload never posts when the CSRF token cannot be obtained and reads a problem body", async () => {
  const file = new File(["x"], "a.csv");
  serve(json(200, {}), json(500, { detail: "down" }));
  assert.deepEqual(await apiUpload("/api/v1/x/import/", { origin: serverUrl, file }), { kind: "not-sent" });
  assert.equal(received.length, 1);

  serve(json(400, { code: "INVALID_INPUT", errors: [{ field: "/file", message: "머리글이 양식과 다릅니다.", code: "FILE_HEADER" }], error_count: 3, row_count: 9 }));
  const result = await apiUpload("/api/v1/x/import/", { origin: serverUrl, file, idempotencyKey: "virtual-key-10" });
  assert.equal(result.kind, "problem");
  assert.deepEqual(result.problem, {
    code: "INVALID_INPUT", status: 400, errors: [{ field: "/file", message: "머리글이 양식과 다릅니다.", code: "FILE_HEADER" }], errorCount: 3, rowCount: 9,
  });
});
