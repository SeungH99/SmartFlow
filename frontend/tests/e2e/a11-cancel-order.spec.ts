import { expect, test } from "./fixtures";
import { confirmedOrder, orderNoIn, stockUp } from "./helpers/data";
import { expectStock, minus, orgBase } from "./helpers/ui";

// 1.0 기능 1 (이슈 #62): 확정 -> 확정 취소 -> 판매 가능 복구 -> 다시 작성 -> 초안 삭제.
// 재고는 idleProducts로 받은 상품 하나만 쓰고, 끝나면 입고한 수량만 남는다(픽스처가 비운다).
// API 쪽(동시 출고와의 경합, 멱등 키, 조직 격리, 권한)은 백엔드 테스트가 맡는다.

test("확정 취소로 예약이 풀려 판매 가능이 돌아오고, 다시 작성한 초안을 지운다", async ({ pageAs, apiAs, idleProducts }) => {
  const [product] = await idleProducts(1);
  const sku = product.sku;
  const [sales, warehouse] = [await apiAs("sales"), await apiAs("warehouse")];
  await stockUp(warehouse, [product], 5);
  const order = await confirmedOrder(sales, [{ productId: product.id, quantity: 3 }]);

  // 확정하면 3개가 예약된다: 판매 가능 2.
  const page = await pageAs("sales");
  await expectStock(page, product, { onHand: 5, reserved: 3, available: 2 });

  // ---- 확정 취소: 대화상자는 [돌아가기]에 포커스가 있고 풀릴 예약을 보인다 ----
  await page.goto(`${orgBase}/orders/${order.id}`);
  await expect(page.getByRole("heading", { level: 1, name: `주문 ${order.order_no} 확정` })).toBeVisible();
  // 영업 담당은 출고하지 않는다: 이 화면의 동작은 [확정 취소] 하나다.
  await expect(page.getByRole("button", { name: "출고", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "확정 취소" }).click();
  const dialog = page.getByRole("dialog", { name: `주문 ${order.order_no} 확정을 취소할까요?` });
  await expect(dialog.getByRole("button", { name: "돌아가기" })).toBeFocused();
  await expect(dialog).toContainText("취소하면 아래 예약 3개가 풀리고 판매 가능 수량이 늘어납니다.");
  await expect(dialog.getByRole("row", { name: new RegExp(`${sku}.* 3$`) })).toBeVisible();

  // Esc는 아무것도 보내지 않고 닫는다. 포커스는 [확정 취소]로 돌아온다.
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(page.getByRole("button", { name: "확정 취소" })).toBeFocused();
  expect((await sales.order(order.id)).status).toBe("CONFIRMED");

  await page.getByRole("button", { name: "확정 취소" }).click();
  await dialog.getByRole("textbox", { name: /사유 메모/ }).fill("거래처 요청으로 납기 변경");
  await dialog.getByRole("button", { name: "확정 취소" }).click();

  // 결과: 취소됨, 성공 알림, 사유 메모, 이력 두 줄(예약 해제가 위, 확정 예약이 아래).
  await expect(page.getByRole("heading", { level: 1, name: `주문 ${order.order_no} 취소됨` })).toBeVisible();
  await expect(page.getByText("확정을 취소했습니다")).toBeVisible();
  await expect(page.getByText("예약 3개를 풀었습니다. 판매 가능 수량이 그만큼 늘었습니다.")).toBeVisible();
  await expect(page.getByText("거래처 요청으로 납기 변경")).toBeVisible();
  await expect(page.getByRole("button", { name: "확정 취소" })).toHaveCount(0);
  const history = page.getByRole("region", { name: "주문 이력" }).getByRole("listitem");
  await expect(history).toHaveCount(2);
  await expect(history.nth(0)).toHaveText(new RegExp(`예약 해제 · ${sku}\\s*실재고\\s*0\\s*예약\\s*${minus}3`));
  await expect(history.nth(1)).toHaveText(new RegExp(`확정 예약 · ${sku}\\s*실재고\\s*0\\s*예약\\s*\\+3`));

  // 판매 가능이 5로 돌아왔다(새로 연 재고 화면에서 서버 값을 읽는다).
  await expectStock(page, product, { onHand: 5, reserved: 0, available: 5 });
  const cancelled = await sales.order(order.id);
  expect(cancelled.status).toBe("CANCELLED");
  expect(cancelled.cancel_note).toBe("거래처 요청으로 납기 변경");
  expect((await sales.movementsOfOrder(order.id)).map((movement) => movement.type).sort()).toEqual(["RELEASE", "RESERVE"]);

  // 주문 목록의 상태 필터와 배지.
  await page.goto(`${orgBase}/orders?status=CANCELLED`);
  await expect(page.getByRole("radio", { name: "취소됨" })).toBeChecked();
  const row = page.getByRole("row", { name: new RegExp(order.order_no) });
  await expect(row).toContainText("취소됨");

  // ---- 다시 작성: 같은 품목과 수량의 새 초안(새 주문 번호). 원 주문은 그대로 ----
  await page.goto(`${orgBase}/orders/${order.id}`);
  await page.getByRole("button", { name: "다시 작성" }).click();
  const draftHeading = page.getByRole("heading", { level: 1, name: /^주문 SO-\d{4}-\d+ 초안$/ });
  await expect(draftHeading).toBeVisible();
  const draftNo = orderNoIn(await draftHeading.textContent());
  expect(draftNo).not.toBe(order.order_no);
  await expect(page.getByText("같은 품목으로 새 초안을 만들었습니다")).toBeVisible();
  await expect(page.getByRole("textbox", { name: `1행 ${sku} 수량` })).toHaveValue("3");
  expect((await sales.order(order.id)).status).toBe("CANCELLED");

  // ---- 초안 삭제: 확인 대화상자에서 [돌아가기]로 먼저 닫아 본 뒤 지운다 ----
  await page.getByRole("button", { name: "초안 삭제" }).click();
  const deleting = page.getByRole("alertdialog", { name: new RegExp(`^초안 ${draftNo}[을를] 삭제할까요\\?$`) }); // 조사는 번호의 끝 숫자 읽기로 정해진다
  await expect(deleting.getByRole("button", { name: "돌아가기" })).toBeFocused();
  await deleting.getByRole("button", { name: "돌아가기" }).click();
  await expect(deleting).toBeHidden();
  await page.getByRole("button", { name: "초안 삭제" }).click();
  await deleting.getByRole("button", { name: "초안 삭제" }).click();

  await expect(page).toHaveURL(/\/orders$/);
  await expect(page.getByRole("heading", { level: 1, name: "주문" })).toBeVisible();
  await expect(page.getByText("초안을 삭제했습니다")).toBeVisible();
  await expect(page.getByRole("link", { name: draftNo })).toHaveCount(0);
  // 새 초안은 재고를 건드리지 않았고 지운 뒤에도 그대로다.
  await expectStock(page, product, { onHand: 5, reserved: 0, available: 5 });
});

test("창고 담당에게는 확정 취소와 초안 삭제 버튼이 없고 서버도 403이다", async ({ pageAs, apiAs, idleProducts }) => {
  const [product] = await idleProducts(1);
  const [sales, warehouse] = [await apiAs("sales"), await apiAs("warehouse")];
  await stockUp(warehouse, [product], 2);
  const draft = await sales.createDraft([{ productId: product.id, quantity: 1 }]);
  const confirmed = await confirmedOrder(sales, [{ productId: product.id, quantity: 1 }]);

  const page = await pageAs("warehouse");
  await page.goto(`${orgBase}/orders/${confirmed.id}`);
  await expect(page.getByRole("heading", { level: 1, name: `주문 ${confirmed.order_no} 확정` })).toBeVisible();
  await expect(page.getByRole("button", { name: "출고", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "확정 취소" })).toHaveCount(0);
  await page.goto(`${orgBase}/orders/${draft.id}`);
  await expect(page.getByRole("heading", { level: 1, name: `주문 ${draft.order_no} 초안` })).toBeVisible();
  await expect(page.getByRole("button", { name: "초안 삭제" })).toHaveCount(0);

  await expect(warehouse.cancel(confirmed)).rejects.toThrow(/403/);
  await expect(warehouse.deleteDraft(draft)).rejects.toThrow(/403/);
  expect((await sales.order(confirmed.id)).status).toBe("CONFIRMED");
  expect((await sales.order(draft.id)).status).toBe("DRAFT");
  await sales.deleteDraft(draft);
});
