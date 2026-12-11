import { expect, test } from "./fixtures";
import { orgBase } from "./helpers/ui";

// 1.0 기능 7 (이슈 #67): 단가와 금액.
//   초안(단가 없음) -> [주문 확정] 409 UNIT_PRICE_REQUIRED가 그 행에 「단가를 입력하세요.」 -> 단가 입력(저장 전 금액은 「예상」)
//   -> [초안 저장](서버 금액으로 바뀜) -> [주문 확정] -> 주문 상세의 잠긴 단가와 합계(창고 담당도 본다).
//   입고 화면의 매입 단가와 예상 금액, 상품 대화상자의 기본 판매가가 SKU 선택 모달의 단가를 채우는 것.
// 재고는 idleProducts로 받은 상품만 쓰고 끝나면 비운다. API 쪽(오류 형태, 재생, 동시성, 조직 격리)은 백엔드 테스트가 맡는다.

test("단가가 없는 초안은 확정이 막혀 그 행에 오류가 붙고, 단가를 넣어 저장하면 서버 금액으로 바뀌며, 확정하면 단가가 잠긴다", async ({ pageAs, apiAs, idleProducts }) => {
  const [product] = await idleProducts(1);
  const sku = product.sku;
  const [sales, warehouse] = [await apiAs("sales"), await apiAs("warehouse")];
  await warehouse.receive(product.id, 10);
  const draft = await sales.createDraft([{ productId: product.id, quantity: 3, unitPrice: null }]);

  const page = await pageAs("sales");
  await page.goto(`${orgBase}/orders/${draft.id}`);
  const price = page.getByRole("textbox", { name: `1행 ${sku} 단가(원)` });
  await expect(price).toHaveValue("");
  // 단가가 없는 행의 금액과 합계는 빈 값 「-」이고, 합계 아래에 단가 없는 행과 부가세 캡션이 있다.
  const total = page.locator("[data-slot=order-total]");
  await expect(total).toContainText("주문 합계");
  await expect(total).toContainText("단가가 없는 1행은 합계에 넣지 않았습니다 · 부가세 별도 계산 안 함");

  // ---- [주문 확정]: 서버가 예약 전에 막는다(409 UNIT_PRICE_REQUIRED). 행에 오류, 알림, 포커스는 그 단가 칸 ----
  await page.getByRole("button", { name: "주문 확정" }).click();
  const alert = page.getByRole("alert").filter({ hasText: "주문을 확정하지 못했습니다" });
  await expect(alert).toBeVisible();
  await expect(alert).toContainText("단가를 입력하지 않은 품목이 1개 있습니다.");
  await expect(alert).toContainText("UNIT_PRICE_REQUIRED");
  await expect(page.getByText("단가를 입력하세요.", { exact: true })).toBeVisible();
  await expect(price).toHaveAttribute("aria-invalid", "true");
  await expect(price).toBeFocused();
  // 초안은 그대로이고 재고는 예약되지 않았다.
  expect((await sales.order(draft.id)).status).toBe("DRAFT");
  expect((await warehouse.balanceOf(product.id)).reserved).toBe(0);

  // ---- 단가를 넣는다: 저장 전 금액은 「예상」(text-muted), 오류는 사라지고 확정은 저장 뒤에 한다 ----
  await price.fill("8900");
  await price.blur();
  await expect(price).toHaveValue("8,900");
  await expect(page.getByText("단가를 입력하세요.", { exact: true })).toHaveCount(0);
  await expect(page.getByText("예상 26,700원", { exact: true })).toBeVisible();
  await expect(total).toContainText("예상 합계");
  await expect(total).toContainText("26,700원");
  await expect(total).toContainText("고친 값이 저장되기 전입니다");
  await expect(page.getByRole("button", { name: "주문 확정" })).toBeDisabled();

  // ---- [초안 저장]: 서버가 계산한 금액으로 바뀌고 「예상」 라벨이 없다(text-strong) ----
  await page.getByRole("button", { name: "초안 저장" }).click();
  await expect(page.getByText("예상", { exact: false })).toHaveCount(0);
  await expect(total).toContainText("주문 합계");
  await expect(total).toContainText("26,700원");
  const saved = await sales.order(draft.id);
  expect(saved.lines[0]).toMatchObject({ unit_price: 8900, line_amount: 26700 });
  expect(saved.order_total).toBe(26700);

  // ---- [주문 확정]: 단가가 있으니 확정되고, 상세의 단가와 금액과 합계는 잠긴 글자다 ----
  await page.getByRole("button", { name: "주문 확정" }).click();
  await expect(page.getByRole("heading", { level: 1, name: `주문 ${draft.order_no} 확정` })).toBeVisible();
  await expect(page.getByRole("textbox", { name: `1행 ${sku} 단가(원)` })).toHaveCount(0);
  const row = page.getByRole("row", { name: new RegExp(`${sku}`) });
  await expect(row).toContainText("8,900원");
  await expect(row).toContainText("26,700원");
  await expect(page.locator("[data-slot=order-total]")).toContainText("주문 합계");
  await expect(page.locator("[data-slot=order-total]")).toContainText("26,700원");
  await expect(page.locator("[data-slot=order-total]")).toContainText("확정 뒤에는 단가를 바꿀 수 없습니다 · 부가세 별도 계산 안 함");

  // 확정 뒤 단가를 바꾸는 저장은 서버가 거절한다(상태 규칙). 단가는 그대로다.
  const confirmed = await sales.order(draft.id);
  await expect(sales.saveDraft(confirmed, [{ productId: product.id, quantity: 3, unitPrice: 1 }])).rejects.toThrow(/HTTP 409/);
  expect((await sales.order(draft.id)).lines[0].unit_price).toBe(8900);

  // 창고 담당도 같은 주문의 단가와 금액을 본다(주문을 볼 수 있는 모든 역할).
  const warehousePage = await pageAs("warehouse");
  await warehousePage.goto(`${orgBase}/orders/${draft.id}`);
  const warehouseRow = warehousePage.getByRole("row", { name: new RegExp(`${sku}`) });
  await expect(warehouseRow).toContainText("8,900원");
  await expect(warehouseRow).toContainText("26,700원");
  await expect(warehousePage.locator("[data-slot=order-total]")).toContainText("26,700원");
});

