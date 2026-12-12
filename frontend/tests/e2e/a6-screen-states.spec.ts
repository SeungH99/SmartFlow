import type { Page, Request } from "@playwright/test";
import { expect, test } from "./fixtures";
import { confirmedOrder, orderNoIn, stockUp } from "./helpers/data";
import {
  desktopViewport,
  expectNoHorizontalScroll,
  minus,
  mobileViewport,
  orgBase,
  stockRow,
  tabTo,
  tabToLocator,
} from "./helpers/ui";

// A6 (MVP Test Plan): 390px와 데스크톱, SKU 키보드 선택, 수량 오류, 검색 0건, 부분 이력 오류, 포커스 진입·복원,
// 부족 수량 표시 -> 초안 수정 -> 새 키 확정, 응답 유실 시 같은 키·본문 확인.
// 폭이 다른 두 화면 구성(표와 카드)을 모두 확인하는 것은 viewports 반복으로 한다. 응답 유실과 이력 오류는 page.route로 만든다.
// 검색 0건과 오류 문구는 화면 코드에 있는 그대로만 단언한다.

const viewports = [
  ["데스크톱 1440", desktopViewport],
  ["모바일 390", mobileViewport],
] as const;

// 서버가 응답하지 못한 것처럼 보이게 하는 본문(문제 코드가 알려진 것이 아니면 화면은 "서버에 닿지 못함"으로 다룬다).
const unavailable = { status: 503, contentType: "application/json", body: "{}" } as const;

function isOrderMovements(url: URL): boolean {
  return url.pathname.endsWith("/stock-movements/") && url.searchParams.has("order_id");
}

// 쓰기 요청이 실제로 실은 키와 본문을 모은다.
type Sent = { method: string; key: string | undefined; body: string | null };
function recordWrites(page: Page, pattern: RegExp, method: string): Sent[] {
  const sent: Sent[] = [];
  page.on("request", (request: Request) => {
    if (request.method() === method && pattern.test(new URL(request.url()).pathname)) {
      sent.push({ method, key: request.headers()["idempotency-key"], body: request.postData() });
    }
  });
  return sent;
}

const confirmPath = /\/orders\/[^/]+\/confirm\/$/;
const orderPath = /\/orders\/[^/]+\/$/;

