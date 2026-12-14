import { readFile } from "node:fs/promises";
import type { Download, Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import { stockUp } from "./helpers/data";
import { defaultUnitPrice } from "./helpers/api";
import { readXlsxRows, type Cell } from "./helpers/read-xlsx";
import { expectNoHorizontalScroll, mobileViewport, orgBase } from "./helpers/ui";

// 2.0 I-10 (이슈 #101): S03 재고와 S05 주문의 [엑셀로 내보내기] -> 받은 xlsx의 열과 값을 읽어 확인한다(기준 시각 줄, 머리글, 행) -> 역할별 열 차이(WAREHOUSE 파일에는
// 단가 · 금액 열이 없다) -> 실패는 머리 아래 알림 + [다시 시도] -> 390px의 전폭 버튼.
// 파일 형식, 수식 이스케이프, 필터 일치, 행 상한, 10,000행 시간은 백엔드 테스트가 맡는다. 이 시험은 화면 -> 게이트웨이 -> 파일 한 바퀴를 본다.

const stockHeaders = ["SKU", "상품명", "실재고", "예약", "판매 가능", "안전재고"];
const orderHeaders = ["주문 번호", "원본 주문번호", "상태", "거래처", "SKU", "수량", "출고", "반품"];
const priceHeaders = ["단가", "금액"];
const exportButton = (page: Page) => page.getByRole("button", { name: "엑셀로 내보내기" });

// 머리의 버튼과 링크의 이름을 왼쪽부터. 버튼은 「내보내는 중」 글자를 숨겨 겹쳐 두므로(폭이 흔들리지 않게) 숨기지 않은 글자만 읽는다.
async function headActions(page: Page): Promise<string[]> {
  return page.locator("[data-slot=page-head] button, [data-slot=page-head] a").evaluateAll((nodes) =>
    nodes.map((node) => (node.querySelector("[data-slot=button-label]:not([aria-hidden])") ?? node).textContent?.trim() ?? ""),
  );
}

async function exportedRows(page: Page, nameStart: string): Promise<{ download: Download; rows: Cell[][] }> {
  const [download] = await Promise.all([page.waitForEvent("download"), exportButton(page).click()]);
  expect(download.suggestedFilename()).toMatch(new RegExp(`^${nameStart}_\\d{8}-\\d{4}\\.xlsx$`));
  const path = await download.path();
  return { download, rows: readXlsxRows(await readFile(path)) };
}

function expectAsOf(rows: Cell[][]): void {
  expect(rows[0][0]).toBe("기준 시각");
  // 한국 시간으로 쓴 기준 시각이고, 파일을 만든 때(몇 분 안)다.
  const text = String(rows[0][1]);
  expect(text).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} \+09:00$/);
  const at = Date.parse(text.replace(" +09:00", "+09:00").replace(" ", "T"));
  expect(Math.abs(Date.now() - at)).toBeLessThan(5 * 60_000);
}