// 시드 상품에는 기본 매입가가 있다(이슈 #84). 매입 단가가 필수인 경우를 보려고 이 테스트 동안만 지우고 끝나면 되돌린다.
test("입고 화면: 기본 매입가가 없는 상품은 매입 단가가 필수이고 쓰는 동안 「예상 금액」이 보이며, 저장 뒤 알림에는 서버가 계산한 금액이 있다", async ({ pageAs, apiAs, idleProducts }) => {
  const [product] = await idleProducts(1);
  const sku = product.sku;
  const admin = await apiAs("admin");
  const saved = (await admin.productBySku(sku))!.default_cost;
  await admin.updateProduct(product.id, { default_cost: null });
  try {
    const page = await pageAs("warehouse");
    await page.goto(`${orgBase}/receipts/new`);
    const trigger = page.getByRole("button", { name: /^SKU/ });
    await trigger.click();
    const picker = page.getByRole("dialog", { name: "SKU 선택" });
    await picker.getByRole("combobox", { name: "SKU 또는 상품명 검색" }).fill(sku);
    await expect(picker.getByRole("option")).toHaveCount(1);
    await expect(picker.getByRole("listbox")).not.toHaveAttribute("aria-busy", "true");
    await picker.getByRole("option", { name: new RegExp(sku) }).click();
    await expect(picker).toBeHidden();

    const quantity = page.getByRole("textbox", { name: /^수량/ });
    const cost = page.getByRole("textbox", { name: /^매입 단가/ });
    const estimate = page.locator("[data-slot=receipt-estimate]");
    await quantity.fill("2");
    // 단가가 비면 금액 칸은 빈 값이고, 저장은 막히며 포커스는 버튼에 남는다.
    await expect(estimate).toContainText("예상 금액");
    await expect(estimate).toContainText("부가세 별도 계산 안 함");
    const save = page.getByRole("button", { name: "입고 저장" });
    await save.click();
    await expect(page.getByText("매입 단가를 입력하세요.", { exact: true })).toBeVisible();
    await expect(cost).toHaveAttribute("aria-invalid", "true");
    await expect(save).toBeFocused();

    // 소수와 음수는 칸 아래에 말한다.
    await cost.fill("12.5");
    await cost.blur();
    await expect(page.getByText("원 단위 정수로 0 이상 입력하세요.", { exact: true })).toBeVisible();

    await cost.fill("5600");
    await cost.blur();
    await expect(cost).toHaveValue("5,600");
    await expect(estimate).toContainText("11,200원");
    await save.click();

    // 저장하면 재고 화면으로 가고 알림에 서버가 계산한 매입 금액이 있다.
    await expect(page).toHaveURL(/\/inventory\?/);
    await expect(page.getByText(`${sku} 입고 2개를 저장했습니다.`)).toBeVisible();
    await expect(page.getByText("매입 금액 11,200원")).toBeVisible();
  } finally {
    await admin.updateProduct(product.id, { default_cost: saved });
  }
});

