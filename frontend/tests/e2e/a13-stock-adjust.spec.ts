import { expect, test } from "./fixtures";
import { confirmedOrder, stockUp } from "./helpers/data";
import { expectNoHorizontalScroll, expectStock, minus, mobileViewport, orgBase } from "./helpers/ui";

// 1.0 기능 3 (이슈 #64): 재고 조정. 이력 패널 머리의 [재고 조정] -> 실사 수량과 사유 -> 저장 -> 이력 맨 위의 조정 행과 바뀐 요약 숫자.
// 재고는 idleProducts로 받은 상품 하나만 쓰고, 끝나면 픽스처가 비운다.
// API 쪽(예약 아래 400, STOCK_CHANGED 409, 멱등 키, 조직 격리, 권한, 입고·출고·확정과의 경합)은 백엔드 테스트가 맡는다.

test("창고 담당이 실사 수량으로 재고를 조정하면 이력 맨 위에 조정 행이 생기고 요약 숫자가 바뀐다", async ({ pageAs, apiAs, idleProducts }) => {
  const [product] = await idleProducts(1);
  const [sales, warehouse] = [await apiAs("sales"), await apiAs("warehouse")];
  await stockUp(warehouse, [product], 20);
  await confirmedOrder(sales, [{ productId: product.id, quantity: 5 }]);

  const page = await pageAs("warehouse");
  await page.goto(`${orgBase}/inventory?sku=${encodeURIComponent(product.sku)}`);
  await page.getByRole("button", { name: `${product.sku} 변경 이력` }).click();
  const panel = page.getByRole("complementary", { name: "재고 변경 이력" });
  // 이력은 다른 실행이 남긴 줄을 더 가질 수 있으므로 줄 수가 아니라 맨 위 줄을 본다: 방금 확정한 예약이다.
  await expect(panel.getByRole("listitem").first()).toContainText("확정 예약");

  // ---- 대화상자: 포커스는 실사 수량 칸, 서버가 확인한 현재값이 위에 읽기 전용으로 있다 ----
  const adjust = panel.getByRole("button", { name: "재고 조정" });
  await adjust.click();
  const dialog = page.getByRole("dialog", { name: "재고 조정" });
  const counted = dialog.getByRole("textbox", { name: /^실사 수량/ });
  await expect(counted).toBeFocused();
  await expect(dialog).toContainText(product.sku);
  const current = dialog.locator("[data-slot=adjust-current]");
  await expect(current).toContainText("현재 실재고20");
  await expect(current).toContainText("예약5");

  // 입력하는 동안 차이 줄이 바뀐다. 차이는 부호와 숫자로 보인다.
  await counted.fill("14");
  await expect(dialog.locator("[data-slot=adjust-diff]")).toHaveText(`현재 실재고 20 → 실사 14, 차이 ${minus}6`);

  // 빈 사유로 저장하면 서버에 보내지 않고 문구가 보이며 포커스는 누른 버튼에 남는다.
  const save = dialog.getByRole("button", { name: "조정 저장" });
  await save.click();
  await expect(dialog.getByRole("alert").filter({ hasText: "사유를 고르세요" })).toBeVisible();
  await expect(save).toBeFocused();
  expect((await warehouse.balanceOf(product.id)).on_hand).toBe(20);

  // 예약(5)보다 적게는 맞출 수 없다: 칸 아래 문구와 그 SKU의 확정 주문 링크. 요청은 가지 않는다.
  await dialog.getByRole("radio", { name: "실사 차이" }).check();
  await counted.fill("3");
  await save.click();
  await expect(dialog.getByRole("alert").filter({ hasText: "확정 주문이 예약한 5개보다 적게 맞출 수 없습니다. 먼저 확정을 취소하거나 수량을 줄이세요." })).toBeVisible();
  const ordersLink = dialog.getByRole("link", { name: `${product.sku}의 확정 주문 보기` });
  await expect(ordersLink).toHaveAttribute("href", `${orgBase}/orders?status=CONFIRMED%2CPARTIALLY_SHIPPED&q=${encodeURIComponent(product.sku)}`);
  expect((await warehouse.balanceOf(product.id)).on_hand).toBe(20);

  // 고쳐서 저장한다: 메모와 함께.
  await counted.fill("14");
  await dialog.getByRole("textbox", { name: /^메모/ }).fill("3층 선반 실사");
  await save.click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText("재고를 조정했습니다")).toBeVisible();
  await expect(adjust).toBeFocused();

  // 이력 맨 위에 조정 행(사유와 부호 있는 수, 실재고만 바뀐다), 요약 숫자는 서버 값(판매 가능 14 - 5 = 9).
  const first = panel.getByRole("listitem").first();
  await expect(first).toContainText(new RegExp(`재고 조정 · 실사 차이\\s*실재고\\s*${minus}6\\s*예약\\s*0`));
  await expect(first).toContainText("메모: 3층 선반 실사");
  await expect(panel.getByRole("listitem").nth(1)).toContainText("확정 예약");
  const summary = panel.locator("[data-slot=history-summary]");
  await expect(summary).toHaveText("판매 가능9실재고14예약5");
  await expectStock(page, product, { onHand: 14, reserved: 5, available: 9 });

  const balance = await warehouse.balanceOf(product.id);
  expect([balance.on_hand, balance.reserved]).toEqual([14, 5]);
});

