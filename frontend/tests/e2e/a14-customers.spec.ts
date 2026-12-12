import { expect, test } from "./fixtures";
import { expectNoHorizontalScroll, mobileViewport, orgBase } from "./helpers/ui";

// 1.0 기능 4 (이슈 #65): 거래처 등록 -> 주문 초안에서 거래처 선택 -> 주문 목록에 거래처 표시와 검색, 사용 안 함 거래처는 새로 고를 수 없고 이미 붙은 것은 남는다.
// 거래처를 지우는 기능은 없다. 테스트가 만든 거래처는 끝에 사용 안 함으로 돌려 선택 모달에 남지 않게 한다.
// API 쪽(중복 이름, 멱등 키, 조직 격리, 권한, 다른 조직 거래처 거절, 동시성)은 백엔드 테스트가 맡는다.

function uniqueName(): string {
  return `E2E 거래처 ${Date.now().toString(36)}`;
}

test("거래처를 등록하고 초안에서 골라 저장하면 주문 목록에 거래처가 보이고 거래처 이름으로 찾아진다", async ({ pageAs, apiAs }) => {
  const [admin, sales] = [await apiAs("admin"), await apiAs("sales")];
  const name = uniqueName();
  const [first] = await sales.balances();
  let draftId: string | null = null;
  const page = await pageAs("sales");
  try {
    // ---- 거래처 화면: 영업 담당의 기준 정보 묶음에 거래처가 있고 현재 항목이다 ----
    await page.goto(`${orgBase}/customers`);
    await expect(page.getByRole("heading", { level: 1, name: "거래처" })).toBeVisible();
    const nav = page.getByRole("navigation", { name: "업무 메뉴" }).first();
    await expect(nav.getByRole("link", { name: "거래처" })).toHaveAttribute("aria-current", "page");
    await expect(nav.getByRole("link", { name: "상품" })).toHaveCount(0);

    // 빈 이름은 서버에 보내지 않고 칸 옆에 문구가 보이며 포커스는 누른 버튼에 남는다.
    const create = page.getByRole("button", { name: "거래처 등록" });
    await create.click();
    const dialog = page.getByRole("dialog", { name: "거래처 등록" });
    await expect(dialog.getByRole("textbox", { name: /^이름/ })).toBeFocused();
    await dialog.getByRole("button", { name: "등록" }).click();
    await expect(dialog.getByRole("alert").filter({ hasText: "거래처 이름을 입력하세요" })).toBeVisible();
    await expect(dialog.getByRole("button", { name: "등록" })).toBeFocused();

    await dialog.getByRole("textbox", { name: /^이름/ }).fill(name);
    await dialog.getByRole("textbox", { name: /^담당자/ }).fill("김담당");
    await dialog.getByRole("button", { name: "등록" }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByText("거래처를 등록했습니다")).toBeVisible();
    await expect(create).toBeFocused();
    // 목록 맨 위(최신 등록순)에 새 행이 있고 사용 중이다. 메모가 비어 「-」다.
    const row = page.locator("tbody tr").first();
    await expect(row).toContainText(name);
    await expect(row).toContainText("김담당");
    await expect(row).toContainText("사용");
    const registered = await admin.customerByName(name);
    expect(registered).not.toBeNull();

    // 같은 이름(앞뒤 공백만 달라도)은 409: 알림과 칸 오류, 입력은 그대로다. 대소문자만 다른 이름은 다른 거래처다(2026-12-11).
    await create.click();
    await dialog.getByRole("textbox", { name: /^이름/ }).fill(` ${name} `);
    await dialog.getByRole("button", { name: "등록" }).click();
    await expect(dialog.getByText("이미 사용 중인 거래처 이름입니다")).toBeVisible();
    await expect(dialog.getByText("이미 있는 거래처 이름입니다")).toBeVisible();
    await dialog.getByRole("button", { name: "취소" }).click();
    await page.getByRole("alertdialog", { name: "저장하지 않은 입력을 버릴까요?" }).getByRole("button", { name: "입력 버리고 닫기" }).click();
    await expect(dialog).toBeHidden();

    // ---- 주문 초안: 거래처 칸의 모달에서 고른다 ----
    await page.goto(`${orgBase}/orders/new`);
    const customerTrigger = page.getByRole("button", { name: /^거래처 선택/ });
    await expect(customerTrigger).toContainText("거래처를 검색해 선택하세요");
    await customerTrigger.click();
    const picker = page.getByRole("dialog", { name: "거래처 선택" });
    const search = picker.getByRole("combobox", { name: "거래처 이름 검색" });
    await expect(search).toBeFocused();
    await search.fill(name);
    await expect(picker.getByRole("option")).toHaveCount(1);
    await expect(picker.getByRole("listbox")).not.toHaveAttribute("aria-busy", "true");
    await picker.getByRole("option", { name: new RegExp(name) }).click();
    await expect(picker).toBeHidden();
    await expect(customerTrigger).toContainText(name);
    await expect(customerTrigger).toBeFocused();

    const skuTrigger = page.getByRole("button", { name: /^SKU 검색/ });
    await skuTrigger.click();
    const skuPicker = page.getByRole("dialog", { name: "SKU 선택" });
    await skuPicker.getByRole("combobox", { name: "SKU 또는 상품명 검색" }).fill(first.product.sku);
    await expect(skuPicker.getByRole("option")).toHaveCount(1);
    await expect(skuPicker.getByRole("listbox")).not.toHaveAttribute("aria-busy", "true");
    await skuPicker.getByRole("option", { name: new RegExp(first.product.sku) }).click();
    await page.getByRole("button", { name: "품목 추가" }).click();
    await page.getByRole("textbox", { name: new RegExp(`${first.product.sku} 수량`) }).fill("1");
    await page.getByRole("button", { name: "초안 저장" }).click();

    // 저장하면 새 주문의 상세로 가고 거래처가 그대로 있다.
    await expect(page).toHaveURL(/\/orders\/[0-9a-f-]{36}$/);
    draftId = page.url().split("/").pop()!;
    await expect(page.getByRole("button", { name: /^거래처 선택/ })).toContainText(name);
    const saved = await sales.order(draftId);
    expect(saved.customer?.name).toBe(name);

    // ---- 주문 목록: 거래처 열에 이름이 있고, 거래처 이름으로 찾아진다 ----
    await page.goto(`${orgBase}/orders`);
    await page.getByRole("textbox", { name: "주문 검색" }).fill(name);
    const orderRow = page.locator(`tr[data-order-no="${saved.order_no}"]`);
    await expect(orderRow).toHaveCount(1);
    await expect(orderRow.locator("td").nth(2)).toHaveText(name);
    await expect(page.locator("tbody tr")).toHaveCount(1);

    // ---- 사용 안 함: 새로 고를 수 없고, 이미 붙은 주문에는 이름이 남는다 ----
    await admin.updateCustomer(registered!.id, { is_active: false });
    await page.goto(`${orgBase}/orders/new`);
    await page.getByRole("button", { name: /^거래처 선택/ }).click();
    const again = page.getByRole("dialog", { name: "거래처 선택" });
    await again.getByRole("combobox", { name: "거래처 이름 검색" }).fill(name);
    await expect(again.getByText(`「${name}」에 맞는 거래처가 없습니다`)).toBeVisible();
    await again.getByRole("button", { name: "닫기" }).click();
    await page.goto(`${orgBase}/orders/${draftId}`);
    const attached = page.getByRole("button", { name: /^거래처 선택/ });
    await expect(attached).toContainText(name);
    await expect(attached).toContainText("사용 안 함");
  } finally {
    if (draftId) {
      const latest = await sales.order(draftId);
      if (latest.status === "DRAFT") await sales.deleteDraft(latest);
    }
    const left = await admin.customerByName(name);
    if (left?.is_active) await admin.updateCustomer(left.id, { is_active: false });
  }
});

