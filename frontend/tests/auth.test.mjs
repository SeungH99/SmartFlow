import assert from "node:assert/strict";
import { createServer } from "node:http";
import { after, before, test } from "node:test";
import { canManageMembers, changePassword, entryPath, login, logout, membersPath, passwordPath, readSession } from "../lib/auth.ts";

const oneOrganization = [{ id: "acme", name: "가상 조직", role: "WAREHOUSE" }];
const userId = "5f0c1e0a-7b1c-4a53-9d0e-2b6f3f0d9a11";
const user = { display_name: "박도윤" };
let backend;
let backendUrl;

before(async () => {
  let tokenNumber = 0;
  let freshToken;
  backend = createServer(async (request, response) => {
    if (request.url === "/api/v1/auth/session/") {
      if (request.headers.cookie === "sessionid=existing") {
        return response.writeHead(200).end(JSON.stringify({ user_id: userId, user, organizations: oneOrganization }));
      }
      if (request.headers.cookie === "sessionid=malformed") {
        return response.writeHead(200).end(JSON.stringify({ user_id: userId, user, organizations: [{ ...oneOrganization[0], role: "unknown" }] }));
      }
      // Memberships alone are not enough: a session answer without a usable user_id is unavailable.
      if (request.headers.cookie === "sessionid=no-user-id") {
        return response.writeHead(200).end(JSON.stringify({ user, organizations: oneOrganization }));
      }
      if (request.headers.cookie === "sessionid=numeric-user-id") {
        return response.writeHead(200).end(JSON.stringify({ user_id: 7, user, organizations: oneOrganization }));
      }
      if (request.headers.cookie === "sessionid=empty-user-id") {
        return response.writeHead(200).end(JSON.stringify({ user_id: "", user, organizations: oneOrganization }));
      }
      // The user menu needs a name, so a session without user.display_name is unavailable as well.
      for (const [cookie, body] of [
        ["no-display-name", { user_id: userId, organizations: oneOrganization }],
        ["no-user", { user_id: userId, user: {}, organizations: oneOrganization }],
        ["empty-display-name", { user_id: userId, user: { display_name: "" }, organizations: oneOrganization }],
        ["numeric-display-name", { user_id: userId, user: { display_name: 7 }, organizations: oneOrganization }],
      ]) {
        if (request.headers.cookie === `sessionid=${cookie}`) return response.writeHead(200).end(JSON.stringify(body));
      }
      if (request.headers.cookie === "sessionid=unavailable") {
        return response.writeHead(503).end();
      }
      if (request.headers.cookie === "sessionid=failing") {
        return response.writeHead(500).end(JSON.stringify({ code: "INTERNAL_ERROR", request_id: "req_2b71c0e4" }));
      }
      return response.writeHead(403).end(JSON.stringify({ code: "AUTH_REQUIRED" }));
    }
    if (request.url === "/api/v1/auth/csrf/") {
      freshToken = `one-use-token-${++tokenNumber}`;
      return response.writeHead(200).end(JSON.stringify({ csrf_token: freshToken }));
    }
    if (request.method === "POST" && freshToken && request.headers["x-csrftoken"] === freshToken) {
      freshToken = undefined;
      if (request.url === "/api/v1/auth/login/") {
        const chunks = [];
        for await (const chunk of request) chunks.push(chunk);
        const login = JSON.parse(Buffer.concat(chunks).toString());
        if (login.username === "operator" && login.password === "test password") {
          return response.writeHead(200).end(JSON.stringify({ user_id: userId, user, organizations: oneOrganization }));
        }
        return response.writeHead(403).end(JSON.stringify({ code: "AUTH_REQUIRED" }));
      }
      if (request.url === "/api/v1/auth/logout/") return response.writeHead(204).end();
    }
    response.writeHead(403).end(JSON.stringify({ code: "CSRF_FAILED" }));
  });
  await new Promise((resolve) => backend.listen(0, "127.0.0.1", resolve));
  backendUrl = `http://127.0.0.1:${backend.address().port}`;
});

after(async () => {
  if (backend) await new Promise((resolve) => backend.close(resolve));
});

