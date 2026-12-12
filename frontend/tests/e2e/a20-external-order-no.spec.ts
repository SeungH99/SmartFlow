import { expect, test } from "./fixtures";
import type { Order } from "./helpers/api";
import { stockUp } from "./helpers/data";
import { expectNoHorizontalScroll, mobileViewport, orgBase } from "./helpers/ui";

// 2.0 I-1 (이슈 #92): 원본 주문번호. 초안 작성에서 같은 번호(대소문자만 달라도)를 저장하면 칸 오류와 기존 주문 링크가 보이고 입력은 그대로다 ->
// 다른 번호로 저장 -> 주문 목록의 열과 검색 -> 상세에서 초안 수정과 같은 오류 -> 확정되면 읽기 전용 -> 취소하면 번호가 풀린다.
// API 쪽(DB 유일 인덱스, 동시 저장, 구 본문 키 재생, 조직 격리)은 백엔드 테스트가 맡는다. 테스트가 만든 초안은 끝에 지운다.

const field = (page: import("@playwright/test").Page) => page.getByRole("textbox", { name: /^원본 주문번호/ });

test("같은 원본 주문번호는 칸 오류와 기존 주문 링크로 막히고, 다른 번호로 저장하면 목록에 열과 검색이 생긴다", async ({ pageAs, apiAs }) => {
  const sales = await apiAs("sales");
  const [first] = await sales.balances();
  const stamp = Date.now().toString(36).toUpperCase();
  const taken = `E2E-${stamp}-A`;
  const fresh = `E2E-${stamp}-B`;
  const existing = await sales.createDraft([{ productId: first.product.id, quantity: 1 }], undefined, taken);
  expect(existing.external_order_no).toBe(taken);
  let savedId: string | null = null;
  const page = await pageAs("sales");
  try {
    // ---- 초안 작성: 같은 번호(소문자, 앞뒤 공백)는 저장되지 않고 칸이 알린다 ----
    await page.goto(`${orgBase}/orders/new`);
    const box = field(page);
    await expect(box).toBeVisible();
    await expect(box).toHaveAttribute("placeholder", "예: ORD-20261203-0112");
    await expect(page.getByText("쇼핑몰 · 거래처에서 온 주문 번호. 같은 번호로 두 번 등록할 수 없습니다.")).toBeVisible();
    await page.getByRole("button", { name: /^SKU 검색/ }).click();
    const skuPicker = page.getByRole("dialog", { name: "SKU 선택" });
    await skuPicker.getByRole("combobox", { name: "SKU 또는 상품명 검색" }).fill(first.product.sku);
    await expect(skuPicker.getByRole("option")).toHaveCount(1);
    await expect(skuPicker.getByRole("listbox")).not.toHaveAttribute("aria-busy", "true");
    await skuPicker.getByRole("option", { name: new RegExp(first.product.sku) }).click();
    await page.getByRole("button", { name: "품목 추가" }).click();
    await page.getByRole("textbox", { name: new RegExp(`${first.product.sku} 수량`) }).fill("1");
    await box.fill(`  ${taken.toLowerCase()}  `);
    await page.getByRole("button", { name: "초안 저장" }).click();

    await expect(page.getByRole("alert").filter({ hasText: "이미 등록된 원본 주문번호입니다" })).toBeVisible();
    await expect(box).toBeFocused();
    await expect(box).toHaveValue(`  ${taken.toLowerCase()}  `);
    await expect(box).toHaveAttribute("aria-invalid", "true");
    const link = page.getByRole("link", { name: new RegExp(`기존 주문 ${existing.order_no} 열기`) });
    await expect(link).toHaveAttribute("href", `${orgBase}/orders/${existing.id}`);
    await expect(page).toHaveURL(/\/orders\/new$/);
    await expect(page.getByRole("textbox", { name: new RegExp(`${first.product.sku} 수량`) })).toHaveValue("1");

    // ---- 다른 번호로 고치면 오류가 사라지고 저장된다 ----
    await box.fill(fresh);
    await expect(link).toHaveCount(0);
    await page.getByRole("button", { name: "초안 저장" }).click();
    await expect(page).toHaveURL(/\/orders\/[0-9a-f-]{36}$/);
    savedId = page.url().split("/").pop()!;
    await expect(field(page)).toHaveValue(fresh);
    expect((await sales.order(savedId)).external_order_no).toBe(fresh);
    const savedNo = (await sales.order(savedId)).order_no;

    // ---- 주문 목록: 열과 검색(앞부분, 대소문자 무시) ----
    await page.goto(`${orgBase}/orders`);
    await expect(page.getByRole("columnheader", { name: "원본 주문번호" })).toBeVisible();
    await page.getByRole("textbox", { name: "주문 검색" }).fill(`e2e-${stamp.toLowerCase()}`);
    await expect(page.locator("tbody tr")).toHaveCount(2);
    await expect(page.locator(`tr[data-order-no="${savedNo}"] td`).nth(3)).toHaveText(fresh);
    await expect(page.locator(`tr[data-order-no="${existing.order_no}"] td`).nth(3)).toHaveText(taken);
    await page.getByRole("textbox", { name: "주문 검색" }).fill(`${fresh}x`);
    await expect(page.locator("tbody tr")).toHaveCount(0);

    // ---- 상세(초안 수정)에서도 같은 오류: 입력은 남고 저장되지 않는다 ----
    await page.goto(`${orgBase}/orders/${savedId}`);
    await field(page).fill(taken);
    await page.getByRole("button", { name: "초안 저장" }).click();
    await expect(page.getByRole("alert").filter({ hasText: "이미 등록된 원본 주문번호입니다" })).toBeVisible();
    await expect(field(page)).toBeFocused();
    await expect(page.getByRole("link", { name: new RegExp(`기존 주문 ${existing.order_no} 열기`) })).toBeVisible();
    expect((await sales.order(savedId)).external_order_no).toBe(fresh);
  } finally {
    for (const id of [savedId, existing.id]) {
      if (!id) continue;
      const latest = await sales.order(id);
      if (latest.status === "DRAFT") await sales.deleteDraft(latest);
    }
  }
});

