import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import { AccessState, CsrfAlert, OrganizationRevoked, SessionExpired } from "./access-state";

const classes = (element: Element) => element.className.split(/\s+/);

test("403 ROLE_REQUIRED: 제목, 누가 할 수 있는지, 지원 정보 펼침 안의 코드, 허용된 목록 링크, 포커스는 제목", () => {
  render(
    <AccessState kind="forbidden" message="입고 등록은 관리자와 창고 담당만 할 수 있습니다."
      href="/o/org-1/inventory" linkLabel="재고 목록으로 돌아가기" />,
  );
  const title = screen.getByRole("heading", { level: 1, name: "이 작업을 할 권한이 없습니다" });
  expect(document.activeElement).toBe(title);
  expect(title.getAttribute("tabindex")).toBe("-1");
  expect(title.id).toBe("page-title");
  expect(screen.getByText("입고 등록은 관리자와 창고 담당만 할 수 있습니다.")).not.toBeNull();
  // 코드와 상태는 [지원 정보] 안에 있고 닫힌 채로 시작한다.
  const details = screen.getByText("지원 정보").closest("details")!;
  expect(details.hasAttribute("open")).toBe(false);
  expect(details.textContent).toContain("ROLE_REQUIRED · 403");
  expect(classes(screen.getByText("ROLE_REQUIRED · 403"))).toEqual(expect.arrayContaining(["font-mono", "text-mono-sm"]));
  expect(screen.getByRole("link", { name: "재고 목록으로 돌아가기" }).getAttribute("href")).toBe("/o/org-1/inventory");
});

test("404: 고정 문구와 목록 링크만 있고 찾던 대상의 정보를 보이지 않는다", () => {
  render(<AccessState kind="not-found" href="/o/org-1/orders" linkLabel="주문 목록으로 돌아가기" message="SO-2026-001284 주문" />);
  const title = screen.getByRole("heading", { level: 1, name: "찾을 수 없는 페이지입니다" });
  expect(document.activeElement).toBe(title);
  expect(screen.getByText("주소가 바뀌었거나 볼 수 있는 범위 밖입니다.")).not.toBeNull();
  expect(screen.getByText("NOT_FOUND · 404")).not.toBeNull();
  expect(screen.getByRole("link", { name: "주문 목록으로 돌아가기" }).getAttribute("href")).toBe("/o/org-1/orders");
  // 어떤 값을 넘겨도 대상의 정보(주문 번호 등)는 나오지 않는다.
  expect(document.body.textContent).not.toContain("SO-2026-001284");
});

test("403에서 지원 정보를 누르면 펼쳐진다", async () => {
  const user = userEvent.setup();
  render(<AccessState kind="forbidden" message="x" href="/o/org-1/inventory" linkLabel="돌아가기" />);
  await user.click(screen.getByText("지원 정보"));
  expect(screen.getByText("지원 정보").closest("details")!.hasAttribute("open")).toBe(true);
});

test("세션 만료: 제품명과 제목과 문구와 로그인 하나이고 포커스는 제목이다", () => {
  render(<SessionExpired />);
  const title = screen.getByRole("heading", { level: 1, name: "로그인이 만료됐습니다" });
  expect(document.activeElement).toBe(title);
  expect(screen.getByRole("banner").textContent).toContain("SmartFlow ERP");
  expect(screen.getByText("보안을 위해 화면의 업무 데이터를 지웠습니다. 다시 로그인하세요.")).not.toBeNull();
  expect(screen.getByText("AUTH_REQUIRED · 403")).not.toBeNull();
  const login = screen.getByRole("link", { name: "로그인" });
  expect(login.getAttribute("href")).toBe("/login");
  // accent는 이 버튼 하나다.
  expect(document.querySelectorAll(".bg-accent")).toHaveLength(1);
  expect(classes(login)).toContain("bg-accent");
  expect(screen.getByRole("link", { name: "본문으로 건너뛰기" }).getAttribute("href")).toBe("#main");
  expect(screen.getByRole("main").getAttribute("aria-labelledby")).toBe(title.id);
});

test("CSRF 알림: 제목, 본문, 다시 제출, 지원 정보, 포커스는 알림이다", async () => {
  const user = userEvent.setup();
  const resubmit = vi.fn();
  render(<><input aria-label="입력" /><CsrfAlert onResubmit={resubmit} /></>);
  const alert = screen.getByRole("alert");
  expect(document.activeElement).toBe(alert);
  expect(alert.getAttribute("data-tone")).toBe("warning");
  expect(screen.getByText("요청을 확인하지 못했습니다")).not.toBeNull();
  expect(screen.getByText("세션 정보를 다시 준비했습니다. 입력은 그대로이니 한 번 더 제출하세요.")).not.toBeNull();
  expect(screen.getByText("CSRF_FAILED · 403")).not.toBeNull();
  expect(screen.getByText("지원 정보").closest("details")!.hasAttribute("open")).toBe(false);
  await user.click(screen.getByRole("button", { name: "다시 제출" }));
  expect(resubmit).toHaveBeenCalledTimes(1);
  // 입력은 그대로 있다.
  expect(screen.getByLabelText("입력")).not.toBeNull();
});

test("CSRF 알림의 다시 제출은 제출 중에 다시 눌리지 않는다", async () => {
  const user = userEvent.setup();
  const resubmit = vi.fn();
  render(<CsrfAlert onResubmit={resubmit} loading />);
  await user.click(screen.getByRole("button", { name: "다시 제출" }));
  expect(resubmit).not.toHaveBeenCalled();
});

test("이 조직의 소속이 비활성이면 셸 없이 제목, 설명, 코드와 [조직 선택으로] 하나뿐이다(1.0 기능 5, D4)", () => {
  render(<OrganizationRevoked />);
  const title = screen.getByRole("heading", { level: 1, name: "이 조직에 접근할 수 없습니다" });
  expect(document.activeElement).toBe(title);
  expect(screen.getByText("이 조직에서 비활성으로 바뀐 계정입니다. 다른 조직의 접근은 바뀌지 않습니다.")).not.toBeNull();
  expect(screen.getByText("MEMBERSHIP_INACTIVE · 403")).not.toBeNull();
  const link = screen.getByRole("link", { name: "조직 선택으로" });
  expect(link.getAttribute("href")).toBe("/organizations");
  expect(classes(link)).toContain("bg-accent");
  // 셸(내비, 조직 이름, 역할)은 없다. 제품 이름만 남는다.
  expect(screen.queryByRole("navigation")).toBeNull();
  expect(screen.getByText("SmartFlow ERP")).not.toBeNull();
});