for (const [name, viewport] of viewports) {
  test(`A6 ${name}: SKU 모달은 키보드로 고르고, 수량 오류는 말하며, 저장은 막힌다`, async ({ pageAs, apiAs }) => {
    // 초안은 재고를 쓰지 않는다. 목록의 끝쪽 상품을 골라 화살표 이동이 실제로 일어나게 한다.
    const products = (await (await apiAs("sales")).balances()).map((balance) => balance.product);
    const product = products[products.length - 1];
    const page = await pageAs("sales");
    await page.setViewportSize(viewport);
    const posts = recordWrites(page, /\/orders\/$/, "POST");

    await page.goto(`${orgBase}/orders/new`);
    // 화면에 들어오면 포커스는 제목에 있다.
    await expect(page.getByRole("heading", { level: 1, name: "주문 초안 작성" })).toBeFocused();
    const trigger = page.getByRole("button", { name: /^SKU 검색/ });
    const picker = page.getByRole("dialog", { name: "SKU 선택" });
    const search = picker.getByRole("combobox", { name: "SKU 또는 상품명 검색" });
    await tabToLocator(page, trigger);

    // Enter로 모달을 열면 포커스는 검색 칸이다. 검색 0건이면 목록 밖에 일치하는 상품이 없다는 말이 뜨고, Esc로 닫으면 포커스는 칸으로 돌아온다.
    await page.keyboard.press("Enter");
    await expect(picker).toBeVisible();
    await expect(search).toBeFocused();
    await page.keyboard.type("ZZZ-NOPE");
    await expect(picker.getByText("「ZZZ-NOPE」에 맞는 상품이 없습니다")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(picker).toBeHidden();
    await expect(trigger).toBeFocused();

    // 고르지 않은 채 [품목 추가]를 누르면 안내가 난다. 검증이 막아도 포커스는 누른 [품목 추가]에 남고 모달은 열리지 않는다(Decisions 145).
    await tabTo(page, /^품목 추가/);
    await page.keyboard.press("Enter");
    await expect(page.getByText("SKU를 선택하세요.", { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: /^품목 추가/ })).toBeFocused();
    await expect(picker).toBeHidden();
    await expect(trigger).not.toHaveAttribute("aria-invalid", /.*/);

    // 포커스는 [품목 추가]에 있으니 Shift+Tab으로 칸에 돌아온다. 이 상품의 SKU를 찾아 화살표로 그 행까지 내려가 Enter로 고른다.
    await tabToLocator(page, trigger, { back: true });
    await page.keyboard.press("Enter");
    await expect(search).toBeFocused();
    await page.keyboard.type(product.sku);
    const option = picker.getByRole("option", { name: new RegExp(product.sku) });
    await expect(option).toBeVisible();
    // 250ms 뒤에 보내는 검색이 끝나(aria-busy가 풀려) 이 글자의 결과가 되기 전에는 Enter가 고르지 않고 검색을 보낸다.
    await expect(picker.getByRole("listbox")).not.toHaveAttribute("aria-busy", "true");
    for (let step = 0; step < 12; step += 1) {
      const active = await search.getAttribute("aria-activedescendant");
      if (active && ((await page.locator(`[id="${active}"]`).textContent()) ?? "").includes(product.sku)) break;
      await page.keyboard.press("ArrowDown");
    }
    await page.keyboard.press("Enter");
    await expect(picker).toBeHidden();
    await expect(trigger).toBeFocused();
    await expect(trigger).toContainText(product.sku);

    // [품목 추가] 뒤 포커스는 그 줄의 수량이다.
    await tabTo(page, /^품목 추가/);
    await page.keyboard.press("Enter");
    const quantity = page.getByRole("textbox", { name: `1행 ${product.sku} 수량` });
    await expect(quantity).toBeFocused();

    // 수량 오류: 칸을 떠날 때 줄에 말한다(0, 소수, 상한 초과).
    await page.keyboard.type("0");
    await page.keyboard.press("Tab");
    await expect(page.getByText("1개 이상으로 입력하세요.")).toBeVisible();
    await tabToLocator(page, quantity, { back: true });
    await page.keyboard.press("Control+A");
    await page.keyboard.type("1.5");
    await page.keyboard.press("Tab");
    await expect(page.getByText("소수는 입력할 수 없습니다. 낱개 정수로 입력하세요.")).toBeVisible();
    await tabToLocator(page, quantity, { back: true });
    await page.keyboard.press("Control+A");
    await page.keyboard.type("2000000");
    await page.keyboard.press("Tab");
    await expect(page.getByText("1,000,000개 이하로 입력하세요.")).toBeVisible();

    // 비운 채 저장해 보면 서버로 보내지 않고 그 칸에 안내가 난다. 포커스는 누른 버튼에 남는다(Decisions 145).
    await tabToLocator(page, quantity, { back: true });
    await page.keyboard.press("Control+A");
    await page.keyboard.press("Backspace");
    await page.getByRole("button", { name: "초안 저장" }).press("Enter");
    await expect(page.getByText("수량을 입력하세요.", { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "초안 저장" })).toBeFocused();
    await expect(page).toHaveURL(/\/orders\/new/);
    expect(posts, "검사에 걸린 입력은 서버로 보내지 않는다").toHaveLength(0);
    if (viewport.width < 768) await expectNoHorizontalScroll(page);
  });

  test(`A6 ${name}: 검색 결과가 0건이면 말하고 [필터 초기화]로 돌아온다(주문 목록, 재고 목록)`, async ({ pageAs }) => {
    const page = await pageAs("sales");
    await page.setViewportSize(viewport);

    await page.goto(`${orgBase}/orders`);
    await page.getByLabel("주문 검색").fill("ZZ-NOPE-0000");
    await expect(page.getByText("조건에 맞는 주문이 없습니다")).toBeVisible();
    await page.getByRole("button", { name: "필터 초기화" }).click();
    await expect(page.getByText(/^필터를 초기화했습니다\. [\d,]+건$/)).toBeVisible();
    await expect(page.getByLabel("주문 검색")).toHaveValue("");
    // 초기화 뒤 포커스는 필터 그룹의 눌린 버튼이다(390px는 8개 값을 담은 선택 상자, 2.0 I-4).
    await expect(page.locator("[data-slot='toggle-group-item'][data-state='on'], [data-slot='filter-bar'] select")).toBeFocused();

    await page.goto(`${orgBase}/inventory`);
    // 재고 목록의 검색은 Enter(또는 [검색])로 보낸다.
    await page.getByLabel("SKU 검색").fill("ZZ-NOPE");
    await page.getByLabel("SKU 검색").press("Enter");
    await expect(page.getByText("조건에 맞는 SKU가 없습니다")).toBeVisible();
    await page.getByRole("button", { name: "필터 초기화" }).click();
    await expect(page.locator("tr[data-product-id]").first()).toBeVisible();
    if (viewport.width < 768) await expectNoHorizontalScroll(page);
  });

  test(`A6 ${name}: 목록에서 상세로 들어가고 돌아오면 포커스는 그 주문 링크로 복원된다`, async ({ pageAs, apiAs }) => {
    const [product] = (await (await apiAs("sales")).balances()).map((balance) => balance.product);
    const draft = await (await apiAs("sales")).createDraft([{ productId: product.id, quantity: 1 }]);
    const page = await pageAs("sales");
    await page.setViewportSize(viewport);

    // 진입: 제목이 포커스를 받는다.
    await page.goto(`${orgBase}/orders?q=${draft.order_no}`);
    await expect(page.getByRole("heading", { level: 1, name: "주문" })).toBeFocused();
    const link = page.getByRole("link", { name: draft.order_no });
    await link.click();
    await expect(page).toHaveURL(new RegExp(`/orders/${draft.id}$`));
    await expect(page.getByRole("heading", { level: 1, name: `주문 ${draft.order_no} 초안` })).toBeFocused();

    // 복원: 목록으로 돌아오면 검색어가 그대로이고 그 주문의 링크에 포커스가 있다(제목이 아니라).
    await page.getByRole("link", { name: "주문 목록" }).first().click();
    await expect(page).toHaveURL(new RegExp(`/orders\\?.*q=${draft.order_no}`));
    await expect(page.getByRole("link", { name: draft.order_no })).toBeFocused();
    if (viewport.width < 768) await expectNoHorizontalScroll(page);
  });

  test(`A6 ${name}: 주문 이력만 읽기에 실패해도 주문 상태와 품목은 남고 [이력 다시 읽기]로 복구된다`, async ({
    pageAs,
    apiAs,
    idleProducts,
  }) => {
    const [product] = await idleProducts(1);
    const [sales, warehouse] = [await apiAs("sales"), await apiAs("warehouse")];
    await stockUp(warehouse, [product], 2);
    const order = await confirmedOrder(sales, [{ productId: product.id, quantity: 1 }]);
    const page = await pageAs("sales");
    await page.setViewportSize(viewport);

    // 이력 조회(stock-movements/?order_id=)만 실패시킨다. 주문 조회는 그대로 통과한다.
    await page.route(isOrderMovements, (route) => route.fulfill(unavailable));
    await page.goto(`${orgBase}/orders/${order.id}`);
    await expect(page.getByRole("heading", { level: 1, name: `주문 ${order.order_no} 확정` })).toBeVisible();
    const alert = page.getByRole("region", { name: "주문 이력" }).getByRole("alert");
    await expect(alert).toContainText("이력을 불러오지 못했습니다");
    await expect(alert).toContainText("주문 상태와 품목은 그대로입니다.");
    // 품목은 그대로 보인다.
    await expect(page.getByText(product.sku).first()).toBeVisible();

    // 라우트를 풀고 [이력 다시 읽기]: 이력이 나오고 포커스는 「주문 이력」 제목으로 간다.
    await page.unroute(isOrderMovements);
    await page.getByRole("button", { name: "이력 다시 읽기" }).click();
    await expect(page.getByRole("region", { name: "주문 이력" }).getByRole("listitem")).toHaveCount(1);
    await expect(page.getByRole("region", { name: "주문 이력" }).getByRole("listitem")).toContainText(`확정 예약 · ${product.sku}`);
    await expect(page.getByRole("heading", { level: 2, name: "주문 이력" })).toBeFocused();
    if (viewport.width < 768) await expectNoHorizontalScroll(page);
  });

  test(`A6 ${name}: 확정 때 재고가 부족하면 부족 수량이 보이고, 수량을 고쳐 저장한 뒤 새 키로 확정된다`, async ({
    pageAs,
    apiAs,
    idleProducts,
  }) => {
    const [product] = await idleProducts(1);
    const [sales, warehouse] = [await apiAs("sales"), await apiAs("warehouse")];
    // 판매 가능 5에서 다른 주문이 3을 예약해 2가 남는다. 우리 초안은 4를 원한다.
    await stockUp(warehouse, [product], 5);
    await confirmedOrder(sales, [{ productId: product.id, quantity: 3 }]);
    const draft = await sales.createDraft([{ productId: product.id, quantity: 4 }]);

    const page = await pageAs("sales");
    await page.setViewportSize(viewport);
    const confirms = recordWrites(page, confirmPath, "POST");
    await page.goto(`${orgBase}/orders/${draft.id}`);
    const quantity = page.getByRole("textbox", { name: `1행 ${product.sku} 수량` });
    await expect(quantity).toHaveValue("4");

    // 1) 확정 -> 409 재고 부족: 알림이 포커스를 받고, 요청 4, 판매 가능 2, 부족 -2를 서버 값 그대로 보인다. 주문은 초안이다.
    await page.getByRole("button", { name: "주문 확정" }).click();
    const shortage = page.locator("[data-slot=shortage-alert]");
    await expect(shortage).toContainText("재고가 부족해 확정하지 못했습니다 (1개 품목)");
    await expect(shortage).toBeFocused();
    await expect(shortage.getByRole("row", { name: new RegExp(`${product.sku}\\s*4\\s*2\\s*${minus}2`) })).toBeVisible();
    await expect(page.getByRole("heading", { level: 1, name: `주문 ${draft.order_no} 초안` })).toBeVisible();
    await expect(quantity).toHaveValue("4");
    expect(confirms).toHaveLength(1);

    // [첫 부족 행으로 이동]은 그 줄의 수량으로 포커스를 옮긴다.
    await shortage.getByRole("button", { name: "첫 부족 행으로 이동" }).click();
    await expect(quantity).toBeFocused();

    // 2) 수량을 판매 가능 안(2)으로 고친다. 저장하지 않은 수정이 있으면 확정은 막힌다.
    await quantity.fill("2");
    await expect(page.getByText("수정됨 · 저장값 4")).toBeVisible();
    await expect(page.getByRole("button", { name: "주문 확정" })).toBeDisabled();
    await page.getByRole("button", { name: "초안 저장" }).click();
    await expect(page.getByText("수정됨 · 저장값 4")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "주문 확정" })).toBeEnabled();
    expect((await sales.order(draft.id)).lines[0].quantity).toBe(2);

    // 3) 다시 확정 -> 성공. 두 번째 확정 요청은 새 Idempotency-Key와 저장 뒤의 version을 싣는다.
    await page.getByRole("button", { name: "주문 확정" }).click();
    await expect(page.getByRole("heading", { level: 1, name: `주문 ${draft.order_no} 확정` })).toBeVisible();
    await expect(page.getByText("주문을 확정했습니다")).toBeVisible();
    expect(confirms).toHaveLength(2);
    expect(confirms[0].key).toMatch(/^[0-9a-f-]{36}$/);
    expect(confirms[1].key).toMatch(/^[0-9a-f-]{36}$/);
    expect(confirms[1].key, "고쳐서 다시 보내는 확정은 새 키를 쓴다").not.toBe(confirms[0].key);
    expect(JSON.parse(confirms[1].body ?? "{}").version).toBeGreaterThan(JSON.parse(confirms[0].body ?? "{}").version);

    // 화면 밖: 예약은 3 + 2 = 5, 판매 가능 0. 확정은 한 번만 일어났다.
    const balance = await sales.balanceOf(product.id);
    expect([balance.on_hand, balance.reserved, balance.available]).toEqual([5, 5, 0]);
    expect((await sales.movementsOfOrder(draft.id)).filter((movement) => movement.type === "RESERVE")).toHaveLength(1);
    if (viewport.width < 768) await expectNoHorizontalScroll(page);
  });
}