test("확정된 주문은 번호를 읽기 전용으로 보이고, 확정 취소하면 번호가 풀려 새 초안이 쓸 수 있다", async ({ pageAs, apiAs, idleProducts }) => {
  const [product] = await idleProducts(1);
  const [sales, warehouse] = [await apiAs("sales"), await apiAs("warehouse")];
  await stockUp(warehouse, [product], 5);
  const number = `E2E-${Date.now().toString(36).toUpperCase()}-C`;
  const order = await sales.confirm(await sales.createDraft([{ productId: product.id, quantity: 2 }], undefined, number));
  let reused: Order | null = null;
  const page = await pageAs("sales");
  try {
    await page.goto(`${orgBase}/orders/${order.id}`);
    await expect(page.getByRole("heading", { level: 1, name: `주문 ${order.order_no} 확정` })).toBeVisible();
    await expect(field(page)).toHaveCount(0);
    await expect(page.locator("[data-slot=order-external-no-line]")).toHaveText(`원본 주문번호${number}`);

    // 확정된 주문이 번호를 쥐고 있어 같은 번호의 새 초안은 409다.
    await expect(sales.createDraft([{ productId: product.id, quantity: 1 }], undefined, number.toLowerCase())).rejects.toThrow();

    await page.getByRole("button", { name: "확정 취소" }).click();
    await page.getByRole("dialog", { name: `주문 ${order.order_no} 확정을 취소할까요?` }).getByRole("button", { name: "확정 취소" }).click();
    await expect(page.getByRole("heading", { level: 1, name: `주문 ${order.order_no} 취소됨` })).toBeVisible();
    // 취소된 주문에도 번호가 그대로 보이고, 번호는 새 주문이 쓸 수 있게 풀린다.
    await expect(page.locator("[data-slot=order-external-no-line]")).toHaveText(`원본 주문번호${number}`);
    reused = await sales.createDraft([{ productId: product.id, quantity: 1 }], undefined, number.toLowerCase());
    expect(reused.external_order_no).toBe(number.toLowerCase());
  } finally {
    if (reused) await sales.deleteDraft(await sales.order(reused.id));
  }
});