test("창고 담당은 거래처 화면에 들어올 수 없고 메뉴에도 없다. 관리자의 메뉴에는 있다", async ({ pageAs }) => {
  const warehouse = await pageAs("warehouse");
  await warehouse.goto(`${orgBase}/customers`);
  await expect(warehouse.getByRole("heading", { level: 1, name: "이 작업을 할 권한이 없습니다" })).toBeVisible();
  await expect(warehouse.getByRole("navigation", { name: "업무 메뉴" }).first().getByRole("link", { name: "거래처" })).toHaveCount(0);

  const admin = await pageAs("admin");
  await admin.goto(`${orgBase}/customers`);
  await expect(admin.getByRole("heading", { level: 1, name: "거래처" })).toBeVisible();
  await expect(admin.getByRole("navigation", { name: "업무 메뉴" }).first().getByRole("link", { name: "거래처" })).toBeVisible();
});

test("거래처 없는 주문도 확정된다: 목록에는 「-」로 보인다", async ({ pageAs, apiAs, idleProducts }) => {
  const [product] = await idleProducts(1);
  const [sales, warehouse] = [await apiAs("sales"), await apiAs("warehouse")];
  await warehouse.receive(product.id, 3);
  const draft = await sales.createDraft([{ productId: product.id, quantity: 1 }]);
  const page = await pageAs("sales");
  await page.goto(`${orgBase}/orders/${draft.id}`);
  await expect(page.getByRole("button", { name: /^거래처 선택/ })).toContainText("거래처를 검색해 선택하세요");
  await page.getByRole("button", { name: "주문 확정" }).click();
  await expect(page.getByRole("heading", { level: 1, name: `주문 ${draft.order_no} 확정` })).toBeVisible();
  await expect(page.getByText("거래처 없음").first()).toBeAttached();
  await page.goto(`${orgBase}/orders?q=${draft.order_no}`);
  await expect(page.locator(`tr[data-order-no="${draft.order_no}"]`).locator("td").nth(2)).toHaveText(/-/);
});

