import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { after, before, test } from "node:test";
import { apiFetch, apiWrite, parseProblem, problemCodes } from "../lib/api.ts";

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

test("apiWrite never posts when the CSRF token cannot be obtained", async () => {
  for (const csrf of [
    (response) => response.writeHead(503).end(),
    json(403, { code: "AUTH_REQUIRED" }),
    json(200, { csrf_token: "" }),
    json(200, { csrf_token: 7 }),
    (response) => response.writeHead(200).end("<html>not json</html>"),
  ]) {
    serve(json(201, {}), csrf);
    assert.deepEqual(await apiWrite("/api/v1/orders/", { origin: serverUrl, body: {} }), { kind: "unavailable" });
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

test("apiWrite resolves to unavailable instead of throwing when the request cannot be built", async () => {
  serve(json(201, {}));
  assert.deepEqual(await apiWrite("/api/v1/orders/", { origin: serverUrl, body: { quantity: 10n } }), { kind: "unavailable" });
  assert.deepEqual(await apiWrite("/api/v1/orders/", { origin: serverUrl, headers: { "Bad Header": "x" } }), { kind: "unavailable" });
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