test("취소된 주문의 [다시 작성]은 번호를 새 초안에 옮기고, 그 번호를 다른 주문이 쥐면 알림과 기존 주문 링크를 보인다", async ({ pageAs, apiAs, idleProducts }) => {
  const [product] = await idleProducts(1);
  const [sales, warehouse] = [await apiAs("sales"), await apiAs("warehouse")];
  await stockUp(warehouse, [product], 5);
  const number = `E2E-${Date.now().toString(36).toUpperCase()}-D`;
  const cancelled = await sales.cancel(await sales.confirm(await sales.createDraft([{ productId: product.id, quantity: 1 }], undefined, number)));
  const made: string[] = [];
  const page = await pageAs("sales");
  try {
    // 취소가 번호를 풀었으므로 다시 작성은 같은 번호로 새 초안을 만든다.
    await page.goto(`${orgBase}/orders/${cancelled.id}`);
    await page.getByRole("button", { name: "다시 작성" }).click();
    // 취소된 주문의 주소에서 벗어나 새 초안의 주소가 될 때까지 기다린다.
    await page.waitForURL((url) => /\/orders\/[0-9a-f-]{36}$/.test(url.pathname) && !url.pathname.endsWith(cancelled.id));
    const first = page.url().split("/").pop()!;
    made.push(first);
    expect(first).not.toBe(cancelled.id);
    await expect(field(page)).toHaveValue(number);
    const firstOrder = await sales.order(first);
    expect(firstOrder.external_order_no).toBe(number);

    // 새 초안이 번호를 쥔 지금 같은 취소 주문을 또 다시 작성하면 서버가 409로 거절하고, 알림이 번호와 기존 주문 링크를 보인다.
    await page.goto(`${orgBase}/orders/${cancelled.id}`);
    await page.getByRole("button", { name: "다시 작성" }).click();
    const alert = page.locator("[data-slot=rewrite-external-no-taken-alert]");
    await expect(alert).toContainText("이미 등록된 원본 주문번호입니다");
    await expect(alert).toContainText(number);
    await expect(alert.getByRole("link", { name: new RegExp(`기존 주문 ${firstOrder.order_no} 열기`) })).toHaveAttribute(
      "href",
      `${orgBase}/orders/${first}`,
    );
    await expect(page).toHaveURL(new RegExp(`/orders/${cancelled.id}$`));

    // 번호 없이 다시 작성하면 번호 없는 새 초안이 열린다.
    await alert.getByRole("button", { name: "원본 주문번호 없이 다시 작성" }).click();
    await page.waitForURL((url) => /\/orders\/[0-9a-f-]{36}$/.test(url.pathname) && !url.pathname.endsWith(cancelled.id));
    const second = page.url().split("/").pop()!;
    made.push(second);
    expect(second).not.toBe(first);
    await expect(field(page)).toHaveValue("");
    expect((await sales.order(second)).external_order_no).toBeNull();
  } finally {
    for (const id of made) await sales.deleteDraft(await sales.order(id));
  }
});

test("390px: 원본 주문번호 칸은 거래처 칸 아래에 전폭이고 목록 행 둘째 줄에 원본 번호가 보인다", async ({ pageAs, apiAs }) => {
  const sales = await apiAs("sales");
  const [first] = await sales.balances();
  const number = `E2E-${Date.now().toString(36).toUpperCase()}-M`;
  const draft = await sales.createDraft([{ productId: first.product.id, quantity: 1 }], undefined, number);
  const page = await pageAs("sales");
  await page.setViewportSize(mobileViewport);
  try {
    await page.goto(`${orgBase}/orders/new`);
    const customer = page.getByRole("button", { name: /^거래처 선택/ });
    const box = field(page);
    await expect(box).toBeVisible();
    const [customerBox, numberBox] = [await customer.boundingBox(), await box.boundingBox()];
    expect(numberBox!.y).toBeGreaterThan(customerBox!.y + customerBox!.height - 1);
    expect(numberBox!.width).toBeGreaterThan(300);
    expect(numberBox!.height).toBeGreaterThanOrEqual(44);
    await expect(page.getByText("쇼핑몰 · 거래처에서 온 주문 번호입니다.")).toBeVisible();
    await expect(page.getByText("같은 번호로 두 번 등록할 수 없습니다.")).toBeHidden();
    await expectNoHorizontalScroll(page);

    await page.goto(`${orgBase}/orders`);
    await page.getByRole("textbox", { name: "주문 검색" }).fill(number);
    const row = page.locator(`tr[data-order-no="${draft.order_no}"]`);
    await expect(row).toContainText(`원본 ${number}`);
    // 390px: 링크에는 주문 번호 끝 6자리만 보이고(폭이 전체 번호보다 훨씬 좁다) 이름은 전체 번호다.
    const link = row.getByRole("link", { name: draft.order_no });
    expect((await link.boundingBox())!.width).toBeLessThan(80);
    await expect(link).toHaveAttribute("aria-label", draft.order_no);
    await expectNoHorizontalScroll(page);
  } finally {
    await sales.deleteDraft(await sales.order(draft.id));
  }
});
