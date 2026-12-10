import { expect, test } from "./fixtures";
import { stockUp } from "./helpers/data";
import { expectNoHorizontalScroll, mobileViewport, orgBase } from "./helpers/ui";

// 1.0 기능 2 (이슈 #63): 상품 등록 -> 목록 -> 수정 -> 사용 안 함 -> 삭제, 그리고 이력이 있는 상품의 SKU 잠금과 사용 안 함 상품이 든 초안의 확정 거절.
// 첫 테스트는 자기 SKU의 상품을 만들고 지우므로 재고를 건드리지 않는다. 둘째 테스트는 idleProducts 상품 하나를 쓰고 사용 여부를 되돌린다.
// API 쪽(중복 SKU, 예약이 남은 상품, 멱등 키, 조직 격리, 권한, 동시성)은 백엔드 테스트가 맡는다.

function uniqueSku(): string {
  return `E2E-${Date.now().toString(36).toUpperCase()}`;
}

test("상품을 등록하고 목록에서 보고, 이름을 고치고, 사용 안 함으로 바꾼 뒤 지운다", async ({ pageAs, apiAs }) => {
  const admin = await apiAs("admin");
  const sku = uniqueSku();
  const page = await pageAs("admin");
  try {
    await page.goto(`${orgBase}/products`);
    await expect(page.getByRole("heading", { level: 1, name: "상품" })).toBeVisible();
    // SideNav: 기준 정보 묶음의 「상품」이 현재 항목이다.
    const nav = page.getByRole("navigation", { name: "업무 메뉴" }).first();
    await expect(nav.getByRole("link", { name: "상품" })).toHaveAttribute("aria-current", "page");
    await expect(nav.getByText("기준 정보")).toBeVisible();

    // ---- 등록: 포커스는 SKU 칸, 빈 채로 누르면 서버에 보내지 않고 칸 옆에 문구가 보인다 ----
    const create = page.getByRole("button", { name: "상품 등록" });
    await create.click();
    const dialog = page.getByRole("dialog", { name: "상품 등록" });
    await expect(dialog.getByRole("textbox", { name: /^SKU/ })).toBeFocused();
    await dialog.getByRole("button", { name: "등록" }).click();
    await expect(dialog.getByRole("alert").filter({ hasText: "SKU를 입력하세요" })).toBeVisible();
    await expect(dialog.getByRole("alert").filter({ hasText: "상품명을 입력하세요" })).toBeVisible();
    await expect(dialog.getByRole("button", { name: "등록" })).toBeFocused();

    await dialog.getByRole("textbox", { name: /^SKU/ }).fill(sku.toLowerCase());
    await dialog.getByRole("textbox", { name: /^상품명/ }).fill("테스트 머그컵 350");
    await dialog.getByRole("button", { name: "등록" }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByText("상품을 등록했습니다")).toBeVisible();
    await expect(create).toBeFocused();

    // 목록 맨 위에 새 행(최신 등록순)이 있고 SKU는 대문자다. 사용 중이다.
    const first = page.locator("tbody tr").first();
    await expect(first).toContainText(sku);
    await expect(first).toContainText("테스트 머그컵 350");
    await expect(first).toContainText("사용");
    const registered = await admin.productBySku(sku);
    expect(registered).not.toBeNull();
    expect(registered!.is_active).toBe(true);
    expect(registered!.has_history).toBe(false);
    // 재고 화면에는 실재고 0, 예약 0으로 나타난다.
    expect((await admin.balances(sku)).map((balance) => [balance.product.sku, balance.on_hand, balance.reserved])).toEqual([[sku, 0, 0]]);

    // 같은 SKU로 다시 등록하면 409: 알림과 칸 오류, 입력은 그대로다.
    await create.click();
    await dialog.getByRole("textbox", { name: /^SKU/ }).fill(sku);
    await dialog.getByRole("textbox", { name: /^상품명/ }).fill("다른 이름");
    await dialog.getByRole("button", { name: "등록" }).click();
    await expect(dialog.getByText("이미 사용 중인 SKU입니다")).toBeVisible();
    await expect(dialog.getByText("이미 있는 SKU입니다")).toBeVisible();
    await expect(dialog.getByRole("textbox", { name: /^상품명/ })).toHaveValue("다른 이름");
    await dialog.getByRole("button", { name: "취소" }).click();
    // 입력이 있어 닫기 전에 묻는다.
    const discard = page.getByRole("alertdialog", { name: "저장하지 않은 입력을 버릴까요?" });
    await discard.getByRole("button", { name: "입력 버리고 닫기" }).click();
    await expect(dialog).toBeHidden();

    // ---- 수정: 이력이 없어 SKU도 고칠 수 있다. 이름만 바꾼다 ----
    await first.getByRole("link", { name: "테스트 머그컵 350" }).click();
    const edit = page.getByRole("dialog", { name: "상품 수정" });
    await expect(edit.getByRole("textbox", { name: /^SKU/ })).toBeFocused();
    await expect(edit.getByRole("textbox", { name: /^SKU/ })).toHaveValue(sku);
    await edit.getByRole("textbox", { name: /^상품명/ }).fill("테스트 머그컵 350 크림");
    await edit.getByRole("button", { name: "저장" }).click();
    await expect(edit).toBeHidden();
    await expect(page.getByText("상품을 수정했습니다")).toBeVisible();
    await expect(page.locator("tbody tr").first()).toContainText("테스트 머그컵 350 크림");
    expect((await admin.productBySku(sku))!.name).toBe("테스트 머그컵 350 크림");

    // ---- 사용 안 함: 수정 대화상자 안에서. 목록의 배지가 바뀌고 재고 목록(SKU 선택 모달이 읽는다)에서 빠진다 ----
    await page.locator("tbody tr").first().getByRole("button", { name: /수정$/ }).click();
    await edit.getByRole("button", { name: "사용 안 함으로 바꾸기" }).click();
    await expect(edit.getByRole("button", { name: "사용으로 바꾸기" })).toBeVisible();
    await edit.getByRole("button", { name: "취소" }).click();
    await expect(edit).toBeHidden();
    await expect(page.locator("tbody tr").first()).toContainText("사용 안 함");
    expect(await admin.balances(sku)).toEqual([]);
    await page.getByRole("radio", { name: "사용 안 함" }).click();
    await expect(page.locator("tbody tr").first()).toContainText(sku);
    await page.getByRole("radio", { name: "전체" }).click();

    // ---- 삭제: 이력이 없는 상품은 확인을 거쳐 지운다 ----
    await page.getByRole("textbox", { name: "상품 검색" }).fill(sku);
    const row = page.locator("tbody tr", { hasText: sku });
    await expect(row).toHaveCount(1);
    await row.getByRole("button", { name: /수정$/ }).click();
    await edit.getByRole("button", { name: "삭제" }).click();
    const ask = page.getByRole("alertdialog", { name: /삭제할까요\?$/ });
    await ask.getByRole("button", { name: "삭제" }).click();
    await expect(edit).toBeHidden();
    await expect(page.getByText("상품을 삭제했습니다")).toBeVisible();
    await expect(page.locator("tbody tr", { hasText: sku })).toHaveCount(0);
    expect(await admin.productBySku(sku)).toBeNull();
  } finally {
    // 중간에 실패해도 남기지 않는다(이력이 없는 상품만 지울 수 있고, 이 테스트의 상품은 이력이 없다).
    const left = await admin.productBySku(sku);
    if (left) await admin.deleteProduct(left.id);
  }
});

