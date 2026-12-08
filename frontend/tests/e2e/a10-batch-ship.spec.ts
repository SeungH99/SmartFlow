import { expect, test } from "./fixtures";
import { confirmedOrder, stockUp } from "./helpers/data";
import { desktopViewport, focusedName, mobileViewport, orgBase, tabTo } from "./helpers/ui";

// A10 브라우저 부분(MVP Test Plan): 일괄 출고(T6).
//   768px 이상 확정 필터에서만 선택 열, 20건 넘는 선택 막음, 성공 뒤 목록 다시 읽기와 선택 해제,
//   409 뒤 남은 확정 주문 선택 유지와 알림 포커스, 키보드만으로 선택부터 기록까지.
// 각 테스트는 idleProducts로 받은 상품에 입고하고 주문을 만든다. 끝나면 남은 예약과 재고는 픽스처가 비운다.
// API 쪽 A10(한 요청의 원자성, 21건과 중복 id 400, 403/404, 같은 키 재시도)은 백엔드 테스트가 맡는다.

const confirmedList = `${orgBase}/orders?status=CONFIRMED`;

test("A10: 1440 확정 필터에서 키보드만으로 3건을 골라 출고하면 성공 알림과 선택 해제, 목록 다시 읽기가 된다", async ({
  pageAs,
  apiAs,
  idleProducts,
}) => {
  const products = await idleProducts(3);
  const [sales, warehouse] = [await apiAs("sales"), await apiAs("warehouse")];
  await stockUp(warehouse, products, 5);
  // 주문마다 상품 하나, 수량 2: 합계는 3건 · 품목 3개 · 총 6개.
  const orders = [];
  for (const product of products) orders.push(await confirmedOrder(sales, [{ productId: product.id, quantity: 2 }]));

  const page = await pageAs("warehouse");
  await page.setViewportSize(desktopViewport);
  await page.goto(confirmedList);
  // 화면에 들어오면 포커스는 제목에 있다. 여기서부터 Tab과 키만 쓴다.
  await expect(page.locator("#page-title")).toBeFocused();
  for (const order of orders) await expect(page.getByRole("checkbox", { name: `${order.order_no} 선택` })).toBeVisible();
  await expect(page.getByRole("region", { name: "선택한 주문" })).toHaveCount(0);

  // Tab으로 훑으며 내 주문 세 건의 체크박스에서 Space를 누른다.
  const wanted = new Set(orders.map((order) => `${order.order_no} 선택`));
  const checked = new Set<string>();
  for (let step = 0; step < 150 && checked.size < wanted.size; step += 1) {
    await page.keyboard.press("Tab");
    const name = await focusedName(page);
    if (wanted.has(name) && !checked.has(name)) {
      await page.keyboard.press("Space");
      checked.add(name);
    }
  }
  expect(checked.size, "Tab만으로 세 체크박스에 닿아야 한다").toBe(3);
  for (const order of orders) await expect(page.getByRole("checkbox", { name: `${order.order_no} 선택` })).toBeChecked();
  const bar = page.getByRole("region", { name: "선택한 주문" });
  await expect(bar).toContainText("3건 선택 · 품목 3개 · 총 6개");

  // 선택 바는 표 위에 있으므로 Shift+Tab으로 [선택 주문 출고]에 가서 Enter로 연다.
  await tabTo(page, /^선택 주문 출고/, { back: true });
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog", { name: "주문 3건 전체 출고" });
  await expect(dialog).toContainText("품목 3개 · 총 6개");
  // 열 때마다 주문을 다시 읽는다: 읽기가 끝나야 확인 버튼이 켜진다.
  await expect(dialog.getByRole("button", { name: "3건 출고 기록" })).toBeEnabled();
  for (const order of orders) await expect(dialog.getByRole("row", { name: new RegExp(order.order_no) })).toBeVisible();
  await tabTo(page, /^3건 출고 기록/);
  await page.keyboard.press("Enter");

  // 성공: 알림, 선택 해제, 포커스는 제목, 출고한 주문은 확정 목록에서 사라진다.
  await expect(page.getByText("주문 3건의 전체 출고를 기록했습니다")).toBeVisible();
  await expect(page.getByText("품목 3개의 실재고와 예약을 차감했습니다.")).toBeVisible();
  await expect(page.locator("#page-title")).toBeFocused();
  await expect(bar).toHaveCount(0);
  for (const order of orders) await expect(page.getByRole("link", { name: order.order_no })).toHaveCount(0);

  // 화면 밖 확인: 세 주문 모두 출고, 상품마다 실재고 5에서 2가 줄고 예약 0, 주문마다 SHIP 이력이 한 줄.
  const api = await apiAs("admin");
  for (const [index, order] of orders.entries()) {
    expect((await api.order(order.id)).status).toBe("SHIPPED");
    const ledger = await api.movementsOfOrder(order.id);
    expect(ledger.filter((movement) => movement.type === "SHIP")).toHaveLength(1);
    const balance = await api.balanceOf(products[index].id);
    expect([balance.on_hand, balance.reserved]).toEqual([3, 0]);
  }
});