test("입고 화면: 기본 매입가가 있는 상품은 단가가 채워지고 선택이며, 비우면 서버가 기본 매입가로 저장하고 알림에 그 금액이 보인다", async ({ pageAs, apiAs, idleProducts }) => {
  const [product] = await idleProducts(1);
  const sku = product.sku;
  const admin = await apiAs("admin");
  const saved = (await admin.productBySku(sku))!.default_cost;
  await admin.updateProduct(product.id, { default_cost: 5600 });
  try {
    const page = await pageAs("warehouse");
    await page.goto(`${orgBase}/receipts/new`);
    await page.getByRole("button", { name: /^SKU/ }).click();
    const picker = page.getByRole("dialog", { name: "SKU 선택" });
    await picker.getByRole("combobox", { name: "SKU 또는 상품명 검색" }).fill(sku);
    await expect(picker.getByRole("option")).toHaveCount(1);
    await expect(picker.getByRole("listbox")).not.toHaveAttribute("aria-busy", "true");
    await picker.getByRole("option", { name: new RegExp(sku) }).click();
    await expect(picker).toBeHidden();

    // 고르면 단가가 기본 매입가로 채워지고, 칸은 선택이며, 도움말이 그 값이 어디서 왔는지 말한다.
    const cost = page.getByRole("textbox", { name: /^매입 단가/ });
    await expect(cost).toHaveValue("5,600");
    await expect(page.getByText("(선택) · 원", { exact: true })).toBeVisible();
    await expect(page.getByText("이 상품의 기본 매입가는 5,600원입니다. 값을 바꿀 수 있고, 비우면 기본 매입가를 씁니다.")).toBeVisible();
    await page.getByRole("textbox", { name: /^수량/ }).fill("3");
    await expect(page.locator("[data-slot=receipt-estimate]")).toContainText("16,800원");

    // 비우면 오류 없이 저장되고(요청에 단가가 없다) 서버가 기본 매입가로 계산한 금액이 알림에 보인다.
    await cost.fill("");
    await expect(page.locator("[data-slot=receipt-estimate]")).toContainText("16,800원");
    await page.getByRole("button", { name: "입고 저장" }).click();
    await expect(page).toHaveURL(/\/inventory\?/);
    await expect(page.getByText(`${sku} 입고 3개를 저장했습니다.`)).toBeVisible();
    await expect(page.getByText("매입 금액 16,800원")).toBeVisible();
  } finally {
    await admin.updateProduct(product.id, { default_cost: saved });
  }
});