test("이력이 있는 상품은 SKU가 잠기고 삭제할 수 없으며, 사용 안 함 상품이 든 초안은 확정되지 않는다", async ({ pageAs, apiAs, idleProducts }) => {
  const [product] = await idleProducts(1);
  const [admin, sales, warehouse] = [await apiAs("admin"), await apiAs("sales"), await apiAs("warehouse")];
  await stockUp(warehouse, [product], 5);
  const draft = await sales.createDraft([{ productId: product.id, quantity: 2 }]);
  try {
    // 수정 대화상자: SKU는 읽기 전용(포커스를 받는다)이고 이유가 보이며 [삭제]가 없다. 열면 포커스는 상품명이다.
    const adminPage = await pageAs("admin");
    await adminPage.goto(`${orgBase}/products?q=${encodeURIComponent(product.sku)}`);
    await adminPage.getByRole("link", { name: product.name, exact: true }).click();
    const edit = adminPage.getByRole("dialog", { name: "상품 수정" });
    await expect(edit.getByRole("textbox", { name: /^상품명/ })).toBeFocused();
    const skuBox = edit.getByRole("textbox", { name: /^SKU/ });
    await expect(skuBox).toHaveAttribute("readonly", "");
    await expect(skuBox).toHaveValue(product.sku);
    await expect(edit.getByText("입고·주문 이력이 있어 SKU를 바꿀 수 없습니다.")).toBeVisible();
    await expect(edit.getByRole("button", { name: "삭제" })).toHaveCount(0);

    // 사용 안 함으로 바꾼다(예약이 없다). 초안은 저장돼 있다.
    await edit.getByRole("button", { name: "사용 안 함으로 바꾸기" }).click();
    await expect(edit.getByRole("button", { name: "사용으로 바꾸기" })).toBeVisible();
    await edit.getByRole("button", { name: "취소" }).click();
    expect((await admin.productBySku(product.sku))!.is_active).toBe(false);

    // 영업 담당이 초안을 확정하려 하면 막힌다: 알림과 품목 행의 문구, 초안은 그대로다.
    const salesPage = await pageAs("sales");
    await salesPage.goto(`${orgBase}/orders/${draft.id}`);
    // 확정하기 전에도 품목 행이 사용 안 함이라고 말하고, 판매 가능 (참고) 숫자는 사라지지 않는다.
    await expect(salesPage.getByText("사용 안 함 상품입니다. 행을 지우거나 다른 상품으로 바꾸세요.")).toBeVisible();
    await expect(salesPage.getByRole("textbox", { name: `1행 ${product.sku} 수량` })).toHaveValue("2");
    await salesPage.getByRole("button", { name: "주문 확정" }).click();
    const alert = salesPage.getByRole("alert").filter({ hasText: "사용 안 함 상품이 있어 확정하지 못했습니다 (1개 품목)" });
    await expect(alert).toBeVisible();
    await expect(alert).toBeFocused();
    await expect(salesPage.getByText("사용 안 함 상품입니다. 행을 지우거나 다른 상품으로 바꾸세요.")).toBeVisible();
    expect((await sales.order(draft.id)).status).toBe("DRAFT");

    // 상품을 다시 사용으로 바꾸면 같은 초안이 확정된다.
    await admin.updateProduct(product.id, { is_active: true });
    await salesPage.reload();
    await salesPage.getByRole("button", { name: "주문 확정" }).click();
    await expect(salesPage.getByRole("heading", { level: 1, name: `주문 ${draft.order_no} 확정` })).toBeVisible();
  } finally {
    // 다시 켜 두지 않으면 재고 목록에서 빠져 다른 테스트의 idleProducts가 이 상품을 못 본다.
    await admin.updateProduct(product.id, { is_active: true });
    const latest = await sales.order(draft.id);
    if (latest.status === "DRAFT") await sales.deleteDraft(latest);
  }
});