test("a single membership opens the dashboard (the first screen of every role), while zero or many go to organization selection", () => {
  assert.equal(entryPath(oneOrganization), "/o/acme/dashboard");
  assert.equal(entryPath([{ ...oneOrganization[0], role: "ADMIN" }]), "/o/acme/dashboard");
  assert.equal(entryPath([{ ...oneOrganization[0], role: "SALES" }]), "/o/acme/dashboard");
  assert.equal(entryPath([]), "/organizations");
  assert.equal(entryPath([...oneOrganization, { id: "other", name: "다른 조직", role: "SALES" }]), "/organizations");
});

test("server-side session lookup derives membership from the supplied session cookie", async () => {
  assert.deepEqual(await readSession({ origin: backendUrl, cookie: "sessionid=existing" }), {
    status: "active", userId, displayName: "박도윤", mustChangePassword: false, organizations: oneOrganization, inactiveOrganizationIds: [],
  });
  assert.deepEqual(await readSession({ origin: backendUrl, cookie: "sessionid=expired" }), { status: "signed-out" });
  for (const cookie of ["no-user-id", "numeric-user-id", "empty-user-id", "no-display-name", "no-user", "empty-display-name", "numeric-display-name"]) {
    assert.deepEqual(await readSession({ origin: backendUrl, cookie: `sessionid=${cookie}` }), { status: "unavailable" }, cookie);
  }
  assert.deepEqual(await readSession({ origin: backendUrl, cookie: "sessionid=malformed" }), { status: "unavailable" });
  assert.deepEqual(await readSession({ origin: backendUrl, cookie: "sessionid=unavailable" }), { status: "unavailable" });
  // 서버가 요청 ID를 준 실패에는 화면(ERP-S02 조회 실패)이 보여 줄 수 있도록 실어 보낸다.
  assert.deepEqual(await readSession({ origin: backendUrl, cookie: "sessionid=failing" }), {
    status: "unavailable", requestId: "req_2b71c0e4",
  });
});

test("login and logout each retrieve a fresh CSRF token before posting", async () => {
  assert.equal(await login("operator", "test password", backendUrl), "ok");
  assert.equal(await login("operator", "bad password", backendUrl), "signed-out");
  assert.equal(await logout(backendUrl), "ok");
});

// Generated by /gstack-ship test coverage audit (extension of this file).
// Value: protects=login, logout and readSession report CSRF rejection, invalid input and
//   an unusable backend as distinct results, and never post without a CSRF token;
//   fails_when=the problem-code mapping changes or a failed CSRF bootstrap, non-JSON
//   error or dropped connection is reported as ok or signed-out;
//   why_new=existing tests cover only ok and AUTH_REQUIRED for login and logout;
//   seam=none;
//   no_claim=the messages the login form and logout button show for each result, and the
//   real Django responses (local stub server stands in for the backend).
test("login and logout report CSRF rejection, invalid input and an unusable backend as distinct results", async () => {
  let mode;
  let posts = 0;
  const failing = createServer((request, response) => {
    request.resume();
    if (request.url === "/api/v1/auth/csrf/") {
      if (mode === "csrf-down") return response.writeHead(503).end();
      if (mode === "csrf-empty") return response.writeHead(200).end(JSON.stringify({ csrf_token: "" }));
      return response.writeHead(200).end(JSON.stringify({ csrf_token: "virtual-token" }));
    }
    posts += 1;
    if (mode === "csrf-rejected") return response.writeHead(403).end(JSON.stringify({ code: "CSRF_FAILED" }));
    if (mode === "invalid") return response.writeHead(400).end(JSON.stringify({ code: "INVALID_INPUT" }));
    if (mode === "other-problem") return response.writeHead(403).end(JSON.stringify({ code: "ROLE_REQUIRED" }));
    return response.writeHead(500).end("<html>not a problem document</html>");
  });
  await new Promise((resolve) => failing.listen(0, "127.0.0.1", resolve));
  const failingUrl = `http://127.0.0.1:${failing.address().port}`;

  try {
    mode = "csrf-rejected";
    assert.equal(await login("operator", "test password", failingUrl), "csrf");
    assert.equal(await logout(failingUrl), "csrf");
    mode = "invalid";
    assert.equal(await login("operator", "test password", failingUrl), "invalid");
    mode = "other-problem";
    assert.equal(await login("operator", "test password", failingUrl), "unavailable");
    mode = "not-json";
    assert.equal(await login("operator", "test password", failingUrl), "unavailable");
    assert.equal(await logout(failingUrl), "unavailable");

    posts = 0;
    mode = "csrf-down";
    assert.equal(await login("operator", "test password", failingUrl), "unavailable");
    mode = "csrf-empty";
    assert.equal(await logout(failingUrl), "unavailable");
    assert.equal(posts, 0);
  } finally {
    await new Promise((resolve) => failing.close(resolve));
  }

  assert.equal(await login("operator", "test password", failingUrl), "unavailable");
  assert.equal(await logout(failingUrl), "unavailable");
  assert.deepEqual(await readSession({ origin: failingUrl }), { status: "unavailable" });
});

