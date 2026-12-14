import { expect, test } from "./fixtures";
import { makeCsv, makeXlsx } from "./helpers/xlsx";
import { expectNoHorizontalScroll, mobileViewport, orgBase } from "./helpers/ui";

// 2.0 I-9 (이슈 #100): S10 상품과 S11 거래처의 [엑셀로 등록] -> 파일을 고르면 저장 없이 검사(오류 표) -> 고친 파일로 검사 -> [등록] -> 닫으면 목록에 보인다.
// 업로드는 compose 게이트웨이(nginx)를 거친다. 1.5MB 파일이 nginx 기본 본문 한도 1MB(HTML 413)를 넘으므로, 이 시험이 location /api/v1/의 client_max_body_size 3m을 증명한다.
// 시험이 만든 상품은 끝에 지우고(이력이 없다) 거래처는 지울 수 없어 사용 안 함으로 돌린다.
// API 쪽(압축 폭탄, 외부 엔티티, 인코딩, 멱등, 권한, 조직 격리, 경합)은 백엔드 테스트가 맡는다.

const productHeaders = ["SKU", "상품명", "기본 판매가", "기본 매입가", "안전재고"];
const customerHeaders = ["이름", "담당자", "연락처 메모"];
const mb = 1024 * 1024;

function stamp(): string {
  return Date.now().toString(36).toUpperCase();
}

test("상품을 엑셀로 등록한다: 양식 받기, 1.5MB 파일 검사의 오류 표, 고친 파일 등록, 목록 맨 위", async ({ pageAs, apiAs }) => {
  const admin = await apiAs("admin");
  const id = stamp();
  const skus = [`E2E-IMP-${id}-1`, `E2E-IMP-${id}-2`, `E2E-IMP-${id}-3`];
  const page = await pageAs("admin");
  try {
    await page.goto(`${orgBase}/products`);
    const opener = page.getByRole("button", { name: "엑셀로 등록" });
    await expect(page.locator("[data-slot=page-head] button")).toHaveText(["엑셀로 등록", "상품 등록"]);
    await opener.click();
    const dialog = page.getByRole("dialog", { name: "상품 일괄 등록" });
    await expect(dialog.getByText("1 / 3 · 파일 선택")).toBeVisible();
    await expect(dialog.getByRole("button", { name: "등록" })).toBeDisabled();
    // 열면 포커스는 제목이고 첫 Tab이 [파일 선택]이다.
    await expect(dialog.getByRole("heading", { name: "상품 일괄 등록" })).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(dialog.locator("input[type=file]")).toBeFocused();

    // ---- 양식 받기: 한글 파일 이름의 xlsx ----
    const [download] = await Promise.all([page.waitForEvent("download"), dialog.getByRole("link", { name: "양식 받기" }).click()]);
    expect(download.suggestedFilename()).toBe("상품_가져오기_양식.xlsx");

    // ---- 1.5MB 파일: 이미 있는 SKU(MUG-350-CR)가 하나 들어 있어 오류 표가 나온다 ----
    const bad = makeXlsx(
      [productHeaders, [skus[0], "E2E 수건", 8900, 5600, 10], ["MUG-350-CR", "이미 있는 상품", null, null, null], [skus[2], "E2E 접시", null, null, null]],
      1.5 * mb,
    );
    expect(bad.length).toBeGreaterThan(1.4 * mb);
    expect(bad.length).toBeLessThan(2 * mb);
    const fileBox = dialog.locator("input[type=file]");
    // 사람은 파일 선택을 눌러 포커스를 둔 채 고른다. setInputFiles는 포커스를 옮기지 않으므로 먼저 둔다.
    await fileBox.focus();
    await fileBox.setInputFiles({ name: "상품_일괄등록.xlsx", mimeType: "application/octet-stream", buffer: bad });
    await expect(dialog.getByText("2 / 3 · 검증 결과")).toBeVisible();
    await expect(dialog.locator("[data-slot=import-summary]")).toHaveText("오류 1개 · 데이터 3행 · 아무것도 등록하지 않았습니다. 고친 파일을 다시 올려 주세요.");
    const errorRow = dialog.getByRole("region", { name: "검증 오류" }).getByRole("row").nth(1);
    await expect(errorRow).toContainText("3");
    await expect(errorRow).toContainText("SKU");
    await expect(errorRow).toContainText("이미 등록된 SKU입니다(MUG-350-CR)");
    await expect(dialog.getByRole("button", { name: "등록" })).toBeDisabled();
    // 검사는 아무것도 쓰지 않았다.
    expect(await admin.productBySku(skus[0])).toBeNull();
    // 포커스는 [다른 파일 선택]에 남는다.
    await expect(fileBox).toBeFocused();

    // ---- 고친 파일을 다시 고르면 같은 단계에서 새 결과로 바뀐다 ----
    const good = makeXlsx(
      [productHeaders, [skus[0], "E2E 수건", 8900, 5600, 10], [skus[1], "E2E 머그", 5000, null, null], [skus[2], "E2E 접시", null, null, null]],
      1.5 * mb,
    );
    await fileBox.setInputFiles({ name: "상품_일괄등록_수정.xlsx", mimeType: "application/octet-stream", buffer: good });
    await expect(dialog.locator("[data-slot=import-summary]")).toHaveText("오류 없음 · 상품 3개를 등록할 수 있습니다.");
    await expect(dialog.getByRole("region", { name: "검증 오류" })).toHaveCount(0);
    await expect(dialog.getByText(/상품_일괄등록_수정\.xlsx/)).toBeVisible();
    expect(await admin.productBySku(skus[0])).toBeNull();

    // ---- 등록 ----
    await dialog.getByRole("button", { name: "등록" }).click();
    const done = dialog.locator("[data-slot=import-done]");
    await expect(done).toContainText("상품 3개를 등록했습니다");
    await expect(done).toContainText("상품 목록에서 확인할 수 있습니다. 재고는 입고 · 재고 조정으로 채웁니다.");
    await expect(dialog.getByText("3 / 3 · 등록 결과")).toBeVisible();
    const registered = await admin.productBySku(skus[0]);
    expect(registered).not.toBeNull();
    expect(registered!.has_history).toBe(false);
    expect(registered!.default_price).toBe(8900);
    expect((await admin.balances(`E2E-IMP-${id}`)).map((balance) => [balance.on_hand, balance.reserved])).toEqual([[0, 0], [0, 0], [0, 0]]);

    // ---- 닫으면 목록이 다시 읽히고 포커스는 여는 버튼으로 돌아온다 ----
    await dialog.getByRole("button", { name: "닫기" }).click();
    await expect(dialog).toBeHidden();
    for (const sku of skus) await expect(page.locator("tbody tr").filter({ hasText: sku })).toHaveCount(1);
    await expect(opener).toBeFocused();
  } finally {
    for (const sku of skus) {
      const row = await admin.productBySku(sku);
      if (row) await admin.deleteProduct(row.id);
    }
  }
});