test("A6: 재고 이력 패널만 읽기에 실패해도 재고 표는 그대로이고 [다시 시도]로 복구된다(데스크톱)", async ({
  pageAs,
  idleProducts,
}) => {
  const [product] = await idleProducts(1);
  const page = await pageAs("warehouse");
  const isProductMovements = (url: URL) => url.pathname.endsWith("/stock-movements/") && url.searchParams.has("product_id");

  await page.goto(`${orgBase}/inventory?sku=${encodeURIComponent(product.sku)}`);
  const row = stockRow(page, product);
  await expect(row).toBeVisible();
  await page.route(isProductMovements, (route) => route.fulfill(unavailable));
  await row.getByRole("button", { name: `${product.sku} 변경 이력` }).click();

  const panel = page.getByRole("complementary", { name: "재고 변경 이력" });
  await expect(panel.getByRole("alert")).toContainText("이력을 불러오지 못했습니다");
  await expect(panel.getByRole("alert")).toContainText("재고 수량은 표와 위 요약 그대로입니다.");
  // 표의 행과 패널 위쪽 요약(판매 가능, 실재고, 예약)은 그대로다.
  await expect(row).toBeVisible();
  await expect(panel.getByText("판매 가능")).toBeVisible();

  await page.unroute(isProductMovements);
  await panel.getByRole("button", { name: "다시 시도" }).click();
  await expect(panel.getByRole("alert")).toHaveCount(0);
  // 0인 새 상품이거나 앞선 실행의 이력이 있거나: 어느 쪽이든 이력 영역(빈 문구나 목록)이 나온다.
  await expect(panel.locator("[data-slot=history-empty], [data-slot=history-list]")).toBeVisible();
});