test("내보낸 파일의 열 확인: S03 재고는 모든 역할에 같은 여섯 열, S05 주문은 ADMIN에게 단가 · 금액이 있고 WAREHOUSE에게는 열이 없다", async ({ pageAs, apiAs, idleProducts }) => {
  const [product] = await idleProducts(1);
  const warehouse = await apiAs("warehouse");
  const sales = await apiAs("sales");
  await stockUp(warehouse, [product], 10);
  // 안전재고는 시드가 정한 값이다(상품마다 다르다). 파일은 서버의 같은 값을 담는다.
  const safety = (await warehouse.balanceOf(product.id)).safety_stock;
  const stamp = Date.now().toString(36).toUpperCase();
  const external = `E2E-EXP-${stamp}`;
  const draft = await sales.createDraft([{ productId: product.id, quantity: 3 }], undefined, external);
  const order = await sales.confirm(draft);

  // ---- S03: 현재 필터(SKU 앞부분)가 파일에 그대로 간다 ----
  const admin = await pageAs("admin");
  await admin.goto(`${orgBase}/inventory?sku=${encodeURIComponent(product.sku)}`);
  await expect(admin.getByRole("button", { name: `${product.sku} 변경 이력` })).toBeVisible();
  expect(await headActions(admin)).toEqual(["엑셀로 내보내기", "입고 등록"]);
  const stock = await exportedRows(admin, "재고");
  expectAsOf(stock.rows);
  expect(stock.rows[1]).toEqual(stockHeaders);
  expect(stock.rows.slice(2)).toEqual([[product.sku, product.name, 10, 3, 7, safety]]);
  // 성공은 다운로드뿐이다: 알림도 토스트도 없다. 버튼은 다시 눌러진다.
  await expect(admin.locator("[data-slot=export-alert]")).toHaveCount(0);
  await expect(exportButton(admin)).not.toHaveAttribute("aria-busy", "true");

  // WAREHOUSE도 같은 열이다(재고 파일에는 금액 열이 없다).
  const warehousePage = await pageAs("warehouse");
  await warehousePage.goto(`${orgBase}/inventory?sku=${encodeURIComponent(product.sku)}`);
  await expect(warehousePage.getByRole("button", { name: `${product.sku} 변경 이력` })).toBeVisible();
  const warehouseStock = await exportedRows(warehousePage, "재고");
  expect(warehouseStock.rows[1]).toEqual(stockHeaders);
  expect(warehouseStock.rows.slice(2)).toEqual(stock.rows.slice(2));

  // 필터에 맞는 행이 없으면 기준 시각과 머리글만 있는 파일이다.
  await admin.goto(`${orgBase}/inventory?sku=NO-SUCH-SKU-${stamp}`);
  await expect(admin.getByText("조건에 맞는 SKU가 없습니다")).toBeVisible();
  const empty = await exportedRows(admin, "재고");
  expect(empty.rows).toHaveLength(2);
  expect(empty.rows[1]).toEqual(stockHeaders);

  // ---- S05: ADMIN 파일에는 단가 · 금액 열이 있다 ----
  await admin.goto(`${orgBase}/orders?q=${encodeURIComponent(order.order_no)}`);
  await expect(admin.locator(`tr[data-order-no="${order.order_no}"]`)).toBeVisible();
  expect(await headActions(admin)).toEqual(["엑셀로 내보내기", "주문 초안 작성"]);
  const adminOrders = await exportedRows(admin, "주문");
  expectAsOf(adminOrders.rows);
  expect(adminOrders.rows[1]).toEqual([...orderHeaders, ...priceHeaders]);
  expect(adminOrders.rows.slice(2)).toEqual([[order.order_no, external, "확정", null, product.sku, 3, 0, 0, defaultUnitPrice, 3 * defaultUnitPrice]]);

  // ---- S05: WAREHOUSE 파일에는 같은 행에서 단가 · 금액 열이 없다(열 자체가 없다) ----
  await warehousePage.goto(`${orgBase}/orders?status=ALL&q=${encodeURIComponent(order.order_no)}`);
  await expect(warehousePage.locator(`tr[data-order-no="${order.order_no}"]`)).toBeVisible();
  expect(await headActions(warehousePage)).toEqual(["엑셀로 내보내기"]);
  const warehouseOrders = await exportedRows(warehousePage, "주문");
  expect(warehouseOrders.rows[1]).toEqual(orderHeaders);
  expect(warehouseOrders.rows.slice(2)).toEqual([[order.order_no, external, "확정", null, product.sku, 3, 0, 0]]);
  const raw = (await readFile(await warehouseOrders.download.path())).toString("latin1");
  expect(raw).not.toContain("단가");

  // ---- SALES도 금액 열이 있다(4-G a: ADMIN · SALES) ----
  const salesPage = await pageAs("sales");
  await salesPage.goto(`${orgBase}/orders?q=${encodeURIComponent(order.order_no)}`);
  await expect(salesPage.locator(`tr[data-order-no="${order.order_no}"]`)).toBeVisible();
  const salesOrders = await exportedRows(salesPage, "주문");
  expect(salesOrders.rows[1]).toEqual([...orderHeaders, ...priceHeaders]);
});