test("A10: 선택해서 확인한 뒤 주문 하나가 먼저 출고되면 409, 남은 확정 주문 선택은 유지되고 알림이 포커스를 받는다", async ({
  pageAs,
  apiAs,
  idleProducts,
}) => {
  const products = await idleProducts(3);
  const [sales, warehouse] = [await apiAs("sales"), await apiAs("warehouse")];
  await stockUp(warehouse, products, 5);
  const orders = [];
  for (const product of products) orders.push(await confirmedOrder(sales, [{ productId: product.id, quantity: 2 }]));

  const page = await pageAs("warehouse");
  await page.setViewportSize(desktopViewport);
  await page.goto(confirmedList);
  for (const order of orders) await page.getByRole("checkbox", { name: `${order.order_no} 선택` }).check();
  await page.getByRole("button", { name: "선택 주문 출고" }).click();
  const dialog = page.getByRole("dialog", { name: "주문 3건 전체 출고" });
  const confirmButton = dialog.getByRole("button", { name: "3건 출고 기록" });
  // 대화상자가 세 주문의 버전을 읽어 온 뒤(버튼이 켜진 뒤) 다른 곳에서 가운데 주문이 먼저 출고된다.
  await expect(confirmButton).toBeEnabled();
  await warehouse.ship(orders[1]);
  await confirmButton.click();

  // 409: 알림이 포커스를 받고, 먼저 출고된 주문을 이름으로 알리며, 아무 주문도 출고하지 않았다고 밝힌다.
  const alert = page.locator("[data-slot=batch-conflict-alert]");
  await expect(alert).toBeVisible();
  await expect(alert).toContainText("출고하지 못했습니다");
  await expect(alert).toContainText(orders[1].order_no);
  await expect(alert).toContainText("이미 출고 완료라 아무 주문도 출고하지 않았습니다");
  await expect(alert).toContainText("남은 2건은 선택된 채입니다");
  await expect(alert).toBeFocused();

  // 목록을 다시 읽었다: 출고된 주문은 사라지고 남은 확정 주문 둘은 선택된 채다.
  await expect(page.getByRole("link", { name: orders[1].order_no })).toHaveCount(0);
  await expect(page.getByRole("checkbox", { name: `${orders[0].order_no} 선택` })).toBeChecked();
  await expect(page.getByRole("checkbox", { name: `${orders[2].order_no} 선택` })).toBeChecked();
  await expect(page.getByRole("region", { name: "선택한 주문" })).toContainText("2건 선택 · 품목 2개 · 총 4개");

  // 화면 밖: 남은 둘은 확정 그대로, 예약도 그대로이고 SHIP 이력이 없다(아무것도 바뀌지 않았다).
  const api = await apiAs("admin");
  for (const index of [0, 2]) {
    expect((await api.order(orders[index].id)).status).toBe("CONFIRMED");
    expect((await api.movementsOfOrder(orders[index].id)).map((movement) => movement.type)).toEqual(["RESERVE"]);
    const balance = await api.balanceOf(products[index].id);
    expect([balance.on_hand, balance.reserved]).toEqual([5, 2]);
  }

  // 남은 선택으로 이어서 출고할 수 있다.
  await page.getByRole("button", { name: "선택 주문 출고" }).click();
  const retry = page.getByRole("dialog", { name: "주문 2건 전체 출고" });
  await expect(retry.getByRole("button", { name: "2건 출고 기록" })).toBeEnabled();
  await retry.getByRole("button", { name: "2건 출고 기록" }).click();
  await expect(page.getByText("주문 2건의 전체 출고를 기록했습니다")).toBeVisible();
  for (const order of orders) expect((await api.order(order.id)).status).toBe("SHIPPED");
});