test("390px: 거래처 목록 행은 두 줄이고 등록은 전체 화면 시트이며 주문 목록 첫 줄에 거래처가 있다", async ({ pageAs, apiAs }) => {
  const [admin, sales] = [await apiAs("admin"), await apiAs("sales")];
  const name = uniqueName();
  const customer = await admin.registerCustomer(name, "송다인");
  const [first] = await sales.balances();
  const draft = await sales.createDraft([{ productId: first.product.id, quantity: 1 }], customer.id);
  const page = await pageAs("sales");
  await page.setViewportSize(mobileViewport);
  await page.goto(`${orgBase}/customers`);
  await expect(page.getByRole("heading", { level: 1, name: "거래처" })).toBeVisible();
  await expectNoHorizontalScroll(page);
  const create = page.getByRole("button", { name: "거래처 등록" });
  expect((await create.boundingBox())!.width).toBeGreaterThan(300);
  const row = page.locator("tbody tr").first();
  await expect(row).toContainText(name);
  await expect(row).toContainText("송다인 · 메모 없음");

  await create.click();
  const sheet = page.getByRole("dialog", { name: "거래처 등록" });
  await expect(sheet.getByRole("textbox", { name: /^이름/ })).toBeFocused();
  const box = (await sheet.boundingBox())!;
  expect(box.width).toBeGreaterThanOrEqual(389);
  expect(box.height).toBeGreaterThanOrEqual(843);
  await sheet.getByRole("button", { name: "닫기" }).click();
  await expect(sheet).toBeHidden();
  await expect(create).toBeFocused();

  await page.goto(`${orgBase}/orders?q=${encodeURIComponent(name)}`);
  await expectNoHorizontalScroll(page);
  // 2.0 I-1(SB-ERP-S05-390-external): 첫 줄에 주문 번호 끝 6자리와 거래처, 둘째 줄에 「원본 -」와 수량이다.
  const orderRow = page.locator(`tr[data-order-no="${draft.order_no}"]`);
  await expect(orderRow).toContainText(name);
  await expect(orderRow).toContainText("원본 -");
  await admin.updateCustomer(customer.id, { is_active: false });
  await sales.deleteDraft(await sales.order(draft.id));
});
