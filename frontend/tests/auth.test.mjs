import assert from "node:assert/strict";
import { createServer } from "node:http";
import { after, before, test } from "node:test";
import { entryPath, login, logout, readSession } from "../lib/auth.ts";

const oneOrganization = [{ id: "acme", name: "가상 조직", role: "WAREHOUSE" }];
let backend;
let backendUrl;

before(async () => {
  let tokenNumber = 0;
  let freshToken;
  backend = createServer(async (request, response) => {
    if (request.url === "/api/v1/auth/session/") {
      if (request.headers.cookie === "sessionid=existing") {
        return response.writeHead(200).end(JSON.stringify({ organizations: oneOrganization }));
      }
      if (request.headers.cookie === "sessionid=malformed") {
        return response.writeHead(200).end(JSON.stringify({ organizations: [{ ...oneOrganization[0], role: "unknown" }] }));
      }
      if (request.headers.cookie === "sessionid=unavailable") {
        return response.writeHead(503).end();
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
          return response.writeHead(200).end(JSON.stringify({ organizations: oneOrganization }));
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

test("a single membership opens the role's order route, while zero or many go to organization selection", () => {
  assert.equal(entryPath(oneOrganization), "/o/acme/orders?status=CONFIRMED");
  assert.equal(entryPath([{ ...oneOrganization[0], role: "ADMIN" }]), "/o/acme/orders");
  assert.equal(entryPath([{ ...oneOrganization[0], role: "SALES" }]), "/o/acme/orders");
  assert.equal(entryPath([]), "/organizations");
  assert.equal(entryPath([...oneOrganization, { id: "other", name: "다른 조직", role: "SALES" }]), "/organizations");
});

test("server-side session lookup derives membership from the supplied session cookie", async () => {
  assert.deepEqual(await readSession({ origin: backendUrl, cookie: "sessionid=existing" }), {
    status: "active", organizations: oneOrganization,
  });
  assert.deepEqual(await readSession({ origin: backendUrl, cookie: "sessionid=expired" }), { status: "signed-out" });
  assert.deepEqual(await readSession({ origin: backendUrl, cookie: "sessionid=malformed" }), { status: "unavailable" });
  assert.deepEqual(await readSession({ origin: backendUrl, cookie: "sessionid=unavailable" }), { status: "unavailable" });
});

test("login and logout each retrieve a fresh CSRF token before posting", async () => {
  assert.equal(await login("operator", "test password", backendUrl), "ok");
  assert.equal(await login("operator", "bad password", backendUrl), "signed-out");
  assert.equal(await logout(backendUrl), "ok");
});