test("내보내기가 실패하면 머리 아래 알림과 [다시 시도]가 나오고 필터는 그대로이며, 다시 시도하면 파일을 받는다", async ({ pageAs, idleProducts, apiAs }) => {
  const [product] = await idleProducts(1);
  const warehouse = await apiAs("warehouse");
  await stockUp(warehouse, [product], 5);
  const safety = (await warehouse.balanceOf(product.id)).safety_stock;
  const page = await pageAs("admin");
  await page.goto(`${orgBase}/inventory?sku=${encodeURIComponent(product.sku)}`);
  await expect(page.getByRole("button", { name: `${product.sku} 변경 이력` })).toBeVisible();

  let failing = true;
  await page.route("**/stock-balances/export/**", async (route) => {
    if (failing) await route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ code: "INTERNAL_ERROR", request_id: "req_e2e_export" }) });
    else await route.continue();
  });
  await exportButton(page).click();

  const alert = page.locator("[data-slot=export-alert]");
  await expect(alert).toContainText("내보내기에 실패했습니다");
  await expect(alert).toContainText("파일을 만들지 못했습니다. 잠시 뒤 다시 시도하세요.");
  await expect(alert).toContainText("req_e2e_export");
  await expect(alert).toBeFocused();
  await expect(page).toHaveURL(new RegExp(`sku=${encodeURIComponent(product.sku)}`));
  await expect(page.getByRole("button", { name: `${product.sku} 변경 이력` })).toBeVisible();

  failing = false;
  const [download] = await Promise.all([page.waitForEvent("download"), alert.getByRole("button", { name: "다시 시도" }).click()]);
  const rows = readXlsxRows(await readFile(await download.path()));
  expect(rows.slice(2)).toEqual([[product.sku, product.name, 5, 0, 5, safety]]);
  await expect(page.locator("[data-slot=export-alert]")).toHaveCount(0);
  await expect(exportButton(page)).toBeFocused();
});

test("390px: [엑셀로 내보내기]는 머리 아래 전폭 44px 버튼이고 받은 파일은 같다", async ({ pageAs, idleProducts, apiAs }) => {
  const [product] = await idleProducts(1);
  const warehouse = await apiAs("warehouse");
  await stockUp(warehouse, [product], 4);
  const safety = (await warehouse.balanceOf(product.id)).safety_stock;
  const page = await pageAs("sales");
  await page.setViewportSize(mobileViewport);

  await page.goto(`${orgBase}/inventory?sku=${encodeURIComponent(product.sku)}`);
  await expect(page.getByText(product.sku).first()).toBeVisible();
  const button = exportButton(page);
  const box = (await button.boundingBox())!;
  expect(box.height).toBeGreaterThanOrEqual(44);
  expect(box.width).toBeGreaterThan(300);
  await expectNoHorizontalScroll(page);
  const { rows } = await exportedRows(page, "재고");
  expect(rows.slice(2)).toEqual([[product.sku, product.name, 4, 0, 4, safety]]);

  await page.goto(`${orgBase}/orders`);
  await expect(page.getByRole("heading", { name: "주문" })).toBeVisible();
  const orders = exportButton(page);
  const ordersBox = (await orders.boundingBox())!;
  expect(ordersBox.height).toBeGreaterThanOrEqual(44);
  expect(ordersBox.width).toBeGreaterThan(300);
  await expectNoHorizontalScroll(page);
  // [주문 초안 작성](accent)이 위, [엑셀로 내보내기]가 아래다.
  const create = (await page.getByRole("link", { name: "주문 초안 작성" }).boundingBox())!;
  expect(create.y).toBeLessThan(ordersBox.y);
});