test("그사이 입고로 실재고가 바뀌면 409로 새 현재값을 보여 주고, 확인한 뒤 다시 저장하면 반영된다", async ({ pageAs, apiAs, idleProducts }) => {
  const [product] = await idleProducts(1);
  const warehouse = await apiAs("warehouse");
  await stockUp(warehouse, [product], 20);

  const page = await pageAs("warehouse");
  await page.goto(`${orgBase}/inventory?sku=${encodeURIComponent(product.sku)}`);
  await page.getByRole("button", { name: `${product.sku} 변경 이력` }).click();
  const panel = page.getByRole("complementary", { name: "재고 변경 이력" });
  await panel.getByRole("button", { name: "재고 조정" }).click();
  const dialog = page.getByRole("dialog", { name: "재고 조정" });
  await dialog.getByRole("textbox", { name: /^실사 수량/ }).fill("14");
  await dialog.getByRole("radio", { name: "파손·분실" }).check();

  // 다른 사용자가 먼저 입고했다.
  await warehouse.receive(product.id, 10);
  await dialog.getByRole("button", { name: "조정 저장" }).click();

  const warning = dialog.locator("[data-slot=stock-changed-alert]");
  await expect(warning).toBeVisible();
  await expect(warning).toContainText("그사이 수량이 바뀌었습니다");
  await expect(warning).toContainText("실재고가 20개에서 30개로 바뀌었습니다");
  await expect(warning).toBeFocused();
  await expect(dialog.locator("[data-slot=adjust-current]")).toContainText("현재 실재고30");
  await expect(dialog.locator("[data-slot=adjust-diff]")).toHaveText(`현재 실재고 30 → 실사 14, 차이 ${minus}16`);
  // 입력은 그대로다. 아직 아무것도 조정되지 않았다.
  await expect(dialog.getByRole("textbox", { name: /^실사 수량/ })).toHaveValue("14");
  await expect(dialog.getByRole("radio", { name: "파손·분실" })).toBeChecked();
  expect((await warehouse.balanceOf(product.id)).on_hand).toBe(30);

  await dialog.getByRole("button", { name: "조정 저장" }).click();
  await expect(dialog).toBeHidden();
  expect((await warehouse.balanceOf(product.id)).on_hand).toBe(14);
  await expect(panel.getByRole("listitem").first()).toContainText("재고 조정 · 파손·분실");
});

test("영업 담당에게는 [재고 조정]이 없고 서버도 403이다. 관리자는 조정할 수 있다", async ({ pageAs, apiAs, idleProducts }) => {
  const [product] = await idleProducts(1);
  const [sales, warehouse, admin] = [await apiAs("sales"), await apiAs("warehouse"), await apiAs("admin")];
  await stockUp(warehouse, [product], 8);

  const salesPage = await pageAs("sales");
  await salesPage.goto(`${orgBase}/inventory?sku=${encodeURIComponent(product.sku)}`);
  await salesPage.getByRole("button", { name: `${product.sku} 변경 이력` }).click();
  const panel = salesPage.getByRole("complementary", { name: "재고 변경 이력" });
  await expect(panel.getByRole("listitem").first()).toContainText("입고");
  await expect(panel.getByRole("button", { name: "재고 조정" })).toHaveCount(0);
  await expect(sales.adjust(product.id, { counted_quantity: 1, expected_on_hand: 8, reason: "COUNT_DIFF" })).rejects.toThrow(/403/);
  expect((await warehouse.balanceOf(product.id)).on_hand).toBe(8);

  const result = await admin.adjust(product.id, { counted_quantity: 9, expected_on_hand: 8, reason: "OPENING_STOCK" });
  expect(result.delta).toBe(1);
  expect((await warehouse.balanceOf(product.id)).on_hand).toBe(9);
});

test("390px: 재고 조정은 전체 화면 시트이고 가로 스크롤이 없다", async ({ pageAs, apiAs, idleProducts }) => {
  const [product] = await idleProducts(1);
  const warehouse = await apiAs("warehouse");
  await stockUp(warehouse, [product], 12);

  const page = await pageAs("warehouse");
  await page.setViewportSize(mobileViewport);
  await page.goto(`${orgBase}/inventory?sku=${encodeURIComponent(product.sku)}`);
  await page.getByRole("button", { name: `${product.sku} 변경 이력` }).click();
  const history = page.getByRole("dialog", { name: "재고 변경 이력" });
  const adjust = history.getByRole("button", { name: "재고 조정" });
  await adjust.click();
  const sheet = page.getByRole("dialog", { name: "재고 조정" });
  await expect(sheet.getByRole("textbox", { name: /^실사 수량/ })).toBeFocused();
  const box = (await sheet.boundingBox())!;
  expect(box.width).toBeGreaterThanOrEqual(389);
  expect(box.height).toBeGreaterThanOrEqual(843);
  await expectNoHorizontalScroll(page);

  await sheet.getByRole("textbox", { name: /^실사 수량/ }).fill("10");
  await sheet.getByRole("radio", { name: "실사 차이" }).check();
  await sheet.getByRole("button", { name: "조정 저장" }).click();
  await expect(sheet).toBeHidden();
  await expect(page.getByText("재고를 조정했습니다")).toBeVisible();
  await expect(adjust).toBeFocused();
  expect((await warehouse.balanceOf(product.id)).on_hand).toBe(10);
});