test("A6: 확정 응답이 유실되면 [결과 확인]은 주문을 먼저 읽고, 확정이 반영됐으면 다시 보내지 않는다(데스크톱)", async ({
  pageAs,
  apiAs,
  idleProducts,
}) => {
  const [product] = await idleProducts(1);
  const [sales, warehouse] = [await apiAs("sales"), await apiAs("warehouse")];
  await stockUp(warehouse, [product], 3);
  const draft = await sales.createDraft([{ productId: product.id, quantity: 1 }]);

  const page = await pageAs("sales");
  const sent = recordWrites(page, confirmPath, "POST");
  let calls = 0;
  // 서버는 확정을 처리했지만(route.fetch) 브라우저는 응답을 받지 못한다(연결 끊김).
  await page.route(
    (url) => confirmPath.test(url.pathname),
    async (route) => {
      calls += 1;
      if (calls === 1) {
        await route.fetch();
        await route.abort("connectionreset");
      } else {
        await route.continue();
      }
    },
  );
  await page.goto(`${orgBase}/orders/${draft.id}`);
  await page.getByRole("button", { name: "주문 확정" }).click();

  const pending = page.locator("[data-slot=pending-order-alert]");
  await expect(pending).toContainText("주문 확정 결과를 아직 확인하지 못했습니다");
  await expect(pending).toContainText("결과를 확인할 때까지 이 주문은 고칠 수 없습니다. [결과 확인]으로 한 번 확인할 수 있습니다.");
  await expect(pending).toBeFocused();
  // 결과를 모르는 동안 같은 주문은 잠긴다: 다시 확정할 수 없고 수량도 못 고친다.
  await expect(page.getByRole("button", { name: "주문 확정" })).toBeDisabled();
  await expect(page.getByRole("textbox", { name: `1행 ${product.sku} 수량` })).toHaveJSProperty("readOnly", true);

  await pending.getByRole("button", { name: "결과 확인" }).click();
  await expect(page.getByRole("heading", { level: 1, name: `주문 ${draft.order_no} 확정` })).toBeVisible();
  await expect(pending).toHaveCount(0);
  // 주문을 읽어 확정을 확인했으므로 확정 요청은 처음 한 번뿐이다. 효과도 한 번이다.
  expect(sent).toHaveLength(1);
  expect((await sales.movementsOfOrder(draft.id)).filter((movement) => movement.type === "RESERVE")).toHaveLength(1);
  expect((await sales.balanceOf(product.id)).reserved).toBe(1);
});