test("상품 대화상자의 기본 판매가는 주문 초안에서 SKU를 고를 때 단가를 채우고, 비운 상품은 빈 칸으로 시작한다", async ({ pageAs, apiAs }) => {
  const admin = await apiAs("admin");
  const suffix = Date.now().toString(36).toUpperCase();
  const pricedSku = `PRC-${suffix}`;
  const barePrice = `BARE-${suffix}`;
  try {
    // ---- 등록 대화상자: 기본 판매가는 선택 칸이다. 틀린 값은 칸 아래에 말하고 보내지 않는다 ----
    const adminPage = await pageAs("admin");
    await adminPage.goto(`${orgBase}/products`);
    await adminPage.getByRole("button", { name: "상품 등록" }).click();
    const dialog = adminPage.getByRole("dialog", { name: "상품 등록" });
    await dialog.getByRole("textbox", { name: /^SKU/ }).fill(pricedSku);
    await dialog.getByRole("textbox", { name: /^상품명/ }).fill("단가 시험 상품");
    const defaultPrice = dialog.getByRole("textbox", { name: /^기본 판매가/ });
    await expect(dialog).toContainText("기본 판매가 (선택) · 원");
    await expect(dialog).toContainText("주문 초안에서 이 상품을 고르면 단가에 채워집니다. 비워 두면 주문마다 입력합니다.");
    await defaultPrice.fill("-5");
    await dialog.getByRole("button", { name: "등록" }).click();
    await expect(dialog.getByText("원 단위 정수로 0 이상 입력하세요.", { exact: true })).toBeVisible();
    await expect(defaultPrice).toBeFocused();
    expect(await admin.productBySku(pricedSku)).toBeNull();
    await defaultPrice.fill("12300");
    // 이슈 #84: 기본 매입가도 선택 칸이고 기본 판매가 아래에 있다. 입고 등록에서 매입 단가를 채운다.
    await expect(dialog).toContainText("기본 매입가 (선택) · 원");
    await dialog.getByRole("textbox", { name: /^기본 매입가/ }).fill("7700");
    await dialog.getByRole("button", { name: "등록" }).click();
    await expect(dialog).toBeHidden();
    const registered = await admin.productBySku(pricedSku);
    expect(registered?.default_price).toBe(12300);
    expect(registered?.default_cost).toBe(7700);
    // 목록의 첫 행(최신 등록순)에 두 가격이 열로 보인다.
    const pricedRow = adminPage.locator(`tr[data-product-sku="${pricedSku}"]`);
    await expect(pricedRow).toContainText("12,300원");
    await expect(pricedRow).toContainText("7,700원");

    // 기본 판매가 없이 등록한 상품(API).
    const bare = await admin.registerProduct(barePrice, "단가 시험 상품 2");
    expect(bare.default_price).toBeNull();

    // ---- 주문 초안: 고른 상품의 기본 판매가가 단가 칸을 채우고 금액은 「예상」이다 ----
    const salesPage = await pageAs("sales");
    await salesPage.goto(`${orgBase}/orders/new`);
    for (const [pickedSku, expected] of [
      [pricedSku, "12,300"],
      [barePrice, ""],
    ] as const) {
      const trigger = salesPage.getByRole("button", { name: /^SKU 검색/ });
      await trigger.click();
      const picker = salesPage.getByRole("dialog", { name: "SKU 선택" });
      await picker.getByRole("combobox", { name: "SKU 또는 상품명 검색" }).fill(pickedSku);
      await expect(picker.getByRole("option")).toHaveCount(1);
      await expect(picker.getByRole("listbox")).not.toHaveAttribute("aria-busy", "true");
      await picker.getByRole("option", { name: new RegExp(pickedSku) }).click();
      await salesPage.getByRole("button", { name: "품목 추가" }).click();
      await expect(salesPage.getByRole("textbox", { name: `${pickedSku === pricedSku ? 1 : 2}행 ${pickedSku} 단가(원)` })).toHaveValue(expected);
    }
    await salesPage.getByRole("textbox", { name: `1행 ${pricedSku} 수량` }).fill("10");
    await expect(salesPage.getByText("예상 123,000원", { exact: true })).toBeVisible();
    // 둘째 행은 단가도 수량도 없다: 금액은 「-」, 합계는 단가가 있는 행만.
    await salesPage.getByRole("textbox", { name: `2행 ${barePrice} 수량` }).fill("1");
    const total = salesPage.locator("[data-slot=order-total]");
    await expect(total).toContainText("예상 합계");
    await expect(total).toContainText("123,000원");
    await expect(total).toContainText("단가가 없는 1행은 합계에 넣지 않았습니다");
  } finally {
    // 이력이 없는 상품만 지울 수 있다. 이 테스트의 상품은 초안을 저장하지 않았으므로 이력이 없다.
    for (const sku of [pricedSku, barePrice]) {
      const left = await admin.productBySku(sku);
      if (left) await admin.deleteProduct(left.id);
    }
  }
});
