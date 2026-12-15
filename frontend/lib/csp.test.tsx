import { describe, expect, test } from "vitest";
import { buildCsp, createNonce } from "./csp";

const directive = (csp: string, name: string) =>
  csp.split("; ").find((part) => part === name || part.startsWith(`${name} `)) ?? "";

describe("buildCsp", () => {
  const nonce = "abc123+/=";

  test("nonce는 script-src에 한 번만 있고 style-src와 다른 곳에는 없다", () => {
    const csp = buildCsp(nonce);
    expect(csp.split(`'nonce-${nonce}'`)).toHaveLength(2);
    expect(directive(csp, "script-src")).toContain(`'nonce-${nonce}'`);
    expect(directive(csp, "style-src")).not.toContain("nonce");
  });

  test("script-src는 'self'와 strict-dynamic을 두고 unsafe-inline은 두지 않는다", () => {
    const script = directive(buildCsp(nonce), "script-src");
    expect(script).toBe(`script-src 'self' 'nonce-${nonce}' 'strict-dynamic'`);
    expect(script).not.toContain("unsafe-inline");
  });

  test("style-src는 unsafe-inline을 허용한다(React의 style 속성과 Radix가 넣는 스타일)", () => {
    expect(directive(buildCsp(nonce), "style-src")).toBe("style-src 'self' 'unsafe-inline'");
  });

  test("unsafe-eval은 개발에서만 script-src에 있다", () => {
    expect(buildCsp(nonce)).not.toContain("unsafe-eval");
    expect(buildCsp(nonce, { development: false })).not.toContain("unsafe-eval");
    expect(directive(buildCsp(nonce, { development: true }), "script-src")).toContain("'unsafe-eval'");
    expect(buildCsp(nonce, { development: true }).split("unsafe-eval")).toHaveLength(2);
  });

  test("upgrade-insecure-requests는 두지 않는다(로컬 스택과 E2E는 평문 http다)", () => {
    expect(buildCsp(nonce)).not.toContain("upgrade-insecure-requests");
    expect(buildCsp(nonce, { development: true })).not.toContain("upgrade-insecure-requests");
  });

  test("나머지 지시문은 고정이다", () => {
    expect(buildCsp(nonce).split("; ")).toEqual([
      "default-src 'self'",
      `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'`,
      "style-src 'self' 'unsafe-inline'",
      "img-src 'self' blob: data:",
      "font-src 'self'",
      "connect-src 'self'",
      "object-src 'none'",
      "base-uri 'self'",
      "form-action 'self'",
      "frame-ancestors 'none'",
    ]);
  });
});

describe("createNonce", () => {
  test("호출마다 다르고 CSP 값에 쓸 수 있는 base64다", () => {
    const nonces = new Set(Array.from({ length: 50 }, createNonce));
    expect(nonces.size).toBe(50);
    for (const nonce of nonces) expect(nonce).toMatch(/^[A-Za-z0-9+/]{22}==$/);
  });
});
