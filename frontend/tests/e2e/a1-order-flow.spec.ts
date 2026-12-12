import { expect, test } from "./fixtures";
import { expectStock, minus, orgBase } from "./helpers/ui";

// A1 (MVP Test Plan): 로그인 -> 입고 1 -> 주문 초안 -> 확정 -> 창고 계정 출고
//   -> 주문 상세와 재고 화면에서 실재고/예약/판매 가능이 1/0/1 -> 1/1/0 -> 0/0/0이 되고 이력 행이 남는지 확인한다.
// 모든 단계를 화면으로 한다. 재고는 실재고와 예약이 0인 상품 하나를 받아 쓰고, 끝나면 0으로 돌아와 있다.

test("A1: 입고 1 -> 초안 -> 확정 -> 출고, 재고 1/0/1 -> 1/1/0 -> 0/0/0", async ({ pageAs, apiAs, idleProducts }) => {
  const [product] = await idleProducts(1);
  const sku = product.sku;

  // ---- 1. 창고 담당: 로그인 화면으로 들어와 입고 1을 등록한다 ----
  const warehouse = await pageAs("warehouse", { via: "ui" });
  // 모든 역할의 첫 화면은 대시보드다(1.0 기능 6, 역할별 착지를 대체했다).
  await expect(warehouse).toHaveURL(/\/o\/[^/]+\/dashboard$/);
  await expect(warehouse.getByRole("heading", { name: "대시보드", level: 1 })).toBeVisible();

  await warehouse.goto(`${orgBase}/receipts/new`);
  // SKU는 모달에서 고른다: 칸을 눌러 열고, SKU로 찾아 행을 누르면 닫히며 칸에 SKU와 이름이 남는다.
  const skuTrigger = warehouse.getByRole("button", { name: /^SKU/ });
  await skuTrigger.click();
  const receiptPicker = warehouse.getByRole("dialog", { name: "SKU 선택" });
  await receiptPicker.getByRole("combobox", { name: "SKU 또는 상품명 검색" }).fill(sku);
  // 글자를 보내기 전의 옛 행이나 읽는 중의 행은 고를 수 없다. 이 SKU 하나로 좁혀진 결과가 와야 누른다.
  await expect(receiptPicker.getByRole("option")).toHaveCount(1);
  await expect(receiptPicker.getByRole("listbox")).not.toHaveAttribute("aria-busy", "true");
  await receiptPicker.getByRole("option", { name: new RegExp(sku) }).click();
  await expect(receiptPicker).toBeHidden();
  await expect(skuTrigger).toContainText(sku);
  await expect(skuTrigger).toBeFocused();
  // 고르면 서버에 다시 물어 현재 실재고와 그 시각을 보인다(새 상품은 0개).
  await expect(warehouse.getByText(/현재 실재고 0개 · \d\d-\d\d \d\d:\d\d 기준/)).toBeVisible();
  await warehouse.getByRole("textbox", { name: /^수량/ }).fill("1");
  // 1.0 기능 7: 새 입고는 매입 단가가 필수이고, 쓰는 동안 「예상 금액」이 보인다(저장 전 값이라 text-muted).
  await warehouse.getByRole("textbox", { name: /^매입 단가/ }).fill("5,600");
  await expect(warehouse.getByText("예상 금액")).toBeVisible();
  await expect(warehouse.locator("[data-slot=receipt-estimate]")).toContainText("5,600원");
  await warehouse.getByRole("button", { name: "입고 저장" }).click();

  // 저장하면 이 상품으로 좁힌 재고 화면으로 돌아와 결과 알림과 이력 패널을 보여 준다.
  await expect(warehouse).toHaveURL(/\/inventory\?/);
  await expect(warehouse.getByText(`${sku} 입고 1개를 저장했습니다. 판매 가능 1개`)).toBeVisible();
  const receiptRow = warehouse.getByRole("complementary", { name: "재고 변경 이력" }).getByRole("listitem").first();
  await expect(receiptRow).toHaveText(/입고 · RC-\d{4}-\d+\s*실재고\s*\+1\s*예약\s*0/);

  // 1/0/1: 실재고 1, 예약 0, 판매 가능 1(새로 연 화면에서 서버 값을 다시 읽어 확인한다).
  await expectStock(warehouse, product, { onHand: 1, reserved: 0, available: 1 });

  // ---- 2. 영업 담당: 주문 초안을 만들고 저장한다 ----
  const sales = await pageAs("sales", { via: "ui" });
  await sales.goto(`${orgBase}/orders/new`);
  const orderTrigger = sales.getByRole("button", { name: /^SKU 검색/ });
  await orderTrigger.click();
  const orderPicker = sales.getByRole("dialog", { name: "SKU 선택" });
  await orderPicker.getByRole("combobox", { name: "SKU 또는 상품명 검색" }).fill(sku);
  // 주문 모달의 행에는 판매 가능 (참고) 숫자가 있다. 방금 입고한 1개다.
  await expect(orderPicker.getByRole("option")).toHaveCount(1);
  await expect(orderPicker.getByRole("listbox")).not.toHaveAttribute("aria-busy", "true");
  const orderRow = orderPicker.getByRole("option", { name: new RegExp(sku) });
  await expect(orderRow).toContainText("판매 가능 1개");
  await orderRow.click();
  await expect(orderPicker).toBeHidden();
  await expect(orderTrigger).toContainText(sku);
  await sales.getByRole("button", { name: "품목 추가" }).click();
  await sales.getByRole("textbox", { name: `1행 ${sku} 수량` }).fill("1");
  // 1.0 기능 7: 고른 상품의 기본 판매가가 단가 칸을 채우고(없으면 확정이 막힌다), 금액은 아직 저장 전이라 「예상」이다.
  await expect(sales.getByRole("textbox", { name: `1행 ${sku} 단가(원)` })).not.toHaveValue("");
  await expect(sales.locator("[data-slot=order-total]")).toContainText("예상 합계");
  await sales.getByRole("button", { name: "초안 저장" }).click();

  const draftHeading = sales.getByRole("heading", { level: 1, name: /^주문 SO-\d{4}-\d+ 초안$/ });
  await expect(draftHeading).toBeVisible();
  const orderNo = /SO-\d{4}-\d+/.exec((await draftHeading.textContent()) ?? "")?.[0];
  expect(orderNo, "저장한 주문의 번호가 제목에 있어야 한다").toBeTruthy();
  const orderUrl = sales.url();
  await expect(sales.getByText("아직 재고 변경 이력이 없습니다. 확정하면 예약 이력이 여기에 기록됩니다.")).toBeVisible();

  // 초안은 재고를 건드리지 않는다: 여전히 1/0/1.
  await expectStock(sales, product, { onHand: 1, reserved: 0, available: 1 });

  // ---- 3. 영업 담당: 주문을 확정한다 -> 예약 1 ----
  await sales.goto(orderUrl);
  await sales.getByRole("button", { name: "주문 확정" }).click();
  await expect(sales.getByRole("heading", { level: 1, name: `주문 ${orderNo} 확정` })).toBeVisible();
  const confirmHistory = sales.getByRole("list").filter({ hasText: "확정 예약" }).getByRole("listitem");
  await expect(confirmHistory).toHaveCount(1);
  await expect(confirmHistory).toHaveText(new RegExp(`확정 예약 · ${sku}\\s*실재고\\s*0\\s*예약\\s*\\+1`));

  // 1/1/0: 실재고 1, 예약 1, 판매 가능 0("판매 불가" 배지).
  await expectStock(sales, product, { onHand: 1, reserved: 1, available: 0 });

  // ---- 4. 창고 담당: 확정 주문 목록에서 이 주문을 열어 출고한다 ----
  // 로그인 직후의 확정 필터 목록에서 주문 번호 링크를 눌러 상세로 들어간다.
  await warehouse.goto(`${orgBase}/orders?status=CONFIRMED`);
  await warehouse.getByRole("link", { name: orderNo! }).click();
  await expect(warehouse).toHaveURL(orderUrl);
  await warehouse.getByRole("button", { name: "출고", exact: true }).click();
  const dialog = warehouse.getByRole("dialog", { name: "주문 출고" });
  await expect(dialog).toContainText(`${orderNo} · 품목 1개`);
  // 2.0 I-4: 출고 수량 칸의 기본값은 잔량 전부라 그대로 누르면 전량 출고다.
  await expect(dialog.getByRole("textbox", { name: `${sku} 출고 수량` })).toHaveValue("1");
  await dialog.getByRole("button", { name: "출고", exact: true }).click();

  // 출고 결과: 주문 상태와 알림, 주문 이력 두 줄(출고가 위, 확정 예약이 아래).
  await expect(warehouse.getByRole("heading", { level: 1, name: `주문 ${orderNo} 출고 완료` })).toBeVisible();
  await expect(warehouse.getByText("주문이 출고 완료 상태가 됐습니다.")).toBeVisible();
  const orderHistory = warehouse.getByRole("region", { name: "주문 이력" }).getByRole("listitem");
  await expect(orderHistory).toHaveCount(2);
  await expect(orderHistory.nth(0)).toHaveText(new RegExp(`출고 · ${sku}\\s*실재고\\s*${minus}1\\s*예약\\s*${minus}1`));
  await expect(orderHistory.nth(1)).toHaveText(new RegExp(`확정 예약 · ${sku}\\s*실재고\\s*0\\s*예약\\s*\\+1`));

  // ---- 5. 재고 화면: 0/0/0, 이력 패널에 세 줄(출고, 확정 예약, 입고). 패널의 출처는 주문 번호나 입고 번호다 ----
  const row = await expectStock(warehouse, product, { onHand: 0, reserved: 0, available: 0 });
  await row.getByRole("button", { name: `${sku} 변경 이력` }).click();
  const history = warehouse.getByRole("complementary", { name: "재고 변경 이력" }).getByRole("listitem");
  // 같은 상품을 앞선 실행이 썼다면 그 이력이 아래에 이어진다. 이번 실행의 세 줄은 맨 위(최신순)에 있다.
  await expect(history.nth(0)).toHaveText(new RegExp(`출고 · ${orderNo}\\s*실재고\\s*${minus}1\\s*예약\\s*${minus}1`));
  await expect(history.nth(1)).toHaveText(new RegExp(`확정 예약 · ${orderNo}\\s*실재고\\s*0\\s*예약\\s*\\+1`));
  await expect(history.nth(2)).toHaveText(/입고 · RC-\d{4}-\d+\s*실재고\s*\+1\s*예약\s*0/);

  // ---- 6. 화면 밖 확인: 같은 값을 API로도 읽는다(화면이 서버 값을 그대로 그렸는지) ----
  const api = await apiAs("admin");
  const balance = await api.balanceOf(product.id);
  expect([balance.on_hand, balance.reserved, balance.available]).toEqual([0, 0, 0]);
  // 원장은 최신순이다. 앞선 실행의 이력이 아래에 있을 수 있으므로 이번 실행의 맨 위 세 건만 본다.
  const latest = (await api.movementsOfProduct(product.id)).slice(0, 3);
  expect(latest.map((movement) => movement.type)).toEqual(["SHIP", "RESERVE", "RECEIPT"]);
  expect(latest.map((movement) => [movement.on_hand_delta, movement.reserved_delta])).toEqual([[-1, -1], [0, 1], [1, 0]]);
  expect((await api.order(new URL(orderUrl).pathname.split("/").pop()!)).status).toBe("SHIPPED");
});

// 로그인 화면 자체의 확인: 틀린 비밀번호는 조직 화면으로 보내지 않는다.
test("A1 보조: 잘못된 비밀번호로는 로그인되지 않는다", async ({ page }) => {
  await page.goto("/login");
  await page.getByLabel("계정").fill("sales-a");
  await page.getByRole("textbox", { name: "비밀번호" }).fill("not-the-password");
  await page.getByRole("button", { name: "로그인" }).click();
  await expect(page.getByRole("alert").filter({ hasText: /\S/ })).toBeVisible();
  await expect(page).toHaveURL(/\/login/);
});

// 로그인을 안 한 상태로 조직 화면을 열면 로그인 화면으로 돌아온다.
test("A1 보조: 로그인하지 않으면 주문 화면 대신 로그인 화면이 열린다", async ({ page }) => {
  await page.goto(`${orgBase}/orders`);
  await expect(page).toHaveURL(/\/login/);
});

