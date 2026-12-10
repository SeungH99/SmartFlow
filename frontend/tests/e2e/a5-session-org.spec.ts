import { request, type Page, type Route } from "@playwright/test";
import { expect, test } from "./fixtures";
import { stockUp } from "./helpers/data";
import { baseURL, orgAId, orgBId } from "./helpers/env";
import { desktopViewport, loginViaUi, mobileViewport, orgBase } from "./helpers/ui";

// A5 브라우저 부분(MVP Test Plan): 세션·CSRF 실패 구분, 로그아웃, 조직 전환 전 요청의 늦은 응답 미표시.
// 판매 계정 출고 403, 다른 조직 읽기/쓰기 404, 목록 누출 없음, 토큰 회전은 백엔드(API) 테스트가 맡는다.
// 세션 만료는 서버에서 세션을 끊어 만들고(쿠키만 지우지 않는다), 늦은 응답은 page.route로 붙잡아 두었다가 놓는다.

const ordersApi = (orgId: string) => `/api/v1/organizations/${orgId}/orders/`;

// 요청 하나를 붙잡아 두었다가 gate()로 놓는 라우트. entered는 요청이 붙잡힌 순간 풀린다.
async function holdRequest(page: Page, match: (url: URL) => boolean) {
  let open: () => void = () => undefined;
  let notify: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => (open = resolve));
  const entered = new Promise<void>((resolve) => (notify = resolve));
  const finished: Promise<void>[] = [];
  const handler = (route: Route) => {
    notify();
    finished.push(
      (async () => {
        await gate;
        try {
          // 서버의 진짜 응답을 늦게 돌려준다. 화면이 이미 다른 조직에 있으면 요청은 취소돼 있을 수 있다.
          await route.fulfill({ response: await route.fetch() });
        } catch {
          // 페이지가 이미 이동했거나 요청이 취소됐다: 응답이 화면에 닿지 않았다는 뜻이므로 그대로 둔다.
        }
      })(),
    );
  };
  await page.route(match, handler);
  return { entered, release: async () => { open(); await Promise.all(finished); } };
}

for (const [name, viewport] of [
  ["데스크톱 1440", desktopViewport],
  ["모바일 390", mobileViewport],
] as const) {
  test(`A5 ${name}: 로그아웃하면 로그인 화면으로 가고 이전 세션으로는 읽을 수 없다`, async ({ pageAs }) => {
    const page = await pageAs("sales");
    await page.setViewportSize(viewport);
    await page.goto(`${orgBase}/orders`);
    const before = await page.context().storageState();
    // 로그아웃 전에는 같은 쿠키로 API가 읽힌다(세션이 살아 있다).
    const alive = await request.newContext({ baseURL, storageState: before });
    expect((await alive.get(ordersApi(orgAId))).status()).toBe(200);
    await alive.dispose();

    // 사용자 메뉴의 로그아웃(좁은 화면은 메뉴를 먼저 연다).
    if (viewport.width < 768) await page.getByRole("button", { name: "메뉴 열기" }).click();
    await page.getByRole("button", { name: /^사용자 메뉴/ }).click();
    await page.getByRole("menuitem", { name: "로그아웃" }).click();
    await expect(page).toHaveURL(/\/login$/);

    // 업무 화면 주소를 다시 열면 로그인 화면이다.
    await page.goto(`${orgBase}/orders`);
    await expect(page).toHaveURL(/\/login/);

    // 로그아웃 전에 쓰던 쿠키를 그대로 들고 읽어도 서버가 거절한다(세션이 서버에서 끊겼다).
    const stale = await request.newContext({ baseURL, storageState: before });
    const read = await stale.get(ordersApi(orgAId));
    expect(read.status(), "끊긴 세션으로는 읽을 수 없어야 한다").toBe(403);
    expect((await read.json()).code).toBe("AUTH_REQUIRED");
    await stale.dispose();
  });
}

