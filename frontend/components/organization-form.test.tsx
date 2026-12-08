import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Organization } from "@/lib/auth";
import { OrganizationForm } from "./organization-form";

const organizations: Organization[] = [
  { id: "hanbit", name: "한빛리빙(가상)", role: "WAREHOUSE" },
  { id: "nuri", name: "누리생활상사(가상)", role: "ADMIN" },
  { id: "daon", name: "다온주방(가상)", role: "SALES" },
];

const assign = vi.fn();

beforeEach(() => {
  assign.mockReset();
  vi.stubGlobal("location", { assign });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const rows = () => screen.getAllByRole("button");

test("조직마다 이름과 역할이 있는 행 버튼이고 라디오와 [조직 열기]는 없다", () => {
  render(<OrganizationForm organizations={organizations} />);

  expect(screen.queryAllByRole("radio")).toEqual([]);
  expect(screen.queryByRole("button", { name: "조직 열기" })).toBeNull();
  expect(rows().map((row) => row.textContent)).toEqual([
    "한빛리빙(가상) 창고 담당",
    "누리생활상사(가상) 관리자",
    "다온주방(가상) 영업 담당",
  ]);
  expect(screen.getByRole("button", { name: "한빛리빙(가상) 창고 담당" })).toBe(rows()[0]);
  expect(screen.getByText("작업할 조직을 고르세요.").className).toContain("text-muted");
});

test("목록은 제목에 이어진 ul이고 행은 폭 100%, 52px 이상의 secondary 버튼이다", () => {
  render(<OrganizationForm organizations={organizations} />);
  const list = screen.getByRole("list");
  expect(list.getAttribute("aria-labelledby")).toBe("page-title");
  expect(list.className).toContain("gap-2");

  for (const row of rows()) {
    const names = row.className.split(/\s+/);
    expect(names).toEqual(expect.arrayContaining(["w-full", "min-h-13", "pointer-coarse:min-h-13", "max-md:min-h-13", "justify-between", "bg-surface-3", "rounded-btn"]));
  }
  // 이름 아래 줄의 역할은 13px subtle이다.
  expect(screen.getByText("관리자").className).toContain("text-subtle");
  expect(screen.getByText("관리자").className).toContain("text-caption");
  // 오른쪽 끝의 화살표는 장식이다.
  expect(rows()[0].querySelector("svg")!.getAttribute("aria-hidden")).toBe("true");
});

test("행을 한 번 누르면 바로 그 조직의 주문 목록으로 이동한다", async () => {
  const user = userEvent.setup();
  render(<OrganizationForm organizations={organizations} />);

  await user.click(screen.getByRole("button", { name: "누리생활상사(가상) 관리자" }));
  expect(assign).toHaveBeenCalledTimes(1);
  expect(assign).toHaveBeenCalledWith("/o/nuri/orders");
});

test("창고 담당 조직은 확정 주문 필터로 들어간다", async () => {
  const user = userEvent.setup();
  render(<OrganizationForm organizations={organizations} />);

  await user.click(rows()[0]);
  expect(assign).toHaveBeenCalledWith("/o/hanbit/orders?status=CONFIRMED");
});

test("이동하는 동안에는 같은 행도 다른 행도 다시 누를 수 없다", async () => {
  const user = userEvent.setup();
  render(<OrganizationForm organizations={organizations} />);

  await user.click(rows()[1]);
  await user.click(rows()[1]);
  await user.click(rows()[2]);
  expect(assign).toHaveBeenCalledTimes(1);

  // 누른 행만 진행 중이고(스피너가 화살표 자리에 돈다), 모두 같은 동작을 막는다. 포커스는 잃지 않는다.
  expect(rows()[1].getAttribute("aria-busy")).toBe("true");
  expect(rows()[1].querySelector("[data-slot='spinner']")).not.toBeNull();
  expect(rows()[0].getAttribute("aria-busy")).toBeNull();
  expect(rows().map((row) => row.getAttribute("aria-disabled"))).toEqual(["true", "true", "true"]);
  expect(rows().some((row) => (row as HTMLButtonElement).disabled)).toBe(false);
  expect(screen.getByRole("status").textContent).toBe("조직 접근 권한을 확인하는 중");
});

test("열기 전에는 진행 상태를 알리지 않는다", () => {
  render(<OrganizationForm organizations={organizations} />);
  expect(screen.getByRole("status").textContent).toBe("");
  expect(rows().every((row) => row.getAttribute("aria-disabled") === null)).toBe(true);
});