test("A6: 확정 요청이 서버에 닿지 못했다면 [결과 확인]은 같은 키와 같은 본문으로 다시 보낸다(데스크톱)", async ({
  pageAs,
  apiAs,
  idleProducts,
}) => {
  const [product] = await idleProducts(1);
  const [sales, warehouse] = [await apiAs("sales"), await apiAs("warehouse")];
  await stockUp(warehouse, [product], 3);
  const draft = await sales.createDraft([{ productId: product.id, quantity: 1 }]);

  const page = await pageAs("sales");
  const sent = recordWrites(page, confirmPath, "POST");
  let calls = 0;
  // 첫 요청은 서버에 닿기 전에 끊긴다(route.fetch 없이 abort).
  await page.route(
    (url) => confirmPath.test(url.pathname),
    async (route) => {
      calls += 1;
      if (calls === 1) await route.abort("connectionreset");
      else await route.continue();
    },
  );
  await page.goto(`${orgBase}/orders/${draft.id}`);
  await page.getByRole("button", { name: "주문 확정" }).click();
  const pending = page.locator("[data-slot=pending-order-alert]");
  await expect(pending).toContainText("주문 확정 결과를 아직 확인하지 못했습니다");

  // 확인: 주문을 읽어 보니 아직 초안이다 -> 같은 요청을 한 번 더 보낸다.
  await pending.getByRole("button", { name: "결과 확인" }).click();
  await expect(page.getByRole("heading", { level: 1, name: `주문 ${draft.order_no} 확정` })).toBeVisible();
  expect(sent).toHaveLength(2);
  expect(sent[0].key).toMatch(/^[0-9a-f-]{36}$/);
  expect(sent[1].key, "다시 보낸 요청은 같은 Idempotency-Key").toBe(sent[0].key);
  expect(sent[1].body, "다시 보낸 요청은 같은 본문").toBe(sent[0].body);
  expect((await sales.movementsOfOrder(draft.id)).filter((movement) => movement.type === "RESERVE")).toHaveLength(1);
  expect((await sales.balanceOf(product.id)).reserved).toBe(1);
});

