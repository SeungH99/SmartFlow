import { expect, test } from "./fixtures";
import { orgAId } from "./helpers/env";
import { expectNoHorizontalScroll, mobileViewport, orgBase } from "./helpers/ui";

// 1.0 기능 5 (이슈 #66): 관리자가 구성원을 추가하면 임시 비밀번호가 한 번 보이고, 그 사람은 임시 비밀번호로 로그인해 /password에서 바꾸기 전에는
// 다른 화면과 API를 쓸 수 없으며, 바꾸면 첫 화면으로 간다. 관리자가 그 사람을 비활성으로 바꾸면 다음 요청부터 「이 조직에 접근할 수 없습니다」다.
// 구성원을 지우는 기능은 없다. 테스트가 만든 구성원은 끝에 비활성으로 돌려 둔다(데모 초기화가 방문자 계정을 지운다).
// API 쪽(멱등, 조직 격리, 권한, 마지막 관리자 동시성, 임시 비밀번호가 저장되지 않음)은 백엔드 테스트가 맡는다.

const newPassword = "Fresh-Pass-5921-xy";

function uniqueUsername(): string {
  return `e2e.${Date.now().toString(36)}`;
}

test("관리자가 구성원을 추가하고 임시 비밀번호로 로그인한 사람이 바꾸기 전에는 막히고, 바꾼 뒤에 접근하며, 비활성이 다음 요청부터 반영된다", async ({ pageAs, browser }) => {
  const username = uniqueUsername();
  const admin = await pageAs("admin");

  // ---- 구성원 화면: 설정 묶음의 구성원이 현재 항목이다 ----
  await admin.goto(`${orgBase}/members`);
  await expect(admin.getByRole("heading", { level: 1, name: "구성원" })).toBeVisible();
  const nav = admin.getByRole("navigation", { name: "업무 메뉴" }).first();
  await expect(nav.getByRole("link", { name: "구성원" })).toHaveAttribute("aria-current", "page");
  await expect(admin.locator("tr[data-member-username='admin-a']")).toContainText("본인 계정은 역할과 상태를 바꿀 수 없습니다");
  // 공개 데모 계정은 모두가 함께 쓰므로 버튼 대신 이유만 있다(서버도 403 DEMO_ACCOUNT_PROTECTED로 막는다).
  const demoRow = admin.locator("tr[data-member-username='sales-a']");
  await expect(demoRow).toContainText("공개 데모 계정은 바꿀 수 없습니다");
  await expect(demoRow.getByRole("button")).toHaveCount(0);

  // ---- 추가: 빈 칸은 보내지 않고, 이미 있는 아이디는 칸 오류, 보내면 임시 비밀번호가 한 번 보인다 ----
  const add = admin.getByRole("button", { name: "구성원 추가" });
  await add.click();
  const dialog = admin.getByRole("dialog", { name: "구성원 추가" });
  await expect(dialog.getByRole("textbox", { name: /^아이디/ })).toBeFocused();
  await dialog.getByRole("button", { name: "추가" }).click();
  await expect(dialog.getByRole("alert").filter({ hasText: "아이디를 입력하세요" })).toBeVisible();
  await expect(dialog.getByRole("button", { name: "추가" })).toBeFocused();

  await dialog.getByRole("textbox", { name: /^아이디/ }).fill("sales-a");
  await dialog.getByRole("textbox", { name: /^이름/ }).fill("중복 확인");
  await dialog.getByRole("radio", { name: "영업 담당" }).check();
  await dialog.getByRole("button", { name: "추가" }).click();
  await expect(dialog.getByText("이미 쓰고 있는 아이디입니다")).toBeVisible();

  await dialog.getByRole("textbox", { name: /^아이디/ }).fill(username);
  await dialog.getByRole("textbox", { name: /^이름/ }).fill("윤민지");
  await dialog.getByRole("textbox", { name: /^부서/ }).fill("영업팀");
  await dialog.getByRole("button", { name: "추가" }).click();

  const secret = admin.getByRole("dialog", { name: "임시 비밀번호가 만들어졌습니다" });
  await expect(secret).toBeVisible();
  await expect(secret.getByRole("button", { name: "복사" })).toBeFocused();
  const temporaryPassword = (await secret.locator("[data-slot=temporary-password]").innerText()).trim();
  expect(temporaryPassword).toMatch(/^[A-Za-z0-9]{4}-[A-Za-z0-9]{4}-[A-Za-z0-9]{4}$/);
  // Esc와 배경 클릭으로는 닫히지 않고 [닫기]로만 닫힌다. 닫으면 목록 맨 위에 새 행이 보이고 포커스는 [구성원 추가]로 돌아간다.
  await admin.keyboard.press("Escape");
  await expect(secret).toBeVisible();
  await secret.getByRole("button", { name: "닫기" }).click();
  await expect(secret).toBeHidden();
  await expect(add).toBeFocused();
  const row = admin.locator("tbody tr").first();
  await expect(row).toContainText("윤민지");
  await expect(row).toContainText(username);
  await expect(row).toContainText("영업 담당");
  await expect(row).toContainText("영업팀");
  // 비밀번호는 다시 볼 수 없다.
  await expect(admin.getByText(temporaryPassword)).toHaveCount(0);

  // ---- 새 구성원: 임시 비밀번호로 로그인하면 /password로 가고, 다른 화면과 API는 막힌다 ----
  const context = await browser.newContext();
  try {
    const member = await context.newPage();
    await member.goto("/login");
    await member.getByLabel("계정").fill(username);
    await member.getByRole("textbox", { name: "비밀번호" }).fill(temporaryPassword);
    await member.getByRole("button", { name: "로그인" }).click();
    await member.waitForURL(/\/password$/);
    await expect(member.getByRole("heading", { level: 1, name: "비밀번호 변경" })).toBeVisible();
    await expect(member.getByText("임시 비밀번호로 로그인했습니다")).toBeVisible();
    // SideNav가 없고 [로그아웃]만 있다. 열면 포커스는 현재 비밀번호 칸이다.
    await expect(member.getByRole("navigation", { name: "업무 메뉴" })).toHaveCount(0);
    await expect(member.getByRole("button", { name: "로그아웃" })).toBeVisible();
    await expect(member.getByLabel(/^현재 비밀번호\(임시\)/)).toBeFocused();

    // 주소로 조직 화면을 열어도 /password로 돌아오고, API는 서버가 403 PASSWORD_CHANGE_REQUIRED로 막는다.
    await member.goto(`${orgBase}/orders`);
    await member.waitForURL(/\/password$/);
    const blocked = await member.request.get(`/api/v1/organizations/${orgAId}/orders/`);
    expect(blocked.status()).toBe(403);
    expect((await blocked.json()).code).toBe("PASSWORD_CHANGE_REQUIRED");
    expect((await member.request.get("/api/v1/auth/session/")).status()).toBe(200);

    // 확인이 다르면 보내지 않고, 현재 비밀번호가 틀리면 알림과 칸 오류이며 입력은 그대로다.
    const current = member.getByLabel(/^현재 비밀번호\(임시\)/);
    const next = member.getByLabel(/^새 비밀번호 \S*필수/);
    const confirm = member.getByLabel(/^새 비밀번호 확인/);
    await current.fill(temporaryPassword);
    await next.fill(newPassword);
    await confirm.fill(`${newPassword}x`);
    await member.getByRole("button", { name: "비밀번호 변경" }).click();
    await expect(member.getByRole("alert").filter({ hasText: "새 비밀번호가 서로 다릅니다" })).toBeVisible();
    await expect(member).toHaveURL(/\/password$/);

    await current.fill("not-the-password");
    await confirm.fill(newPassword);
    await member.getByRole("button", { name: "비밀번호 변경" }).click();
    await expect(member.getByText("현재 비밀번호가 맞지 않습니다").first()).toBeVisible();
    await expect(member.getByText("현재 비밀번호를 다시 입력하세요")).toBeVisible();
    await expect(next).toHaveValue(newPassword);

    // 규칙에 맞지 않는 새 비밀번호는 서버의 문구가 칸에 붙는다.
    await current.fill(temporaryPassword);
    await next.fill("short1!");
    await confirm.fill("short1!");
    await member.getByRole("button", { name: "비밀번호 변경" }).click();
    await expect(member.getByText("비밀번호는 10자 이상이어야 합니다.")).toBeVisible();

    // 바꾸면 첫 화면(대시보드)으로 간다. 같은 세션으로 API가 열린다.
    await next.fill(newPassword);
    await confirm.fill(newPassword);
    await member.getByRole("button", { name: "비밀번호 변경" }).click();
    await member.waitForURL(new RegExp(`/o/${orgAId}/dashboard`));
    await expect(member.getByRole("heading", { level: 1, name: "대시보드" })).toBeVisible();
    expect((await member.request.get(`/api/v1/organizations/${orgAId}/orders/`)).status()).toBe(200);
    // 영업 담당이라 구성원 메뉴는 없고 주소로 열면 403 접근 상태다. /password는 이제 첫 화면으로 돌려보낸다.
    await expect(member.getByRole("navigation", { name: "업무 메뉴" }).first().getByRole("link", { name: "구성원" })).toHaveCount(0);
    await member.goto(`${orgBase}/members`);
    await expect(member.getByRole("heading", { level: 1, name: "이 작업을 할 권한이 없습니다" })).toBeVisible();
    await member.goto("/password");
    await member.waitForURL(new RegExp(`/o/${orgAId}/dashboard`));

    // 옛 임시 비밀번호는 쓸 수 없고 새 비밀번호로 로그인된다.
    const again = await browser.newContext();
    try {
      const page = await again.newPage();
      await page.goto("/login");
      await page.getByLabel("계정").fill(username);
      await page.getByRole("textbox", { name: "비밀번호" }).fill(temporaryPassword);
      await page.getByRole("button", { name: "로그인" }).click();
      await expect(page.getByText("계정 또는 비밀번호가 맞지 않습니다")).toBeVisible();
      await page.getByRole("textbox", { name: "비밀번호" }).fill(newPassword);
      await page.getByRole("button", { name: "로그인" }).click();
      await page.waitForURL(new RegExp(`/o/${orgAId}/dashboard`));
    } finally {
      await again.close();
    }

    // ---- 비활성: 관리자가 확인 뒤 바꾸면 그 사람의 다음 요청부터 접근할 수 없다(세션은 그대로) ----
    await admin.reload();
    const memberRow = admin.locator(`tr[data-member-username='${username}']`);
    await memberRow.getByRole("button", { name: "윤민지 비활성" }).click();
    const ask = admin.getByRole("alertdialog", { name: `윤민지(${username}) 님을 비활성으로 바꿀까요?` });
    await expect(ask.getByRole("button", { name: "돌아가기" })).toBeFocused();
    await expect(ask).toContainText("지금 로그인해 있는 화면에도 바로 적용됩니다.");
    await ask.getByRole("button", { name: "비활성으로 바꾸기" }).click();
    await expect(ask).toBeHidden();
    await expect(admin.getByText("윤민지 님을 비활성으로 바꿨습니다")).toBeVisible();
    await expect(memberRow).toContainText("비활성");
    await expect(memberRow.getByRole("button", { name: "윤민지 사용으로 바꾸기" })).toBeVisible();

    const denied = await member.request.get(`/api/v1/organizations/${orgAId}/orders/`);
    expect(denied.status()).toBe(403);
    expect((await denied.json()).code).toBe("MEMBERSHIP_INACTIVE");
    expect((await member.request.get("/api/v1/auth/session/")).status()).toBe(200);
    await member.goto(`${orgBase}/orders`);
    await expect(member.getByRole("heading", { level: 1, name: "이 조직에 접근할 수 없습니다" })).toBeVisible();
    await member.getByRole("link", { name: "조직 선택으로" }).click();
    await member.waitForURL(/\/organizations$/);
    await expect(member.getByText("접근할 수 있는 조직이 없습니다")).toBeVisible();
  } finally {
    await context.close();
  }
});

