import { render, screen } from "@testing-library/react";
import { expect, test, vi } from "vitest";

vi.mock("@/lib/auth", () => ({ logout: vi.fn(), readSession: vi.fn() }));
vi.mock("@/lib/theme-actions", () => ({ setTheme: vi.fn() }));

import { LogoutButton } from "./logout-button";
import { OrganizationsUnavailable } from "./organizations-unavailable";
import { AccountPage } from "./page-ui";

function classes(element: Element) {
  return element.className.split(/\s+/);
}

test("머리글은 양 끝 배치, 44px 이상, 밑줄과 테두리가 없다", () => {
  render(<AccountPage title="조직 선택" actions={<LogoutButton />}><p>본문</p></AccountPage>);
  const header = screen.getByRole("banner");
  expect(classes(header)).toEqual(expect.arrayContaining([
    "flex", "min-h-11", "items-center", "justify-between", "px-6", "py-4", "max-md:px-4", "max-md:py-3",
  ]));
  expect(header.className).not.toMatch(/\bborder|bg-surface/);
  expect(header.textContent).toContain("SmartFlow ERP");
  expect(screen.getByRole("button", { name: "로그아웃" })).not.toBeNull();
});

test("로그인 화면의 머리글 오른쪽에는 테마 버튼 하나만 있다", () => {
  render(<AccountPage title="로그인"><p>본문</p></AccountPage>);
  const buttons = screen.getByRole("banner").querySelectorAll("button");
  expect(buttons).toHaveLength(1);
  expect(buttons[0].getAttribute("aria-label")).toBe("테마: 시스템");
});

test("조직 선택의 머리글에서는 테마 버튼이 [로그아웃] 왼쪽에 있다", () => {
  render(<AccountPage title="조직 선택" actions={<LogoutButton />}><p>본문</p></AccountPage>);
  const buttons = [...screen.getByRole("banner").querySelectorAll("button")];
  expect(buttons.map((button) => button.getAttribute("aria-label") ?? button.textContent)).toEqual(["테마: 시스템", expect.stringMatching(/^로그아웃/)]);
});

test("건너뛰기 링크는 첫 Tab 정지이고 화면 밖에 있다가 포커스를 받으면 보인다", () => {
  render(<AccountPage title="로그인"><button>계정</button></AccountPage>);
  const skip = screen.getByRole("link", { name: "본문으로 건너뛰기" });
  expect(skip.getAttribute("href")).toBe("#main");
  expect(classes(skip)).toEqual(expect.arrayContaining(["sr-only", "focus:not-sr-only"]));
  expect(screen.getByRole("main").id).toBe("main");
  // 문서 순서로 머리글의 첫 요소다.
  expect(screen.getByRole("banner").querySelector("a, button")).toBe(skip);
});

test("본문은 카드 없는 form 폭의 가운데 열이고 제목은 포커스를 받을 수 있다", () => {
  render(<AccountPage title="로그인"><p>본문</p></AccountPage>);
  const main = screen.getByRole("main");
  expect(classes(main)).toEqual(expect.arrayContaining([
    "mx-auto", "w-full", "max-w-form", "flex", "flex-col", "gap-4", "bg-canvas",
    "px-6", "pt-12", "pb-8", "max-md:px-4", "max-md:pt-6",
  ]));
  expect(main.className).not.toMatch(/\bborder|rounded|bg-surface/);
  const heading = screen.getByRole("heading", { level: 1, name: "로그인" });
  expect(heading.getAttribute("tabindex")).toBe("-1");
  expect(classes(heading)).toEqual(expect.arrayContaining(["text-page-title", "text-strong"]));
  expect(main.getAttribute("aria-labelledby")).toBe(heading.id);
});

test("돌아가기 링크는 있을 때만 제목 위에 놓인다", () => {
  const { rerender } = render(<AccountPage title="조직 선택"><p>본문</p></AccountPage>);
  expect(screen.queryByRole("link", { name: "돌아가기" })).toBeNull();

  rerender(<AccountPage title="조직 선택" backHref="/o/acme/orders#switch-organization"><p>본문</p></AccountPage>);
  const back = screen.getByRole("link", { name: "돌아가기" });
  expect(back.getAttribute("href")).toBe("/o/acme/orders#switch-organization");
  expect(back.textContent).toBe("돌아가기");
  // 화살표는 글자가 아니라 Icon(16px, 장식)이다.
  expect(back.querySelector("[data-slot='icon']")!.getAttribute("aria-hidden")).toBe("true");
  // 터치와 768px 미만에서 44px 이상이다.
  expect(classes(back)).toEqual(expect.arrayContaining(["pointer-coarse:min-h-11", "max-md:min-h-11", "self-start"]));
  const heading = screen.getByRole("heading", { level: 1 });
  expect(back.compareDocumentPosition(heading) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

test("조직 목록 조회 실패는 danger 알림, 다시 시도, 요청 ID와 시각을 보인다", () => {
  render(<OrganizationsUnavailable requestId="req_2b71c0e4" now={new Date("2026-12-03T00:02:14Z")} />);
  expect(screen.getByRole("heading", { level: 1, name: "조직 선택" })).not.toBeNull();
  const alert = screen.getByRole("alert");
  expect(alert.getAttribute("data-tone")).toBe("danger");
  expect(alert.textContent).toContain("조직 목록을 불러오지 못했습니다");
  expect(alert.textContent).toContain("로그인은 유지됩니다. 다시 시도하세요.");
  expect(alert.textContent).toContain("요청 ID req_2b71c0e4 · 2026-12-03 09:02:14");
  const retry = screen.getByRole("button", { name: "다시 시도" });
  expect(classes(retry)).toEqual(expect.arrayContaining(["rounded-btn", "bg-surface-3", "px-3"]));
  // 로그인은 유지되므로 머리글에 [로그아웃]이 있고, 그 왼쪽에 테마 버튼이 있다.
  const [themeButton, logoutButton] = [...screen.getByRole("banner").querySelectorAll("button")];
  expect(themeButton.getAttribute("aria-label")).toBe("테마: 시스템");
  expect(logoutButton.textContent).toContain("로그아웃");
});

test("요청 ID가 없으면 시각만 적고 지어내지 않는다", () => {
  render(<OrganizationsUnavailable now={new Date("2026-12-03T00:02:14Z")} />);
  const meta = screen.getByRole("alert").textContent!;
  expect(meta).not.toContain("요청 ID");
  expect(meta).toContain("2026-12-03 09:02:14");
});

test("다시 시도는 같은 주소를 다시 불러온다", async () => {
  const reload = vi.fn();
  vi.stubGlobal("location", { reload });
  render(<OrganizationsUnavailable now={new Date("2026-12-03T00:02:14Z")} />);
  screen.getByRole("button", { name: "다시 시도" }).click();
  expect(reload).toHaveBeenCalledTimes(1);
  vi.unstubAllGlobals();
});