test("A5: 세션이 서버에서 끊기면 다음 읽기에서 세션 만료 화면이 뜨고 업무 데이터가 지워지며 다시 로그인할 수 있다", async ({
  pageAs,
  apiAs,
}) => {
  const sales = await apiAs("sales");
  const [product] = (await sales.balances()).map((balance) => balance.product);
  const draft = await sales.createDraft([{ productId: product.id, quantity: 1 }]);

  const page = await pageAs("sales");
  await page.goto(`${orgBase}/orders?q=${draft.order_no}`);
  await expect(page.getByRole("link", { name: draft.order_no })).toBeVisible();
  const loggedIn = await page.context().cookies();

  // 다른 곳에서 로그아웃한 것처럼 서버 세션을 끊고, 이 브라우저는 옛 쿠키를 그대로 들고 있게 한다.
  const csrf = (await (await page.context().request.get("/api/v1/auth/csrf/")).json()) as { csrf_token: string };
  const out = await page.context().request.post("/api/v1/auth/logout/", { headers: { "X-CSRFToken": csrf.csrf_token } });
  expect(out.ok()).toBe(true);
  await page.context().clearCookies();
  await page.context().addCookies(loggedIn);

  // 화면의 다음 읽기(검색을 바꾼다)가 403 AUTH_REQUIRED를 받으면 셸과 업무 데이터가 모두 지워지고 만료 화면이 뜬다.
  await page.getByLabel("주문 검색").fill("SO-");
  const title = page.getByRole("heading", { level: 1, name: "로그인이 만료됐습니다" });
  await expect(title).toBeVisible();
  await expect(title).toBeFocused();
  await expect(page.getByText("보안을 위해 화면의 업무 데이터를 지웠습니다. 다시 로그인하세요.")).toBeVisible();
  await expect(page.getByRole("navigation", { name: "업무 메뉴" })).toHaveCount(0);
  await expect(page.getByRole("table")).toHaveCount(0);
  await expect(page.getByText(draft.order_no)).toHaveCount(0);

  // [로그인]으로 다시 들어오면 새 세션으로 업무 화면이 열린다.
  await page.getByRole("link", { name: "로그인" }).click();
  await expect(page).toHaveURL(/\/login/);
  await page.context().clearCookies();
  await loginViaUi(page, "sales");
  await expect(page).toHaveURL(/\/o\/[^/]+\//);
});

test("A5: CSRF 실패는 세션 만료와 다르다: 입력은 그대로이고 [다시 제출]로 같은 화면에서 이어진다", async ({
  pageAs,
  apiAs,
  idleProducts,
}) => {
  const [product] = await idleProducts(1);
  const [sales, warehouse] = [await apiAs("sales"), await apiAs("warehouse")];
  await stockUp(warehouse, [product], 2);
  const draft = await sales.createDraft([{ productId: product.id, quantity: 1 }]);

  const page = await pageAs("sales");
  let calls = 0;
  await page.route(
    (url) => /\/orders\/[^/]+\/confirm\/$/.test(url.pathname),
    async (route) => {
      calls += 1;
      if (calls === 1) {
        await route.fulfill({
          status: 403,
          contentType: "application/problem+json",
          body: JSON.stringify({ code: "CSRF_FAILED", title: "요청을 확인하지 못했습니다", status: 403, request_id: "e2e-csrf" }),
        });
      } else {
        await route.continue();
      }
    },
  );
  await page.goto(`${orgBase}/orders/${draft.id}`);
  await page.getByRole("button", { name: "주문 확정" }).click();

  // 세션 만료 화면이 아니라 입력 위의 알림이다. 화면과 입력은 그대로다.
  const alert = page.getByRole("alert").filter({ hasText: "요청을 확인하지 못했습니다" });
  await expect(alert).toBeVisible();
  await expect(alert).toBeFocused();
  await expect(page.getByRole("heading", { level: 1, name: "로그인이 만료됐습니다" })).toHaveCount(0);
  await expect(page.getByRole("heading", { level: 1, name: `주문 ${draft.order_no} 초안` })).toBeVisible();
  await expect(page.getByRole("textbox", { name: `1행 ${product.sku} 수량` })).toHaveValue("1");
  expect((await sales.order(draft.id)).status).toBe("DRAFT");

  await alert.getByRole("button", { name: "다시 제출" }).click();
  await expect(page.getByRole("heading", { level: 1, name: `주문 ${draft.order_no} 확정` })).toBeVisible();
  expect((await sales.order(draft.id)).status).toBe("CONFIRMED");
});

test("A5: 조직을 바꾸면 이전 조직의 데이터가 사라지고, 바꾸기 전에 보낸 요청의 늦은 응답은 새 조직 화면에 나오지 않는다", async ({
  pageAs,
  apiAs,
}) => {
  // 조직 A에만 있는 주문(초안)을 만든다. multi 계정은 A에서 영업 담당, B에서 창고 담당이다.
  const sales = await apiAs("sales");
  const [product] = (await sales.balances()).map((balance) => balance.product);
  const draft = await sales.createDraft([{ productId: product.id, quantity: 1 }]);

  const page = await pageAs("multi");
  await page.goto(`${orgBase}/orders`);
  await expect(page.getByRole("link", { name: "조직 전환, 현재 새봄유통" })).toBeVisible();

  // 조직 A의 주문 읽기 하나를 붙잡아 둔다: 이 주문 번호로 좁힌 검색(그 행을 돌려줄 응답)이다.
  const held = await holdRequest(
    page,
    (url) => url.pathname === ordersApi(orgAId) && url.searchParams.get("q") === draft.order_no,
  );
  await page.getByLabel("주문 검색").fill(draft.order_no);
  await held.entered;

  // 응답이 오기 전에 조직을 바꾼다: 조직 전환 -> 한빛유통.
  await page.getByRole("link", { name: "조직 전환, 현재 새봄유통" }).click();
  await expect(page).toHaveURL(/\/organizations/);
  await page.getByRole("button", { name: /한빛유통/ }).click();
  await expect(page).toHaveURL(new RegExp(`/o/${orgBId}/dashboard`));
  await expect(page.getByRole("link", { name: "조직 전환, 현재 한빛유통" })).toBeVisible();

  // 이제 늦은 응답을 놓는다. 새 조직 화면에는 조직 A의 주문도, 조직 이름도 나오지 않는다.
  await held.release();
  // 새 조직의 첫 화면은 대시보드다(1.0 기능 6).
  await expect(page.getByRole("heading", { level: 1, name: "대시보드" })).toBeVisible();
  await expect(page.getByText(draft.order_no)).toHaveCount(0);
  await expect(page.getByText("새봄유통")).toHaveCount(0);

  // 재고 화면도 조직 B의 상품만 보인다(A에만 있는 SKU는 없다).
  await page.goto(`${orgBase.replace(orgAId, orgBId)}/inventory`);
  await expect(page.getByText("CUP-200-WH").first()).toBeVisible();
  await expect(page.getByText("MUG-350-CR")).toHaveCount(0);
  await expect(page.getByText("PLT-26-WH")).toHaveCount(0);
});

test("A5 보조: 같은 조직에서도 먼저 보낸 검색의 늦은 응답이 나중 검색 결과를 덮지 않는다", async ({ pageAs, apiAs }) => {
  const sales = await apiAs("sales");
  const [product] = (await sales.balances()).map((balance) => balance.product);
  const draft = await sales.createDraft([{ productId: product.id, quantity: 1 }]);

  const page = await pageAs("sales");
  await page.goto(`${orgBase}/orders`);
  const held = await holdRequest(page, (url) => url.pathname === ordersApi(orgAId) && url.searchParams.get("q") === draft.order_no);
  await page.getByLabel("주문 검색").fill(draft.order_no);
  await held.entered;

  // 응답이 오기 전에 다른 검색을 보내고 그 결과(0건)가 화면에 나온 뒤 먼저 보낸 응답을 놓는다.
  await page.getByLabel("주문 검색").fill("ZZ-NOPE-0000");
  await expect(page.getByText("조건에 맞는 주문이 없습니다")).toBeVisible();
  await held.release();
  await expect(page.getByText("조건에 맞는 주문이 없습니다")).toBeVisible();
  await expect(page.getByRole("link", { name: draft.order_no })).toHaveCount(0);
});
