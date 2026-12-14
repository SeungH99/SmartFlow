import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import type { ApiClient } from "./helpers/api";
import { expectNoHorizontalScroll, mobileViewport, orgBase } from "./helpers/ui";

// 2.0 I-8 (이슈 #99): 발주 승인(간단한 전자결재). 창고 담당이 승인 요청하고 관리자가 승인하는 흐름(1440과 390), 반려와 다시 작성.
// 승인 기준 금액은 조직 값이고 CI의 DB(seed_demo)에는 없다. 그래서 테스트가 직접 정하고(관리자의 [승인 기준] 대화상자 또는 API) 끝나면 원래 값으로 되돌린다.
// 공급처는 지우는 기능이 없어 끝에 사용 안 함으로, 확정된 발주는 취소, 초안은 삭제한다(반려된 발주는 이력으로 남는다). API 쪽(판정, 전이, 권한, 동시성)은 백엔드 테스트가 맡는다.

const lowThreshold = 1000;

function uniqueName(): string {
  return `E2E 승인 ${Date.now().toString(36)}`;
}

async function addLine(page: Page, sku: string, quantity: string, cost: string) {
  await page.getByRole("button", { name: /^SKU 검색/ }).click();
  const picker = page.getByRole("dialog", { name: "SKU 선택" });
  await picker.getByRole("combobox", { name: "SKU 또는 상품명 검색" }).fill(sku);
  await expect(picker.getByRole("option")).toHaveCount(1);
  await expect(picker.getByRole("listbox")).not.toHaveAttribute("aria-busy", "true");
  await picker.getByRole("option").first().click();
  await expect(picker).toBeHidden();
  await page.getByRole("button", { name: "품목 추가" }).click();
  const quantityBox = page.getByRole("textbox", { name: new RegExp(`^${sku} 수량|^수량`) }).first();
  await expect(quantityBox).toBeFocused();
  await quantityBox.fill(quantity);
  await page.getByRole("textbox", { name: new RegExp(`^${sku} 단가|^단가`) }).first().fill(cost);
}

async function cleanUp(warehouse: ApiClient, poIds: string[], supplierName: string, original: number | null, admin: ApiClient) {
  for (const id of poIds) {
    const po = await warehouse.purchaseOrder(id).catch(() => null);
    if (!po) continue;
    if (po.status === "ORDERED") await warehouse.cancelPurchaseOrder(po);
    else if (po.status === "PENDING_APPROVAL") await warehouse.withdrawPurchaseOrder(po).then((draft) => warehouse.deletePurchaseOrderDraft(draft as { id: string; version: number }));
    else if (po.status === "DRAFT") await warehouse.deletePurchaseOrderDraft(po);
  }
  const supplier = await warehouse.supplierByName(supplierName);
  if (supplier) await warehouse.deactivateSupplier(supplier.id);
  await admin.setPurchaseApprovalThreshold(original);
}