test("the session carries the temporary-password flag and the organizations the user was switched off in (1.0 기능 5)", async () => {
  const stub = createServer((request, response) => {
    request.resume();
    const base = { user_id: userId, user, organizations: oneOrganization };
    const bodies = {
      flagged: { ...base, must_change_password: true, inactive_organization_ids: ["gone"] },
      "bad-flag": { ...base, must_change_password: "yes" },
      "bad-ids": { ...base, inactive_organization_ids: [7] },
    };
    response.writeHead(200).end(JSON.stringify(bodies[request.headers.cookie?.replace("sessionid=", "")] ?? base));
  });
  await new Promise((resolve) => stub.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${stub.address().port}`;
  try {
    const session = await readSession({ origin, cookie: "sessionid=flagged" });
    assert.equal(session.status, "active");
    assert.equal(session.mustChangePassword, true);
    assert.deepEqual(session.inactiveOrganizationIds, ["gone"]);
    // A body from before the two fields existed is an ordinary user. A field of the wrong shape makes the session unavailable.
    const plain = await readSession({ origin, cookie: "sessionid=plain" });
    assert.deepEqual([plain.mustChangePassword, plain.inactiveOrganizationIds], [false, []]);
    assert.deepEqual(await readSession({ origin, cookie: "sessionid=bad-flag" }), { status: "unavailable" });
    assert.deepEqual(await readSession({ origin, cookie: "sessionid=bad-ids" }), { status: "unavailable" });
  } finally {
    await new Promise((resolve) => stub.close(resolve));
  }
});

test("only ADMIN manages members; the page is the organization's members page and the password page has no organization", () => {
  assert.equal(canManageMembers("ADMIN"), true);
  assert.equal(canManageMembers("SALES"), false);
  assert.equal(canManageMembers("WAREHOUSE"), false);
  assert.equal(membersPath({ id: "acme" }), "/o/acme/members");
  assert.equal(passwordPath, "/password");
});

test("changePassword sends both passwords once, and maps each answer to a fixed result", async () => {
  const seen = [];
  let answer;
  const stub = createServer(async (request, response) => {
    if (request.url === "/api/v1/auth/csrf/") return response.writeHead(200).end(JSON.stringify({ csrf_token: "t" }));
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    seen.push({ url: request.url, method: request.method, body: JSON.parse(Buffer.concat(chunks).toString()) });
    answer(response);
  });
  await new Promise((resolve) => stub.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${stub.address().port}`;
  const send = async (respond) => {
    answer = respond;
    // changePassword has no origin option (browser only), so point the shared request code at the stub with a global base.
    const original = globalThis.fetch;
    globalThis.fetch = (input, init) => original(new URL(String(input), origin), init);
    try {
      return await changePassword("temp-pass", "brand-new-pass");
    } finally {
      globalThis.fetch = original;
    }
  };
  const reply = (status, body) => (response) => response.writeHead(status).end(body === undefined ? undefined : JSON.stringify(body));
  try {
    assert.deepEqual(await send(reply(204)), { kind: "ok" });
    assert.deepEqual(seen.at(-1), { url: "/api/v1/auth/password/", method: "POST", body: { current_password: "temp-pass", new_password: "brand-new-pass" } });
    assert.deepEqual(await send(reply(400, { code: "INVALID_CURRENT_PASSWORD", request_id: "req_1" })), { kind: "wrong-current", requestId: "req_1" });
    assert.deepEqual(
      await send(reply(400, { code: "INVALID_INPUT", errors: [{ field: "/new_password", message: "비밀번호는 10자 이상이어야 합니다." }] })),
      { kind: "invalid", message: "비밀번호는 10자 이상이어야 합니다." },
    );
    assert.deepEqual(await send(reply(400, { code: "INVALID_INPUT", errors: [] })), { kind: "unavailable" });
    assert.deepEqual(await send(reply(403, { code: "AUTH_REQUIRED" })), { kind: "signed-out" });
    assert.deepEqual(await send(reply(403, { code: "CSRF_FAILED" })), { kind: "csrf" });
    assert.deepEqual(await send(reply(403, { code: "DEMO_ACCOUNT_PROTECTED", detail: "공개 데모 계정은 바꿀 수 없습니다." })), {
      kind: "protected", message: "공개 데모 계정은 바꿀 수 없습니다.",
    });
    assert.deepEqual(await send(reply(500, { code: "INTERNAL_ERROR" })), { kind: "unavailable" });
    assert.deepEqual(await send((response) => response.destroy()), { kind: "unavailable" });
  } finally {
    await new Promise((resolve) => stub.close(resolve));
  }
});

// The gateway answers a login over its limit with 429 RATE_LIMITED (deploy/nginx/prod.conf.template). That is not a wrong
// password, so login reports it as its own result and carries the server's wording. A 429 on logout stays "unavailable".
test("login reports a 429 RATE_LIMITED with the server's wording, and a body without wording or any other 429 does not", async () => {
  let body;
  const limited = createServer((request, response) => {
    request.resume();
    if (request.url === "/api/v1/auth/csrf/") {
      return response.writeHead(200).end(JSON.stringify({ csrf_token: "virtual-token" }));
    }
    response.writeHead(429, { "Content-Type": "application/problem+json" }).end(JSON.stringify(body));
  });
  await new Promise((resolve) => limited.listen(0, "127.0.0.1", resolve));
  const limitedUrl = `http://127.0.0.1:${limited.address().port}`;

  try {
    body = {
      type: "urn:smartflow:problem:rate-limited", title: "요청이 너무 많습니다", status: 429,
      detail: "짧은 시간에 요청이 너무 많아 잠시 제한했습니다.", code: "RATE_LIMITED", request_id: "abc", recovery: "잠시 뒤 다시 시도하세요.",
    };
    assert.deepEqual(await login("operator", "test password", limitedUrl), {
      kind: "rate-limited", title: "요청이 너무 많습니다", detail: "짧은 시간에 요청이 너무 많아 잠시 제한했습니다.", recovery: "잠시 뒤 다시 시도하세요.",
    });
    assert.equal(await logout(limitedUrl), "unavailable");

    body = { code: "RATE_LIMITED" };
    assert.deepEqual(await login("operator", "test password", limitedUrl), { kind: "rate-limited" });

    // Another code on a 429, or a 429 that is not a problem document, is not a rate limit the screen can word.
    body = { code: "INTERNAL_ERROR" };
    assert.equal(await login("operator", "test password", limitedUrl), "unavailable");
  } finally {
    await new Promise((resolve) => limited.close(resolve));
  }
});

// D17 regression contract, committed before lib/auth.ts is rebuilt on lib/api.ts.
// Each row is the response to the final request: the POST for login and logout, the GET for
// readSession. The CSRF request always succeeds. A rewrite must keep every cell.
const active = {
  status: "active", userId, displayName: "박도윤", mustChangePassword: false, organizations: oneOrganization, inactiveOrganizationIds: [],
};
const signedOut = { status: "signed-out" };
const unavailable = { status: "unavailable" };
const organizationsBody = JSON.stringify({ user_id: userId, user, organizations: oneOrganization });
const problem = (status, code) => (response) => response.writeHead(status).end(JSON.stringify({ code }));
// Marks the row where the final request is still in flight when its time limit expires.
const timesOut = () => {};
const resultTable = [
  // response name, response, login, logout, readSession
  ["200", (response) => response.writeHead(200).end(organizationsBody), "ok", "unavailable", active],
  ["204", (response) => response.writeHead(204).end(), "unavailable", "ok", unavailable],
  ["403 AUTH_REQUIRED", problem(403, "AUTH_REQUIRED"), "signed-out", "signed-out", signedOut],
  ["403 CSRF_FAILED", problem(403, "CSRF_FAILED"), "csrf", "csrf", unavailable],
  ["400 INVALID_INPUT", problem(400, "INVALID_INPUT"), "invalid", "invalid", unavailable],
  ["500", problem(500, "INTERNAL_ERROR"), "unavailable", "unavailable", unavailable],
  ["non-JSON error body", (response) => response.writeHead(502).end("<html>Bad Gateway</html>"), "unavailable", "unavailable", unavailable],
  ["302 redirect", (response) => response.writeHead(302, { Location: "/followed" }).end(), "unavailable", "unavailable", unavailable],
  ["timeout", timesOut, "unavailable", "unavailable", unavailable],
];

test("login, logout and readSession map each backend response to a fixed result", async (t) => {
  let respond;
  let followed = 0;
  const stub = createServer((request, response) => {
    request.resume();
    if (request.url === "/api/v1/auth/csrf/") {
      return response.writeHead(200).end(JSON.stringify({ csrf_token: "virtual-token" }));
    }
    if (request.url === "/followed") {
      followed += 1;
      return response.writeHead(200).end(organizationsBody);
    }
    respond(response);
  });
  await new Promise((resolve) => stub.listen(0, "127.0.0.1", resolve));
  const stubUrl = `http://127.0.0.1:${stub.address().port}`;
  const realTimeout = AbortSignal.timeout.bind(AbortSignal);

  try {
    for (const [name, response, loginResult, logoutResult, sessionResult] of resultTable) {
      // A limit that is requested but never attached to the request leaves the timeout row
      // pending. The row then fails after five seconds. Keep that row last: its body is not
      // cancelled and would run into the rows after it.
      await t.test(name, { timeout: 5000 }, async (t) => {
        // Seam: every request asks for its time limit through AbortSignal.timeout. On the
        // timeout row the test hands out signals it controls and expires them when the final
        // request reaches the stub, so the run does not wait eight seconds. A request that
        // asked for no limit gets a success response instead, which fails the row at once.
        // A rewrite that limits time another way must move this seam, not drop the row.
        const limits = [];
        const timeouts = t.mock.method(AbortSignal, "timeout", (ms) => {
          if (response !== timesOut) return realTimeout(ms);
          limits.push(new AbortController());
          return limits.at(-1).signal;
        });
        followed = 0;
        respond = response !== timesOut ? response : (unlimited) => {
          if (limits.length === 0) return unlimited.writeHead(200).end(organizationsBody);
          for (const limit of limits.splice(0)) limit.abort(new DOMException("time limit expired", "TimeoutError"));
        };

        assert.equal(await login("operator", "test password", stubUrl), loginResult);
        assert.equal(await logout(stubUrl), logoutResult);
        assert.deepEqual(await readSession({ origin: stubUrl }), sessionResult);

        // Five requests per row (CSRF and POST for each write, one session GET), each with its own limit.
        assert.deepEqual(timeouts.mock.calls.map((call) => call.arguments[0]), [8000, 8000, 8000, 8000, 8000]);
        assert.equal(followed, 0);
      });
    }
  } finally {
    stub.closeAllConnections();
    await new Promise((resolve) => stub.close(resolve));
  }
});

test("auth requests follow a fixed sequence, uncached, with credentials kept on the same origin", async (t) => {
  const fetched = t.mock.method(globalThis, "fetch");

  await login("operator", "test password", backendUrl);
  await logout(backendUrl);
  await readSession({ origin: backendUrl, cookie: "sessionid=existing" });

  const sent = fetched.mock.calls.map(({ arguments: [input, init] }) => {
    const request = new Request(input, init);
    return [request.method, new URL(request.url).pathname, request.cache, request.credentials];
  });
  assert.deepEqual(sent, [
    ["GET", "/api/v1/auth/csrf/", "no-store", "same-origin"],
    ["POST", "/api/v1/auth/login/", "no-store", "same-origin"],
    ["GET", "/api/v1/auth/csrf/", "no-store", "same-origin"],
    ["POST", "/api/v1/auth/logout/", "no-store", "same-origin"],
    ["GET", "/api/v1/auth/session/", "no-store", "same-origin"],
  ]);
});
