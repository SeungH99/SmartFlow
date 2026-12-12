import { expect, test } from "./fixtures";
import { confirmedOrder, stockUp } from "./helpers/data";
import { desktopViewport, mobileViewport, orgBase } from "./helpers/ui";

// 2.0 I-4 (이슈 #95): 부분 출고, 잔량 출고, 잔량 취소. 1440px(대화상자, 표)와 390px(전체 화면 시트, 두 줄 카드)에서 같은 흐름을 본다.
//   A22  일부 수량 출고 -> 상태 「일부 출고」 -> 상태 필터 -> 남은 수량 출고 -> 상태 「출고 완료」
//   A22b 일부 출고 -> 잔량 취소 -> 상태 「종결」, 남은 예약만 풀린다
// 재고는 idleProducts로 받은 상품 둘만 쓰고 끝나면 입고한 수량만 남는다(픽스처가 비운다). 수량은 화면과 API 양쪽에서 읽는다.

const widths = [
  ["1440", desktopViewport],
  ["390", mobileViewport],
] as const;

for (const [label, viewport] of widths) {
  const narrow = viewport.width < 768;

  test(`A22 (${label}px): 일부 수량 출고 -> 일부 출고 -> 남은 수량 출고 -> 출고 완료`, async ({ pageAs, apiAs, idleProducts }) => {
    const [first, second] = await idleProducts(2);
    const [sales, warehouse] = [await apiAs("sales"), await apiAs("warehouse")];
    await stockUp(warehouse, [first, second], 10);
    // 주문: 첫 상품 6개, 둘째 상품 4개. 확정하면 둘 다 예약된다.
    const order = await confirmedOrder(sales, [
      { productId: first.id, quantity: 6 },
      { productId: second.id, quantity: 4 },
    ]);

    const page = await pageAs("warehouse");
    await page.setViewportSize(viewport);
    await page.goto(`${orgBase}/orders/${order.id}`);
    await expect(page.getByRole("heading", { level: 1, name: `주문 ${order.order_no} 확정` })).toBeVisible();

    // ---- 1. 일부만 출고한다: 첫 상품 2개, 둘째 상품은 이번에 내보내지 않는다 ----
    await page.getByRole("button", { name: "출고", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "주문 출고" });
    await expect(dialog).toContainText(`${order.order_no} · 품목 2개`);
    await expect(dialog.getByRole("textbox", { name: `${first.sku} 출고 수량` })).toHaveValue("6");
    await expect(dialog.getByRole("textbox", { name: `${second.sku} 출고 수량` })).toHaveValue("4");
    await expect(dialog.locator("[data-slot=ship-summary]")).toHaveText("출고 합계 10개 · 남은 수량이 없어 이 주문은 출고 완료가 됩니다.");
    await dialog.getByRole("textbox", { name: `${first.sku} 출고 수량` }).fill("2");
    await dialog.getByRole("textbox", { name: `${second.sku} 출고 수량` }).fill("0");
    await expect(dialog.locator("[data-slot=ship-summary]")).toHaveText("출고 합계 2개 · 나머지 8개는 예약이 유지됩니다.");
    await dialog.getByRole("button", { name: "출고", exact: true }).click();

    // 알림과 상태: 일부 출고. 나머지 예약은 그대로다.
    await expect(page.getByRole("heading", { level: 1, name: `주문 ${order.order_no} 일부 출고` })).toBeVisible();
    await expect(page.locator("[data-slot=ship-success-alert]")).toContainText("2개를 출고했습니다");
    await expect(page.locator("[data-slot=ship-success-alert]")).toContainText("나머지 8개는 예약이 유지됩니다.");
    await expect(page.locator("[data-slot=order-state-line]")).toContainText("첫 출고");
    const afterFirst = await warehouse.order(order.id);
    expect(afterFirst.status).toBe("PARTIALLY_SHIPPED");
    expect(afterFirst.lines.map((line) => line.shipped_quantity)).toEqual([2, 0]);
    expect(await warehouse.balanceOf(first.id)).toMatchObject({ on_hand: 8, reserved: 4 });
    expect(await warehouse.balanceOf(second.id)).toMatchObject({ on_hand: 10, reserved: 4 });

    // 화면: 출고 열(1440)이나 두 줄 카드(390), 출고 기록 한 줄, 주 동작은 [남은 수량 출고]이고 보조가 [잔량 취소]다.
    if (narrow) {
      const cards = page.getByRole("list", { name: "품목 목록" }).getByRole("listitem");
      await expect(cards.nth(0)).toContainText("수량 6 · 출고 2");
      await expect(cards.nth(1)).toContainText("수량 4 · 출고 -");
    } else {
      const lines = page.locator("[data-slot=order-lines]");
      await expect(lines.getByRole("columnheader", { name: "출고" })).toBeVisible();
      await expect(lines.getByRole("row", { name: new RegExp(`${first.sku}.* 6 2 `) })).toBeVisible();
    }
    const records = page.locator("[data-slot=order-records]");
    await expect(records.getByRole("heading", { name: "출고·반품 기록 1건" })).toBeVisible();
    await expect(records).toContainText(/출고\s*SH-\d{4}-\d+/);
    await expect(page.getByRole("button", { name: "남은 수량 출고" })).toBeVisible();
    await expect(page.getByRole("button", { name: "잔량 취소" })).toBeVisible();

    // ---- 2. 상태 필터: 「일부 출고」와 「출고 대기」에는 있고 「확정」에는 없다 ----
    await page.goto(`${orgBase}/orders?q=${order.order_no}`);
    const orderLink = page.getByRole("link", { name: order.order_no });
    await expect(orderLink).toBeVisible();
    await expect(page.getByRole("heading", { level: 1, name: "주문" })).toBeVisible();
    if (narrow) await page.getByRole("combobox", { name: "주문 상태" }).selectOption({ label: "일부 출고" });
    else await page.getByRole("radio", { name: "일부 출고" }).click();
    await expect(page).toHaveURL(/status=PARTIALLY_SHIPPED/);
    await expect(orderLink).toBeVisible();
    if (narrow) await page.getByRole("combobox", { name: "주문 상태" }).selectOption({ label: "출고 대기" });
    else await page.getByRole("radio", { name: "출고 대기" }).click();
    await expect(page).toHaveURL(/status=CONFIRMED%2CPARTIALLY_SHIPPED/);
    await expect(orderLink).toBeVisible();
    if (narrow) await page.getByRole("combobox", { name: "주문 상태" }).selectOption({ label: "확정" });
    else await page.getByRole("radio", { name: "확정", exact: true }).click();
    await expect(page).toHaveURL(/status=CONFIRMED(&|$)/);
    await expect(page.getByText("조건에 맞는 주문이 없습니다")).toBeVisible();
    await expect(orderLink).toHaveCount(0);

    // ---- 3. 남은 수량을 출고한다: 기본값이 잔량 전부(4와 4)다 ----
    await page.goto(`${orgBase}/orders/${order.id}`);
    await page.getByRole("button", { name: "남은 수량 출고" }).click();
    const rest = page.getByRole("dialog", { name: "주문 출고" });
    await expect(rest).toContainText(`${order.order_no} · 남은 수량 8개`);
    await expect(rest.getByRole("textbox", { name: `${first.sku} 출고 수량` })).toHaveValue("4");
    await expect(rest.getByRole("textbox", { name: `${second.sku} 출고 수량` })).toHaveValue("4");
    await expect(rest.locator("[data-slot=ship-summary]")).toHaveText("출고 합계 8개 · 남은 수량이 없어 이 주문은 출고 완료가 됩니다.");
    await rest.getByRole("button", { name: "출고", exact: true }).click();

    await expect(page.getByRole("heading", { level: 1, name: `주문 ${order.order_no} 출고 완료` })).toBeVisible();
    await expect(page.locator("[data-slot=ship-success-alert]")).toContainText("남은 수량을 출고했습니다");
    await expect(page.locator("[data-slot=ship-success-alert]")).toContainText(`이번에 ${first.sku} 4개 · ${second.sku} 4개를 출고했습니다.`);
    await expect(page.getByRole("link", { name: "출고 대기 주문 목록으로" })).toBeVisible();
    await expect(records.getByRole("heading", { name: "출고·반품 기록 2건" })).toBeVisible();
    await expect(page.getByRole("button", { name: "출고", exact: true })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "남은 수량 출고" })).toHaveCount(0);
    const done = await warehouse.order(order.id);
    expect(done.status).toBe("SHIPPED");
    expect(done.lines.map((line) => line.shipped_quantity)).toEqual([6, 4]);
    expect(done.shipments).toHaveLength(2);
    expect(await warehouse.balanceOf(first.id)).toMatchObject({ on_hand: 4, reserved: 0 });
    expect(await warehouse.balanceOf(second.id)).toMatchObject({ on_hand: 6, reserved: 0 });
  });

  test(`A22b (${label}px): 일부 출고 뒤 잔량 취소로 남은 예약만 풀리고 주문이 종결된다`, async ({ pageAs, apiAs, idleProducts }) => {
    const [first, second] = await idleProducts(2);
    const [sales, warehouse] = [await apiAs("sales"), await apiAs("warehouse")];
    await stockUp(warehouse, [first, second], 10);
    const order = await confirmedOrder(sales, [
      { productId: first.id, quantity: 5 },
      { productId: second.id, quantity: 3 },
    ]);
    // 첫 상품은 전량, 둘째 상품은 1개만 출고했다(남은 2개의 예약이 있다).
    const partial = await warehouse.shipPartial(order, [
      { lineId: order.lines[0].id, quantity: 5 },
      { lineId: order.lines[1].id, quantity: 1 },
    ]);
    expect(partial.status).toBe("PARTIALLY_SHIPPED");
    expect(await warehouse.balanceOf(second.id)).toMatchObject({ on_hand: 9, reserved: 2 });

    const page = await pageAs("warehouse");
    await page.setViewportSize(viewport);
    await page.goto(`${orgBase}/orders/${order.id}`);
    await expect(page.getByRole("heading", { level: 1, name: `주문 ${order.order_no} 일부 출고` })).toBeVisible();
    await page.getByRole("button", { name: "잔량 취소" }).click();
    const dialog = page.getByRole("dialog", { name: "남은 수량 취소" });
    await expect(dialog.getByRole("button", { name: "돌아가기" })).toBeFocused();
    await expect(dialog).toContainText(`${order.order_no} · 풀릴 예약 2개`);
    // 이미 다 나간 첫 상품은 풀릴 예약에 없다.
    await expect(dialog).toContainText(second.sku);
    await expect(dialog).not.toContainText(first.sku);
    await dialog.getByRole("textbox", { name: /사유 메모/ }).fill("거래처가 남은 수량을 취소함");
    await dialog.getByRole("button", { name: "잔량 취소" }).click();

    await expect(page.getByRole("heading", { level: 1, name: `주문 ${order.order_no} 종결` })).toBeVisible();
    await expect(page.locator("[data-slot=close-success-alert]")).toContainText(`남은 예약(${second.sku} 2개)을 풀었습니다. 이 주문은 더 출고하지 않습니다.`);
    // 종결: 더 할 동작이 없고 기록에 「잔량 취소」 줄이 출고 줄 위에 생긴다.
    await expect(page.getByRole("button", { name: "출고", exact: true })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "남은 수량 출고" })).toHaveCount(0);
    const rows = page.locator("[data-slot=order-records]").locator("[data-record]");
    await expect(rows).toHaveCount(2);
    await expect(rows.nth(0)).toContainText("잔량 취소");
    await expect(rows.nth(0)).toContainText("거래처가 남은 수량을 취소함");
    await expect(rows.nth(1)).toContainText("출고");

    const closed = await warehouse.order(order.id);
    expect(closed.status).toBe("CLOSED");
    expect(closed.close_note).toBe("거래처가 남은 수량을 취소함");
    expect(closed.lines.map((line) => line.shipped_quantity)).toEqual([5, 1]);
    // 예약은 모두 풀렸고 실재고는 나간 만큼만 줄었다. RELEASE는 잔량이 있는 둘째 상품에만 있다.
    expect(await warehouse.balanceOf(first.id)).toMatchObject({ on_hand: 5, reserved: 0 });
    expect(await warehouse.balanceOf(second.id)).toMatchObject({ on_hand: 9, reserved: 0 });
    const movements = await warehouse.movementsOfOrder(order.id);
    expect(movements.filter((movement) => movement.type === "RELEASE").map((movement) => movement.product.id)).toEqual([second.id]);
  });
}