test("영업 담당과 창고 담당은 상품 화면에 들어올 수 없고 메뉴에도 없다", async ({ pageAs }) => {
  for (const role of ["sales", "warehouse"] as const) {
    const page = await pageAs(role);
    await page.goto(`${orgBase}/products`);
    await expect(page.getByRole("heading", { level: 1, name: "이 작업을 할 권한이 없습니다" })).toBeVisible();
    await expect(page.getByRole("navigation", { name: "업무 메뉴" }).first().getByRole("link", { name: "상품" })).toHaveCount(0);
  }
});

test("390px: 목록 행은 두 줄이고 등록은 전체 화면 시트이며 가로 스크롤이 없다", async ({ pageAs }) => {
  const page = await pageAs("admin");
  await page.setViewportSize(mobileViewport);
  await page.goto(`${orgBase}/products`);
  await expect(page.getByRole("heading", { level: 1, name: "상품" })).toBeVisible();
  await expectNoHorizontalScroll(page);
  const create = page.getByRole("button", { name: "상품 등록" });
  await expect(create).toBeVisible();
  const box = (await create.boundingBox())!;
  expect(box.width).toBeGreaterThan(300);

  await create.click();
  const sheet = page.getByRole("dialog", { name: "상품 등록" });
  await expect(sheet.getByRole("textbox", { name: /^SKU/ })).toBeFocused();
  const sheetBox = (await sheet.boundingBox())!;
  expect(sheetBox.width).toBeGreaterThanOrEqual(389);
  expect(sheetBox.height).toBeGreaterThanOrEqual(843);
  await sheet.getByRole("button", { name: "닫기" }).click();
  await expect(sheet).toBeHidden();
  await expect(create).toBeFocused();
});