test("창고 담당이 승인을 요청하고 관리자가 승인하면 발주됨이 된다(1440)", async ({ pageAs, apiAs }) => {
  const warehouse = await apiAs("warehouse");
  const admin = await apiAs("admin");
  const original = await admin.purchaseApprovalThreshold();
  const name = uniqueName();
  const [first] = await warehouse.balances();
  const poIds: string[] = [];
  try {
    await warehouse.registerSupplier(name);

    // ---- 관리자: [승인 기준] 대화상자로 기준을 정한다(창고 담당에게는 이 버튼이 없다) ----
    const adminPage = await pageAs("admin");
    await adminPage.goto(`${orgBase}/purchase-orders`);
    await adminPage.getByRole("button", { name: "승인 기준" }).click();
    const dialog = adminPage.getByRole("dialog", { name: "승인 기준" });
    const field = dialog.getByRole("textbox", { name: "승인이 필요한 금액" });
    await expect(field).toBeVisible();
    await field.fill("5.5");
    await dialog.getByRole("button", { name: "저장" }).click();
    await expect(dialog.getByText("숫자만 입력하세요(예: 5,000,000)").first()).toBeVisible();
    await field.fill("1,000");
    await dialog.getByRole("button", { name: "저장" }).click();
    await expect(dialog).toBeHidden();
    await expect(adminPage.getByText("승인 기준을 바꿨습니다")).toBeVisible();
    expect(await admin.purchaseApprovalThreshold()).toBe(lowThreshold);

    // ---- 창고 담당: 초안을 쓰고 [승인 요청] ----
    const page = await pageAs("warehouse");
    await page.goto(`${orgBase}/purchase-orders`);
    await expect(page.getByRole("button", { name: "승인 기준" })).toHaveCount(0);
    await page.goto(`${orgBase}/purchase-orders/new`);
    await page.getByRole("combobox", { name: /^공급처/ }).selectOption({ label: name });
    await addLine(page, first.product.sku, "12", "3300");
    await page.getByRole("button", { name: "초안 저장" }).click();
    await page.waitForURL(/\/purchase-orders\/[0-9a-f-]{36}$/);
    const poId = page.url().split("/").pop()!;
    poIds.push(poId);
    // 서버가 합계(39,600원)가 기준(1,000원)을 넘는다고 알려 주므로 주 동작의 라벨이 [승인 요청]이다.
    await expect(page.getByRole("button", { name: "승인 요청" })).toBeVisible();
    await expect(page.getByRole("button", { name: "발주 확정" })).toHaveCount(0);
    await page.getByRole("button", { name: "승인 요청" }).click();
    await expect(page.locator('[data-status="PENDING_APPROVAL"]').first()).toBeVisible();
    await expect(page.getByText("승인을 요청했습니다", { exact: true })).toBeVisible();
    await expect(page.getByText("승인 대기 중입니다")).toBeVisible();
    await expect(page.getByRole("button", { name: "철회" })).toBeVisible();
    await expect(page.getByRole("button", { name: "승인", exact: true })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "입고 등록" })).toHaveCount(0);
    const history = page.locator('[data-slot="po-history"] tbody tr');
    await expect(history.nth(0)).toContainText("승인 요청");
    await expect(history.nth(0)).toContainText("합계 39,600원 (승인 기준 1,000원 초과)");
    expect(await warehouse.purchaseOrder(poId)).toMatchObject({ status: "PENDING_APPROVAL", total_amount: 39600 });
    await expectNoHorizontalScroll(page);

    // ---- 관리자: 대시보드의 「승인 대기」 영역에서 들어가 [승인] ----
    await adminPage.goto(`${orgBase}/dashboard`);
    const area = adminPage.locator("[data-area=pendingApproval]");
    await expect(area.getByRole("heading", { level: 2 })).toContainText("승인 대기");
    const saved = await warehouse.purchaseOrder(poId);
    await area.getByRole("link", { name: saved.po_no }).click();
    await adminPage.waitForURL(new RegExp(`/purchase-orders/${poId}$`));
    await expect(adminPage.getByText("승인 요청을 기다리고 있습니다")).toBeVisible();
    await expect(adminPage.getByText(/합계 39,600원이 승인 기준 1,000원을 넘었습니다/)).toBeVisible();
    await expect(adminPage.getByRole("button", { name: "반려" })).toBeVisible();
    await adminPage.getByRole("button", { name: "승인", exact: true }).click();
    await expect(adminPage.locator('[data-status="ORDERED"]').first()).toBeVisible();
    await expect(adminPage.getByText("발주를 승인했습니다")).toBeVisible();
    await expect(adminPage.getByRole("button", { name: "입고 등록" })).toBeVisible();
    const adminHistory = adminPage.locator('[data-slot="po-history"] tbody tr');
    await expect(adminHistory.nth(0)).toContainText("승인");
    await expect(adminHistory.nth(0)).toContainText("승인 → 발주됨");
    await expect(adminHistory.nth(0)).not.toContainText("본인 승인");
    expect((await warehouse.purchaseOrder(poId)).status).toBe("ORDERED");
    await expectNoHorizontalScroll(adminPage);

    // 승인한 발주는 영역에서 빠진다.
    await adminPage.goto(`${orgBase}/dashboard`);
    await expect(adminPage.locator("[data-area=pendingApproval]").getByRole("link", { name: saved.po_no })).toHaveCount(0);
  } finally {
    await cleanUp(warehouse, poIds, name, original, admin);
  }
});

test("390px: 승인 요청 -> 승인 대기 필터 -> 승인(하단 고정 바), 가로 스크롤이 없다", async ({ pageAs, apiAs }) => {
  const warehouse = await apiAs("warehouse");
  const admin = await apiAs("admin");
  const original = await admin.purchaseApprovalThreshold();
  const name = uniqueName();
  const [first] = await warehouse.balances();
  const poIds: string[] = [];
  try {
    await admin.setPurchaseApprovalThreshold(lowThreshold);
    const supplier = (await warehouse.registerSupplier(name)) as { id: string };
    const draft = await warehouse.createDraftPurchaseOrder(supplier.id, [{ productId: first.product.id, quantity: 5, unitCost: 4000 }]);
    poIds.push(draft.id);

    const page = await pageAs("warehouse");
    await page.setViewportSize(mobileViewport);
    await page.goto(`${orgBase}/purchase-orders/${draft.id}`);
    const request = page.getByRole("button", { name: "승인 요청" });
    await expect(request).toBeVisible();
    // 주 동작은 하단 고정 바에 있다.
    const box = (await request.boundingBox())!;
    expect(box.y + box.height).toBeGreaterThan(mobileViewport.height - 120);
    await request.click();
    await expect(page.locator('[data-status="PENDING_APPROVAL"]').first()).toBeVisible();
    await expect(page.getByText("승인 대기 중입니다")).toBeVisible();
    await expect(page.getByRole("button", { name: "철회" })).toBeVisible();
    await expectNoHorizontalScroll(page);

    const adminPage = await pageAs("admin");
    await adminPage.setViewportSize(mobileViewport);
    await adminPage.goto(`${orgBase}/purchase-orders?status=PENDING_APPROVAL`);
    await expect(adminPage.getByRole("link", { name: "발주 만들기" })).toBeVisible();
    await expect(adminPage.getByRole("button", { name: "승인 기준" })).toBeVisible();
    await expectNoHorizontalScroll(adminPage);
    await adminPage.locator("tbody tr").filter({ hasText: draft.po_no.slice(-6) }).first().getByRole("link").first().click();
    await adminPage.waitForURL(new RegExp(`/purchase-orders/${draft.id}$`));
    await expect(adminPage.getByText("승인 요청을 기다리고 있습니다")).toBeVisible();
    const approve = adminPage.getByRole("button", { name: "승인", exact: true });
    const approveBox = (await approve.boundingBox())!;
    expect(approveBox.y + approveBox.height).toBeGreaterThan(mobileViewport.height - 120);
    await approve.click();
    await expect(adminPage.locator('[data-status="ORDERED"]').first()).toBeVisible();
    await expectNoHorizontalScroll(adminPage);
    expect((await warehouse.purchaseOrder(draft.id)).status).toBe("ORDERED");
  } finally {
    await cleanUp(warehouse, poIds, name, original, admin);
  }
});