test("390px: 행을 누르면 관리 시트가 열리고 추가 시트와 임시 비밀번호 시트는 전체 화면이며 가로 스크롤이 없다", async ({ pageAs }) => {
  const admin = await pageAs("admin");
  await admin.setViewportSize(mobileViewport);
  await admin.goto(`${orgBase}/members`);
  await expect(admin.getByRole("heading", { level: 1, name: "구성원" })).toBeVisible();
  await expectNoHorizontalScroll(admin);

  // 행 전체가 관리 시트를 연다. 본인 행은 이유만 보인다.
  await admin.locator("tr[data-member-username='admin-a']").getByRole("link", { name: "김서연" }).click();
  const own = admin.getByRole("dialog", { name: /\(admin-a\)$/ });
  await expect(own).toContainText("본인 계정은 역할과 상태를 바꿀 수 없습니다");
  await own.getByRole("button", { name: "닫기" }).click();
  await expect(own).toBeHidden();

  const username = uniqueUsername();
  await admin.getByRole("button", { name: "구성원 추가" }).click();
  const sheet = admin.getByRole("dialog", { name: "구성원 추가" });
  await sheet.getByRole("textbox", { name: /^아이디/ }).fill(username);
  await sheet.getByRole("textbox", { name: /^이름/ }).fill("모바일 확인");
  await sheet.getByRole("radio", { name: "창고 담당" }).check();
  await sheet.getByRole("button", { name: "추가" }).click();
  const secret = admin.getByRole("dialog", { name: "임시 비밀번호가 만들어졌습니다" });
  await expect(secret).toBeVisible();
  await expect(secret.getByRole("button")).toHaveText(["복사", "닫기"]);
  await expectNoHorizontalScroll(admin);
  await secret.getByRole("button", { name: "닫기" }).click();

  // 뒷정리: 만든 구성원을 비활성으로 돌린다.
  await admin.locator(`tr[data-member-username='${username}']`).getByRole("link", { name: "모바일 확인" }).click();
  await admin.getByRole("dialog", { name: new RegExp(`\\(${username}\\)$`) }).getByRole("button", { name: "비활성" }).click();
  await admin.getByRole("dialog", { name: /비활성으로 바꿀까요\?$/ }).getByRole("button", { name: "비활성으로 바꾸기" }).click();
  await expect(admin.locator(`tr[data-member-username='${username}']`)).toContainText("비활성");
});
