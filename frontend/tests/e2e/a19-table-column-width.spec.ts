import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import { confirmedOrder, stockUp } from "./helpers/data";
import { expectNoHorizontalScroll, orgBase } from "./helpers/ui";

// 이슈 #82: 900px와 1440px에서 표의 이름·품목 열이 한 글자 폭(22~46px)으로 줄어들던 문제의 회귀 방지.
// 자동 너비 표는 max-w-0 칸을 최소 너비까지 줄이고 남는 폭을 다른 열에 준다. 글자 열은 바닥 폭 밑으로 줄지 않아야 한다.
// jsdom은 배치를 계산하지 않아서 폭은 여기서 브라우저로 잰다. 칸 폭(clientWidth)은 좌우 여백 24px를 포함한다.
// 표는 data-slot="table-scroll" 래퍼 안에서 스크롤하므로 문서 가로 스크롤만 보면 래퍼 안의 넘침을 놓친다. 래퍼도 함께 확인한다.

const viewports = [
  ["900", { width: 900, height: 900 }],
  ["1440", { width: 1440, height: 900 }],
] as const;

type Measured = { width: number; wrapperOverflow: number };

// 표(region의 aria-label)에서 머리글이 `header`로 시작하는 열의 첫 `rowSelector` 행 칸 폭과 래퍼의 가로 넘침(scrollWidth - clientWidth).
// 숨은 열(display: none, 768px 미만의 카드 행에서 가리는 열)은 머리글과 칸에서 똑같이 빼고 센다.
async function measure(page: Page, tableLabel: string, header: string, rowSelector: string): Promise<Measured> {
  return page.evaluate(
    ([label, head, rowSel]) => {
      const region = document.querySelector<HTMLElement>(`[data-slot="table-scroll"][aria-label="${label}"]`)!;
      const shown = (elements: Iterable<Element>) => [...elements].filter((element) => (element as HTMLElement).offsetWidth > 0);
      const index = shown(region.querySelectorAll("thead th")).findIndex((th) => (th.textContent ?? "").trim().startsWith(head));
      if (index < 0) throw new Error(`머리글 ${head}을 찾지 못했습니다`);
      const cell = shown(region.querySelector(rowSel)!.querySelectorAll("td"))[index] as HTMLElement;
      return { width: cell.clientWidth, wrapperOverflow: region.scrollWidth - region.clientWidth };
    },
    [tableLabel, header, rowSelector] as const,
  );
}

// 칸이 바닥 폭 이상이고 래퍼가 넘치지 않는다(draft 품목 표처럼 입력칸이 있어 좁은 폭에서 스크롤하도록 만든 표는 넘침을 따로 본다).
function expectReadable(measured: Measured, floor: number): void {
  expect(measured.width).toBeGreaterThanOrEqual(floor);
  expect(measured.wrapperOverflow, "표 래퍼 안에서 가로로 넘치면 안 된다").toBeLessThanOrEqual(0);
}

