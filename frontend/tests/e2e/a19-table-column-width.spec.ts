import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import { confirmedOrder, stockUp } from "./helpers/data";
import { expectNoHorizontalScroll, orgBase } from "./helpers/ui";

// 이슈 #82: 900px와 1440px에서 표의 이름·품목 열이 한 글자 폭(22~46px)으로 줄어들던 문제의 회귀 방지.
// 자동 너비 표는 max-w-0 칸을 최소 너비까지 줄이고 남는 폭을 다른 열에 준다. 이름·품목 열은 min-w-40(160px) 밑으로 줄지 않아야 한다.
// jsdom은 배치를 계산하지 않아서 폭은 여기서 브라우저로 잰다. 칸 폭(clientWidth)은 좌우 여백 24px를 포함한다.

const minCellWidth = 160;
const viewports = [
  ["900", { width: 900, height: 900 }],
  ["1440", { width: 1440, height: 900 }],
] as const;

// 표(region의 aria-label)에서 머리글이 `header`로 시작하는 열의 첫 행 칸 폭. 숨은 열(display: none)은 건너뛴다.
async function cellWidth(page: Page, tableLabel: string, header: string, rowSelector: string): Promise<number> {
  return page.evaluate(
    ([label, head, rowSel]) => {
      const region = document.querySelector(`[role="region"][aria-label="${label}"]`)!;
      const heads = [...region.querySelectorAll("thead th")];
      const index = heads.findIndex((th) => (th.textContent ?? "").trim().startsWith(head));
      if (index < 0) throw new Error(`머리글 ${head}을 찾지 못했습니다`);
      const cell = region.querySelector(rowSel)!.querySelectorAll("td")[index] as HTMLElement;
      return cell.clientWidth;
    },
    [tableLabel, header, rowSelector] as const,
  );
}

for (const [name, viewport] of viewports) {
  test(`구성원 목록 ${name}px: 이름 열이 읽을 수 있는 폭을 갖고 가로 스크롤이 없다`, async ({ pageAs }) => {
    const page = await pageAs("admin");
    await page.setViewportSize(viewport);
    await page.goto(`${orgBase}/members`);
    await expect(page.getByRole("region", { name: "구성원 목록" })).toBeVisible();
    const row = "tr[data-member-username='admin-a']";
    await expect(page.locator(row)).toBeVisible();
    expect(await cellWidth(page, "구성원 목록", "이름", row)).toBeGreaterThanOrEqual(minCellWidth);
    await expectNoHorizontalScroll(page);
  });

  test(`주문 목록 ${name}px: 품목 열이 읽을 수 있는 폭을 갖고 가로 스크롤이 없다`, async ({ pageAs, apiAs, idleProducts }) => {
    const [product] = await idleProducts(1);
    const [sales, warehouse] = [await apiAs("sales"), await apiAs("warehouse")];
    await stockUp(warehouse, [product], 2);
    const order = await confirmedOrder(sales, [{ productId: product.id, quantity: 1 }]);
    const page = await pageAs("sales");
    await page.setViewportSize(viewport);
    await page.goto(`${orgBase}/orders`);
    const row = `tr[data-order-no='${order.order_no}']`;
    await expect(page.locator(row)).toBeVisible();
    expect(await cellWidth(page, "주문 목록", "품목", row)).toBeGreaterThanOrEqual(minCellWidth);
    await expectNoHorizontalScroll(page);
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
    expect(await cellWidth(page, "품목 목록", "상품", "tbody tr")).toBeGreaterThanOrEqual(minCellWidth);
    await expectNoHorizontalScroll(page);
  });
}