test("A10: 390px에는 선택 열과 선택 바가 없고 좁아지면 선택이 지워진다", async ({ pageAs, apiAs, idleProducts }) => {
  const [product] = await idleProducts(1);
  const [sales, warehouse] = [await apiAs("sales"), await apiAs("warehouse")];
  await stockUp(warehouse, [product], 3);
  const order = await confirmedOrder(sales, [{ productId: product.id, quantity: 1 }]);

  const page = await pageAs("warehouse");
  await page.setViewportSize(mobileViewport);
  await page.goto(confirmedList);
  await expect(page.getByRole("link", { name: order.order_no })).toBeVisible();
  await expect(page.getByRole("checkbox")).toHaveCount(0);
  await expect(page.getByRole("region", { name: "선택한 주문" })).toHaveCount(0);

  // 1440에서 고른 뒤 창을 390으로 좁히면 선택 UI가 사라지고, 다시 넓혀도 선택은 남아 있지 않다.
  await page.setViewportSize(desktopViewport);
  const box = page.getByRole("checkbox", { name: `${order.order_no} 선택` });
  await box.check();
  await expect(page.getByRole("region", { name: "선택한 주문" })).toContainText("1건 선택");
  await page.setViewportSize(mobileViewport);
  await expect(page.getByRole("checkbox")).toHaveCount(0);
  await expect(page.getByRole("region", { name: "선택한 주문" })).toHaveCount(0);
  await page.setViewportSize(desktopViewport);
  await expect(box).not.toBeChecked();
  await expect(page.getByRole("region", { name: "선택한 주문" })).toHaveCount(0);
});

test("A10: 영업 담당에게는 선택 UI가 없고, 확정 필터가 아닌 목록에도 없다(관리자는 확정 필터에서 보인다)", async ({
  pageAs,
  apiAs,
  idleProducts,
}) => {
  const [product] = await idleProducts(1);
  const [sales, warehouse] = [await apiAs("sales"), await apiAs("warehouse")];
  await stockUp(warehouse, [product], 3);
  const order = await confirmedOrder(sales, [{ productId: product.id, quantity: 1 }]);
  const row = (page: import("@playwright/test").Page) => page.getByRole("link", { name: order.order_no });

  const salesPage = await pageAs("sales");
  await salesPage.goto(confirmedList);
  await expect(row(salesPage)).toBeVisible();
  await expect(salesPage.getByRole("checkbox")).toHaveCount(0);
  await expect(salesPage.getByRole("button", { name: "선택 주문 출고" })).toHaveCount(0);

  // 창고 담당도 확정이 아닌 필터(전체)에서는 선택 열이 없다.
  const warehousePage = await pageAs("warehouse");
  await warehousePage.goto(`${orgBase}/orders?status=ALL`);
  await expect(row(warehousePage)).toBeVisible();
  await expect(warehousePage.getByRole("checkbox")).toHaveCount(0);

  // 양성 대조: 관리자는 확정 필터에서 선택할 수 있다(위 단언이 선택자 탓에 통과한 것이 아님을 보인다).
  const adminPage = await pageAs("admin");
  await adminPage.goto(confirmedList);
  await expect(adminPage.getByRole("checkbox", { name: `${order.order_no} 선택` })).toBeVisible();
});

test("A10: 한 번에 20건까지만 고를 수 있고 21번째와 전체 선택은 안내가 뜬다", async ({ pageAs, apiAs, idleProducts }) => {
  const [product] = await idleProducts(1);
  const [sales, warehouse] = [await apiAs("sales"), await apiAs("warehouse")];
  await stockUp(warehouse, [product], 25);
  const orders = [];
  for (let index = 0; index < 21; index += 1) orders.push(await confirmedOrder(sales, [{ productId: product.id, quantity: 1 }]));
  const own = new Set(orders.map((order) => `${order.order_no} 선택`));

  const page = await pageAs("warehouse");
  await page.setViewportSize(desktopViewport);
  await page.goto(confirmedList);
  await expect(page.getByRole("checkbox", { name: `${orders[20].order_no} 선택` })).toBeVisible();

  // 머리 체크박스는 이 페이지의 확정 주문을 앞에서부터 20건까지 고르고 안내한다.
  await page.getByRole("checkbox", { name: "이 페이지의 확정 주문 모두 선택" }).click();
  await expect(page.getByText("한 번에 20건까지 출고할 수 있습니다").first()).toBeVisible();
  const bar = page.getByRole("region", { name: "선택한 주문" });
  await expect(bar).toContainText("20건 선택");

  // 고르지 않은 하나를 더 누르면 선택되지 않고 20건 그대로다(안내가 다시 뜬다).
  let leftover: string | null = null;
  for (const name of own) {
    if (!(await page.getByRole("checkbox", { name }).isChecked())) leftover = name;
  }
  expect(leftover, "내 주문 21건 중 하나는 선택되지 않은 채여야 한다").not.toBeNull();
  await page.getByRole("checkbox", { name: leftover! }).check({ force: true }).catch(() => undefined);
  await expect(page.getByRole("checkbox", { name: leftover! })).not.toBeChecked();
  await expect(bar).toContainText("20건 선택");
});