test("관리자가 사유를 적어 반려하면 창고 담당이 사유를 읽고 [다시 작성]으로 같은 품목의 새 초안을 만든다", async ({ pageAs, apiAs }) => {
  const warehouse = await apiAs("warehouse");
  const admin = await apiAs("admin");
  const original = await admin.purchaseApprovalThreshold();
  const name = uniqueName();
  const [first] = await warehouse.balances();
  const poIds: string[] = [];
  try {
    await admin.setPurchaseApprovalThreshold(lowThreshold);
    const supplier = (await warehouse.registerSupplier(name)) as { id: string };
    const created = await warehouse.createDraftPurchaseOrder(supplier.id, [{ productId: first.product.id, quantity: 7, unitCost: 4000 }]);
    poIds.push(created.id);
    const requested = await warehouse.submitPurchaseOrder(created);
    expect(requested.status).toBe("PENDING_APPROVAL");

    // ---- 관리자: 사유가 비면 보내지 않고, 적으면 반려 ----
    const adminPage = await pageAs("admin");
    await adminPage.goto(`${orgBase}/purchase-orders/${created.id}`);
    const reject = adminPage.getByRole("button", { name: "반려" });
    await reject.click();
    const dialog = adminPage.getByRole("dialog", { name: "발주 반려" });
    await dialog.getByRole("button", { name: "반려" }).click();
    await expect(dialog.getByText("반려 사유를 입력하세요").first()).toBeVisible();
    expect((await warehouse.purchaseOrder(created.id)).status).toBe("PENDING_APPROVAL");
    const reason = "단가가 지난 발주보다 높습니다.";
    await dialog.getByRole("textbox", { name: /^반려 사유/ }).fill(reason);
    await dialog.getByRole("button", { name: "반려" }).click();
    await expect(dialog).toBeHidden();
    await expect(adminPage.locator('[data-status="REJECTED"]').first()).toBeVisible();
    await expect(adminPage.getByText("발주를 반려했습니다")).toBeVisible();
    await expect(adminPage.locator('[data-slot="po-history"] tbody tr').nth(0)).toContainText(`사유: ${reason}`);

    // ---- 창고 담당: 반려 사유를 읽고 [다시 작성] ----
    const page = await pageAs("warehouse");
    await page.goto(`${orgBase}/purchase-orders/${created.id}`);
    await expect(page.getByText("반려됐습니다")).toBeVisible();
    await expect(page.getByText(`사유: ${reason}`).first()).toBeVisible();
    await expect(page.getByRole("button", { name: "승인", exact: true })).toHaveCount(0);
    await page.getByRole("link", { name: "다시 작성" }).click();
    await page.waitForURL(new RegExp(`/purchase-orders/new\\?from=${created.id}$`));
    await expect(page.getByRole("heading", { level: 1, name: "발주 작성" })).toBeVisible();
    await expect(page.getByRole("textbox", { name: new RegExp(`^${first.product.sku} 수량`) })).toHaveValue("7");
    await expect(page.getByRole("combobox", { name: /^공급처/ })).toHaveValue(supplier.id);
    await page.getByRole("button", { name: "초안 저장" }).click();
    await page.waitForURL(/\/purchase-orders\/[0-9a-f-]{36}$/);
    const newId = page.url().split("/").pop()!;
    poIds.push(newId);
    expect(newId).not.toBe(created.id);
    expect(await warehouse.purchaseOrder(newId)).toMatchObject({ status: "DRAFT", total_amount: 28000 });
    // 반려된 발주는 이력으로 그대로 남는다.
    expect((await warehouse.purchaseOrder(created.id)).status).toBe("REJECTED");
  } finally {
    await cleanUp(warehouse, poIds, name, original, admin);
  }
});