test("A6: 초안 저장 응답이 유실돼도 [결과 확인]이 같은 키와 본문으로 다시 보내 같은 결과 하나만 남는다(데스크톱)", async ({
  pageAs,
  apiAs,
}) => {
  const sales = await apiAs("sales");
  const [product] = (await sales.balances()).map((balance) => balance.product);
  const draft = await sales.createDraft([{ productId: product.id, quantity: 1 }]);

  const page = await pageAs("sales");
  const sent = recordWrites(page, orderPath, "PATCH");
  let calls = 0;
  // 서버는 저장했지만 응답이 끊긴다. 같은 주소의 GET(주문 읽기)은 그대로 통과시킨다.
  await page.route(
    (url) => orderPath.test(url.pathname),
    async (route) => {
      if (route.request().method() !== "PATCH") return route.continue();
      calls += 1;
      if (calls === 1) {
        await route.fetch();
        return route.abort("connectionreset");
      }
      return route.continue();
    },
  );
  await page.goto(`${orgBase}/orders/${draft.id}`);
  await page.getByRole("textbox", { name: `1행 ${product.sku} 수량` }).fill("2");
  await page.getByRole("button", { name: "초안 저장" }).click();
  const pending = page.locator("[data-slot=pending-order-alert]");
  await expect(pending).toContainText("초안 저장 결과를 아직 확인하지 못했습니다");

  await pending.getByRole("button", { name: "결과 확인" }).click();
  await expect(pending).toHaveCount(0);
  expect(sent).toHaveLength(2);
  expect(sent[1].key, "저장 확인도 같은 키").toBe(sent[0].key);
  expect(sent[1].body, "저장 확인도 같은 본문").toBe(sent[0].body);
  // 서버는 같은 키의 두 번째 요청을 다시 처리하지 않고 첫 결과를 돌려줬다: 버전은 한 번만 올랐고 수량은 2다.
  const saved = await sales.order(draft.id);
  expect(saved.version).toBe(draft.version + 1);
  expect(saved.lines[0].quantity).toBe(2);
  await expect(page.getByRole("textbox", { name: `1행 ${product.sku} 수량` })).toHaveValue("2");
  // 제목(주문 번호)은 그대로 초안이다.
  expect(orderNoIn(await page.getByRole("heading", { level: 1 }).textContent())).toBe(draft.order_no);
});