test("본문 한도: 2MB를 넘는 파일은 JSON 400이고 nginx의 3MB를 넘는 본문만 HTML 413이다", async ({ apiAs }) => {
  const admin = await apiAs("admin");
  const upload = (size: number) => ({ name: "큰 파일.xlsx", mimeType: "application/octet-stream", buffer: makeXlsx([productHeaders, ["BIG-1", "x", null, null, null]], size) });

  const overBackend = await admin.uploadFile("products/import/?dry_run=1", upload(2.5 * mb));
  expect(overBackend.status()).toBe(400);
  expect(overBackend.headers()["content-type"]).toBe("application/problem+json");
  const problem = await overBackend.json();
  expect(problem.code).toBe("INVALID_INPUT");
  expect(problem.errors[0]).toMatchObject({ field: "/file", code: "FILE_TOO_LARGE" });

  const overNginx = await admin.uploadFile("products/import/?dry_run=1", upload(3.5 * mb));
  expect(overNginx.status()).toBe(413);
  expect(overNginx.headers()["content-type"]).toContain("text/html");
});

test("거래처를 CSV로 390px 시트에서 등록한다", async ({ pageAs, apiAs }) => {
  const sales = await apiAs("sales");
  const id = stamp();
  const names = [`E2E 거래처 ${id} 가`, `E2E 거래처 ${id} 나`];
  const page = await pageAs("sales");
  await page.setViewportSize(mobileViewport);
  try {
    await page.goto(`${orgBase}/customers`);
    await expect(page.getByRole("heading", { level: 1, name: "거래처" })).toBeVisible();
    // 390px: [거래처 등록]이 위, [엑셀로 등록]이 아래이고 둘 다 전폭이다.
    await expect(page.getByRole("button", { name: "거래처 등록" })).toBeVisible();
    const opener = page.getByRole("button", { name: "엑셀로 등록" });
    await expect(opener).toBeVisible();
    await expectNoHorizontalScroll(page);
    await opener.click();
    const sheet = page.getByRole("dialog", { name: "거래처 일괄 등록" });
    await expect(sheet.getByText("1 / 3 · 파일 선택")).toBeVisible();
    // 파일 선택 버튼 높이 44px.
    const face = sheet.locator("[data-slot=file-input-face]");
    expect((await face.boundingBox())!.height).toBeGreaterThanOrEqual(44);

    const bad = makeCsv([customerHeaders, [names[0], "김담당", "+82-10-1234-5678"], ["해든유통(가상)", "", ""], [names[0], "", ""]]);
    await sheet.locator("input[type=file]").setInputFiles({ name: "거래처_일괄등록.csv", mimeType: "text/csv", buffer: bad });
    await expect(sheet.getByText("2 / 3 · 검증 결과")).toBeVisible();
    await expect(sheet.locator("[data-slot=import-summary]")).toContainText("오류 2개 · 데이터 3행");
    await expect(sheet.getByRole("region", { name: "검증 오류" })).toContainText("이미 등록된 거래처입니다(해든유통(가상))");
    await expect(sheet.getByRole("region", { name: "검증 오류" })).toContainText("파일 안에서 겹칩니다(2행과 같음)");
    await expectNoHorizontalScroll(page);

    const good = makeCsv([customerHeaders, [names[0], "김담당", "+82-10-1234-5678"], [names[1], "", ""]]);
    await sheet.locator("input[type=file]").setInputFiles({ name: "거래처_일괄등록_수정.csv", mimeType: "text/csv", buffer: good });
    await expect(sheet.locator("[data-slot=import-summary]")).toHaveText("오류 없음 · 거래처 2곳을 등록할 수 있습니다.");
    await sheet.getByRole("button", { name: "등록" }).click();
    await expect(sheet.locator("[data-slot=import-done]")).toContainText("거래처 2곳을 등록했습니다");
    await expectNoHorizontalScroll(page);
    await sheet.getByRole("button", { name: "닫기" }).first().click();
    await expect(sheet).toBeHidden();
    await expect(page.locator("tbody tr").filter({ hasText: names[1] })).toHaveCount(1);
    await expect(opener).toBeFocused();
    expect((await sales.customerByName(names[0]))?.contact_memo).toBe("+82-10-1234-5678");
  } finally {
    for (const name of names) {
      const row = await sales.customerByName(name);
      if (row) await sales.updateCustomer(row.id, { is_active: false });
    }
  }
});
