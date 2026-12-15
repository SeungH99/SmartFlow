import { expect, test } from "./fixtures";
import { orgBase } from "./helpers/ui";

// 이슈 #122: 화면 응답의 CSP는 Next.js의 proxy.ts가 요청마다 만든 nonce와 함께 붙인다. 정적 파일의 캐시 헤더는 Next가 붙인다(nginx에 따로 두지 않는다).
// 이 파일의 두 번째 테스트는 로그인 화면부터 업무 화면을 돌아다닌다. CSP 위반이 하나라도 있으면 fixtures.ts의 cspGuard가 실패시킨다.
// 이 스택은 개발용 게이트웨이(http)를 거치므로 nginx가 붙이는 고정 보안 헤더(X-Content-Type-Options 등)는 여기서 보지 않는다. deploy/tests/test_gateway.sh가 본다.

const scriptTag = /<script\b[^>]*>/g;

test("화면 응답의 CSP는 요청마다 다른 nonce를 갖고 모든 스크립트 태그가 그 nonce를 달고 있다", async ({ request }) => {
  const first = await request.get("/login");
  const second = await request.get("/login");
  expect(first.status()).toBe(200);

  const csp = first.headers()["content-security-policy"];
  expect(csp).toBeTruthy();
  const nonce = /'nonce-([^']+)'/.exec(csp)?.[1];
  expect(nonce).toBeTruthy();
  expect(csp).toContain(`script-src 'self' 'nonce-${nonce}' 'strict-dynamic'`);
  expect(csp).toContain("style-src 'self' 'unsafe-inline'");
  expect(csp).toContain("frame-ancestors 'none'");
  // 로컬 스택은 평문 http이므로 https로 올리는 지시문을 두지 않는다.
  expect(csp).not.toContain("upgrade-insecure-requests");
  expect(second.headers()["content-security-policy"]).not.toBe(csp);

  const tags = (await first.text()).match(scriptTag) ?? [];
  expect(tags.length).toBeGreaterThan(0);
  expect(tags.filter((tag) => !tag.includes(`nonce="${nonce}"`))).toEqual([]);

  // 없는 주소의 404 화면도 같은 방식으로 그려진다(정적으로 미리 그려진 화면이 없다).
  const missing = await request.get("/no-such-screen");
  expect(missing.status()).toBe(404);
  const missingNonce = /'nonce-([^']+)'/.exec(missing.headers()["content-security-policy"] ?? "")?.[1];
  expect(missingNonce).toBeTruthy();
  const missingTags = (await missing.text()).match(scriptTag) ?? [];
  expect(missingTags.filter((tag) => !tag.includes(`nonce="${missingNonce}"`))).toEqual([]);

  // API와 상태 검사는 화면이 아니라 CSP를 붙이지 않는다.
  expect((await request.get("/healthz")).headers()["content-security-policy"]).toBeUndefined();
  expect((await request.get("/api/v1/health/ready/")).headers()["content-security-policy"]).toBeUndefined();
});

test("정적 파일은 Next가 1년 immutable 캐시 헤더로 내보낸다", async ({ request }) => {
  const html = await (await request.get("/login")).text();
  const assets = [...new Set(html.match(/\/_next\/static\/[^"')\s]+/g) ?? [])];
  const css = assets.find((path) => path.endsWith(".css"));
  const js = assets.find((path) => path.endsWith(".js"));
  expect(css).toBeTruthy();
  expect(js).toBeTruthy();
  for (const path of [css!, js!]) {
    const response = await request.get(path);
    expect(response.status(), path).toBe(200);
    expect(response.headers()["cache-control"], path).toBe("public, max-age=31536000, immutable");
  }
});

test("로그인 화면에서 들어가 업무 화면을 돌아다녀도 CSP 위반이 없다(위반은 cspGuard가 잡는다)", async ({ pageAs }) => {
  const page = await pageAs("admin", { via: "ui" });

  await page.goto(`${orgBase}/dashboard`);
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();

  // 상품 목록과 대화상자(Radix가 스타일을 넣는다).
  await page.goto(`${orgBase}/products`);
  await page.getByRole("button", { name: "상품 등록" }).click();
  await expect(page.getByRole("dialog", { name: "상품 등록" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog", { name: "상품 등록" })).toBeHidden();

  await page.goto(`${orgBase}/inventory`);
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();

  await page.goto(`${orgBase}/orders`);
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  const detail = page.locator(`a[href^="${orgBase}/orders/"]:not([href$="/new"])`).first();
  if (await detail.count()) {
    await detail.click();
    await page.waitForURL(/\/orders\/[0-9a-f-]{36}$/);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  }

  await page.goto(`${orgBase}/purchase-orders`);
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();

  // 사용자 메뉴(Radix 메뉴)를 열어 본다. 테마를 바꾸는 서버 액션은 a17-theme이 같은 감시 아래에서 실행한다.
  const userMenu = page.locator("[data-slot='side-nav']").getByRole("button", { name: /^사용자 메뉴, / });
  await userMenu.click();
  await expect(page.getByRole("menuitemradio", { name: "시스템" })).toBeVisible();
  await page.keyboard.press("Escape");

  await page.waitForLoadState("networkidle");
});
