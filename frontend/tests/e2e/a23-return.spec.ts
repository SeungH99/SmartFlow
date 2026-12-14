import { expect, test } from "./fixtures";
import { confirmedOrder, stockUp } from "./helpers/data";
import { desktopViewport, expectStock, mobileViewport, orgBase } from "./helpers/ui";

// 2.0 I-5 (이슈 #96): 출고 -> 반품 -> 재고 증가. 1440px(대화상자, 표)와 390px(전체 화면 시트, 카드)에서 같은 흐름을 본다.
//   A23  출고한 주문의 [반품 등록]: 수량, 사유, 메모를 넣고 등록 -> 알림 -> 반품 열과 기록 -> 재고 화면의 실재고와 판매 가능이 같이 는다(예약은 그대로)
//   A23b 가능 수량을 넘으면 서버로 보내지 않고, 다른 사람이 먼저 반품하면(409) 대화상자가 열린 채 가능 수량을 다시 읽는다
// 재고는 idleProducts로 받은 상품 둘만 쓰고 끝나면 남은 재고를 비운다(픽스처). 수량은 화면과 API 양쪽에서 읽는다.

const widths = [
  ["1440", desktopViewport],
  ["390", mobileViewport],
] as const;

for (const [label, viewport] of widths) {
  const narrow = viewport.width < 768;

  test(`A23 (${label}px): 출고 -> 반품 -> 재고 증가, 주문 상태는 그대로`, async ({ pageAs, apiAs, idleProducts }) => {
    const [first, second] = await idleProducts(2);
    const [sales, warehouse] = [await apiAs("sales"), await apiAs("warehouse")];
    await stockUp(warehouse, [first, second], 10);
    const order = await confirmedOrder(sales, [
      { productId: first.id, quantity: 6 },
      { productId: second.id, quantity: 4 },
    ]);
    const shipped = await warehouse.ship(order);
    expect(shipped.status).toBe("SHIPPED");
    // 출고 직후: 실재고 4와 6, 예약 0이라 판매 가능이 같다.
    expect(await warehouse.balanceOf(first.id)).toMatchObject({ on_hand: 4, reserved: 0, available: 4 });

    const page = await pageAs("warehouse");
    await page.setViewportSize(viewport);
    await expectStock(page, first, { onHand: 4, reserved: 0, available: 4 });
    await page.goto(`${orgBase}/orders/${order.id}`);
    await expect(page.getByRole("heading", { level: 1, name: `주문 ${order.order_no} 출고 완료` })).toBeVisible();

    // ---- 1. 반품 대화상자: 열면 포커스는 [돌아가기], 수량은 0, 사유는 고르지 않은 채다 ----
    await page.getByRole("button", { name: "반품 등록", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "반품 등록" });
    await expect(dialog.getByRole("button", { name: "돌아가기" })).toBeFocused();
    await expect(dialog).toContainText(order.order_no);
    const firstBox = dialog.getByRole("textbox", { name: `${first.sku} 반품 수량` });
    const secondBox = dialog.getByRole("textbox", { name: `${second.sku} 반품 수량` });
    await expect(firstBox).toHaveValue("0");
    await expect(secondBox).toHaveValue("0");
    await expect(dialog.locator("[data-slot=return-summary]")).toContainText("재고 +0개 · 품목 0개");
    if (narrow) await expect(dialog).toContainText(`출고 6 · 가능 6`);

    // 합계가 0이면 보내지 않고 첫 칸으로 포커스가 간다.
    await dialog.getByRole("radio", { name: "불량·파손" }).check();
    await dialog.getByRole("button", { name: "반품 등록", exact: true }).click();
    await expect(dialog.locator("[data-slot=return-need-one]")).toContainText("반품할 수량을 입력하세요");
    await expect(firstBox).toBeFocused();

    // 가능 수량을 넘으면 칸 아래 오류이고 아무것도 보내지 않는다.
    await firstBox.fill("7");
    await dialog.getByRole("button", { name: "반품 등록", exact: true }).click();
    await expect(dialog).toContainText("반품 가능 6개 이하로 입력하세요");
    expect((await warehouse.order(order.id)).returns).toHaveLength(0);

    // ---- 2. 첫 상품 3개를 불량·파손으로 반품한다 ----
    await firstBox.fill("3");
    await dialog.getByRole("textbox", { name: /메모/ }).fill("포장이 뜯긴 채로 도착");
    await expect(dialog.locator("[data-slot=return-summary]")).toContainText("재고 +3개 · 품목 1개");
    await dialog.getByRole("button", { name: "반품 등록", exact: true }).click();

    // 알림: 서버가 돌려준 반품 번호와 수량. 주문 상태는 그대로 「출고 완료」다.
    await expect(dialog).toHaveCount(0);
    const alert = page.locator("[data-slot=return-success-alert]");
    await expect(alert).toContainText(/재고 \+3개, 반품 RT-\d{4}-\d+를 등록했습니다/);
    await expect(alert).toContainText(`${first.sku} 3개가 실재고와 판매 가능에 더해졌습니다. 주문 상태는 그대로 출고 완료입니다.`);
    await expect(alert).toBeFocused();
    await expect(page.getByRole("heading", { level: 1, name: `주문 ${order.order_no} 출고 완료` })).toBeVisible();

    // 품목 표의 반품 열(1440)이나 카드의 「반품 3」(390), 기록 목록의 반품 한 줄과 사유.
    if (narrow) {
      const cards = page.getByRole("list", { name: "품목 목록" }).getByRole("listitem");
      await expect(cards.nth(0)).toContainText("수량 6 · 출고 6 · 반품 3");
      await expect(cards.nth(1)).toContainText("수량 4 · 출고 4 · 반품 -");
    } else {
      const lines = page.locator("[data-slot=order-lines]");
      await expect(lines.getByRole("columnheader", { name: "반품" })).toBeVisible();
      await expect(lines.getByRole("row", { name: new RegExp(`${first.sku}.* 6 6 3 `) })).toBeVisible();
    }
    const records = page.locator("[data-slot=order-records]");
    await expect(records.getByRole("heading", { name: "출고·반품 기록 2건" })).toBeVisible();
    await expect(records).toContainText(/반품\s*RT-\d{4}-\d+/);
    await expect(records).toContainText(`${first.sku} 3 · 불량·파손`);
    // 반품 가능 수량이 남아 있으니 버튼이 계속 보인다.
    await expect(page.getByRole("button", { name: "반품 등록", exact: true })).toBeVisible();

    // ---- 3. 서버의 값: 실재고만 3 늘었고 예약은 그대로, 주문 상태도 그대로 ----
    const after = await warehouse.order(order.id);
    expect(after.status).toBe("SHIPPED");
    expect(after.version).toBe(shipped.version + 1);
    expect(after.lines.map((line) => line.returned_quantity)).toEqual([3, 0]);
    expect(after.returns).toHaveLength(1);
    expect(after.returns[0]).toMatchObject({ reason: "DEFECT_DAMAGE", note: "포장이 뜯긴 채로 도착" });
    expect(after.returns[0].return_no).toMatch(/^RT-\d{4}-\d{6}$/);
    expect(await warehouse.balanceOf(first.id)).toMatchObject({ on_hand: 7, reserved: 0, available: 7 });
    expect(await warehouse.balanceOf(second.id)).toMatchObject({ on_hand: 6, reserved: 0, available: 6 });
    const movements = await warehouse.movementsOfOrder(order.id);
    const returns = movements.filter((movement) => movement.type === "RETURN");
    expect(returns.map((movement) => [movement.product.sku, movement.on_hand_delta, movement.reserved_delta])).toEqual([[first.sku, 3, 0]]);

    // 재고 화면: 판매 가능과 실재고가 같이 늘었다.
    await expectStock(page, first, { onHand: 7, reserved: 0, available: 7 });

    // ---- 4. 남은 수량을 모두 반품하면 [반품 등록]이 사라진다 ----
    await warehouse.returnOrder(after, "CHANGE_OF_MIND", [
      { lineId: after.lines[0].id, quantity: 3 },
      { lineId: after.lines[1].id, quantity: 4 },
    ]);
    await page.goto(`${orgBase}/orders/${order.id}`);
    await expect(page.getByRole("heading", { level: 1, name: `주문 ${order.order_no} 출고 완료` })).toBeVisible();
    await expect(page.getByRole("button", { name: "반품 등록", exact: true })).toHaveCount(0);
    await expect(page.locator("[data-slot=order-records]").getByRole("heading", { name: "출고·반품 기록 3건" })).toBeVisible();
    expect(await warehouse.balanceOf(first.id)).toMatchObject({ on_hand: 10, reserved: 0 });
    expect(await warehouse.balanceOf(second.id)).toMatchObject({ on_hand: 10, reserved: 0 });
  });

  test(`A23b (${label}px): 다른 사람이 먼저 반품하면 대화상자가 열린 채 가능 수량을 다시 읽는다`, async ({ pageAs, apiAs, idleProducts }) => {
    const [first] = await idleProducts(1);
    const [sales, warehouse] = [await apiAs("sales"), await apiAs("warehouse")];
    await stockUp(warehouse, [first], 10);
    const order = await warehouse.ship(await confirmedOrder(sales, [{ productId: first.id, quantity: 8 }]));
    const page = await pageAs("warehouse");
    await page.setViewportSize(viewport);
    await page.goto(`${orgBase}/orders/${order.id}`);
    await expect(page.getByRole("heading", { level: 1, name: `주문 ${order.order_no} 출고 완료` })).toBeVisible();

    await page.getByRole("button", { name: "반품 등록", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "반품 등록" });
    const box = dialog.getByRole("textbox", { name: `${first.sku} 반품 수량` });
    await box.fill("8");
    await dialog.getByRole("radio", { name: "고객 변심" }).check();
    // 그 사이 다른 사람이 5개를 먼저 반품했다.
    await warehouse.returnOrder(order, "WRONG_DELIVERY", [{ lineId: order.lines[0].id, quantity: 5 }]);
    await dialog.getByRole("button", { name: "반품 등록", exact: true }).click();

    // 대화상자는 그대로이고 알림이 무엇이 바뀌었는지 말한다. 입력은 그대로이고 칸이 새 가능 수량을 넘는다고 알린다.
    const notice = dialog.locator("[data-slot=return-quantity-conflict]");
    await expect(notice).toContainText("반품 가능 수량이 줄었습니다");
    await expect(notice).toContainText(`다른 사람이 방금 ${first.sku} 5개를 먼저 반품했습니다. 가능 수량을 최신 값으로 다시 읽었습니다.`);
    await expect(box).toHaveValue("8");
    await expect(dialog).toContainText("반품 가능 3개 이하로 입력하세요");
    expect((await warehouse.order(order.id)).returns).toHaveLength(1);

    // 고쳐서 다시 보내면 된다(대화상자가 읽은 새 version으로).
    await box.fill("3");
    await dialog.getByRole("button", { name: "반품 등록", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page.locator("[data-slot=return-success-alert]")).toContainText("재고 +3개");
    const done = await warehouse.order(order.id);
    expect(done.lines[0].returned_quantity).toBe(8);
    expect(done.returns).toHaveLength(2);
    expect(await warehouse.balanceOf(first.id)).toMatchObject({ on_hand: 10, reserved: 0 });
  });
}