for (const [name, viewport] of viewports) {
  test(`구성원 목록 ${name}px: 이름과 부서 열이 읽을 수 있는 폭을 갖고 가로 스크롤이 없다`, async ({ pageAs }) => {
    const page = await pageAs("admin");
    await page.setViewportSize(viewport);
    await page.goto(`${orgBase}/members`);
    await expect(page.getByRole("region", { name: "구성원 목록" })).toBeVisible();
    const row = "tr[data-member-username='admin-a']";
    await expect(page.locator(row)).toBeVisible();
    expectReadable(await measure(page, "구성원 목록", "이름", row), 128);
    expectReadable(await measure(page, "구성원 목록", "부서", row), 96);
    await expectNoHorizontalScroll(page);
  });

  test(`주문 목록 ${name}px: 품목 열이 읽을 수 있는 폭을 갖고 가로 스크롤이 없다(전체 필터와 선택 열이 있는 확정 필터)`, async ({ pageAs, apiAs, idleProducts }) => {
    const [product] = await idleProducts(1);
    const [sales, warehouse] = [await apiAs("sales"), await apiAs("warehouse")];
    await stockUp(warehouse, [product], 2);
    const order = await confirmedOrder(sales, [{ productId: product.id, quantity: 1 }]);
    const row = `tr[data-order-no='${order.order_no}']`;
    // 영업 담당은 전체 필터, 창고 담당은 일괄 출고 선택 열(44px)이 앞에 붙는 확정 필터다.
    for (const [role, query] of [["sales", "status=ALL"], ["warehouse", "status=CONFIRMED"]] as const) {
      const page = await pageAs(role);
      await page.setViewportSize(viewport);
      await page.goto(`${orgBase}/orders?${query}`);
      await expect(page.locator(row)).toBeVisible();
      expectReadable(await measure(page, "주문 목록", "품목", row), 160);
      await expectNoHorizontalScroll(page);
    }
  });

  test(`주문 상세 ${name}px: 확정 주문의 상품 열이 읽을 수 있는 폭을 갖고 가로 스크롤이 없다`, async ({ pageAs, apiAs, idleProducts }) => {
    const [product] = await idleProducts(1);
    const [sales, warehouse] = [await apiAs("sales"), await apiAs("warehouse")];
    await stockUp(warehouse, [product], 2);
    const order = await confirmedOrder(sales, [{ productId: product.id, quantity: 1 }]);
    const page = await pageAs("sales");
    await page.setViewportSize(viewport);
    await page.goto(`${orgBase}/orders/${order.id}`);
    await expect(page.getByRole("heading", { level: 1, name: `주문 ${order.order_no} 확정` })).toBeVisible();
    const region = page.getByRole("region", { name: "품목 목록" });
    await expect(region.getByText(product.sku)).toBeVisible();
    // 읽기 전용 품목 표는 스크롤하지 않는다(입력칸이 있는 초안 품목 표와 다르다).
    expectReadable(await measure(page, "품목 목록", "상품", "tbody tr"), 160);
    await expectNoHorizontalScroll(page);
  });

  test(`새 주문 초안 ${name}px: 품목 표의 상품 열이 읽을 수 있는 폭을 갖는다`, async ({ pageAs, apiAs }) => {
    const products = (await (await apiAs("sales")).balances()).map((balance) => balance.product);
    const page = await pageAs("sales");
    await page.setViewportSize(viewport);
    await page.goto(`${orgBase}/orders/new`);
    await page.getByRole("button", { name: /^SKU 검색/ }).click();
    const picker = page.getByRole("dialog", { name: "SKU 선택" });
    await picker.getByRole("option", { name: new RegExp(products[products.length - 1].sku) }).click();
    await page.getByRole("button", { name: /^품목 추가/ }).click();
    await expect(page.getByRole("region", { name: "품목 목록" })).toBeVisible();
    // 입력칸(수량, 단가)이 있어 좁은 폭에서는 표가 래퍼 안에서 스크롤할 수 있다(DESIGN 가로 스크롤 래퍼). 열 폭만 본다.
    expect((await measure(page, "품목 목록", "상품", "tbody tr")).width).toBeGreaterThanOrEqual(144);
    await expectNoHorizontalScroll(page);
  });

  // 이슈 #84: 상품 목록에 기본 판매가·기본 매입가 열(고정 폭 112px)을 더한 뒤에도 상품명 열이 줄지 않고 래퍼가 넘치지 않는다.
  test(`상품 목록 ${name}px: 가격 열 둘을 더해도 상품명 열이 읽을 수 있는 폭을 갖고 가로 스크롤이 없다`, async ({ pageAs }) => {
    const page = await pageAs("admin");
    await page.setViewportSize(viewport);
    await page.goto(`${orgBase}/products`);
    await expect(page.getByRole("region", { name: "상품 목록" })).toBeVisible();
    await expect(page.locator("[aria-label='상품 목록'] tbody tr").first()).toBeVisible();
    const row = "tbody tr";
    expectReadable(await measure(page, "상품 목록", "상품명", row), 160);
    expectReadable(await measure(page, "상품 목록", "기본 판매가", row), 112);
    expectReadable(await measure(page, "상품 목록", "기본 매입가", row), 112);
    // 2.0 I-2: 안전재고 열은 1280px부터 보인다(900px의 래퍼에는 들어가지 않는다).
    if (viewport.width >= 1280) expectReadable(await measure(page, "상품 목록", "안전재고", row), 112);
    else await expect(page.getByRole("columnheader", { name: "안전재고" })).toBeHidden();
    await expectNoHorizontalScroll(page);
  });

  test(`거래처 목록 ${name}px: 이름과 연락처 메모 열이 읽을 수 있는 폭을 갖고 가로 스크롤이 없다`, async ({ pageAs }) => {
    const page = await pageAs("admin");
    await page.setViewportSize(viewport);
    await page.goto(`${orgBase}/customers`);
    await expect(page.getByRole("region", { name: "거래처 목록" })).toBeVisible();
    await expect(page.locator("[aria-label='거래처 목록'] tbody tr").first()).toBeVisible();
    expectReadable(await measure(page, "거래처 목록", "이름", "tbody tr"), 160);
    expectReadable(await measure(page, "거래처 목록", "연락처", "tbody tr"), 96);
    await expectNoHorizontalScroll(page);
  });

  test(`대시보드 ${name}px: 출고 대기 목록의 품목 요약 열이 읽을 수 있는 폭을 갖고 가로 스크롤이 없다`, async ({ pageAs, apiAs, idleProducts }) => {
    const [product] = await idleProducts(1);
    const [sales, warehouse] = [await apiAs("sales"), await apiAs("warehouse")];
    await stockUp(warehouse, [product], 2);
    await confirmedOrder(sales, [{ productId: product.id, quantity: 1 }]);
    // 출고 대기 목록은 관리자와 창고 담당의 대시보드에 있다.
    const page = await pageAs("admin");
    await page.setViewportSize(viewport);
    await page.goto(`${orgBase}/dashboard`);
    await expect(page.getByRole("region", { name: "출고 대기 목록" })).toBeVisible();
    await expect(page.locator("[aria-label='출고 대기 목록'] tbody tr").first()).toBeVisible();
    expectReadable(await measure(page, "출고 대기 목록", "품목 요약", "tbody tr"), 120);
    await expectNoHorizontalScroll(page);
  });
}
