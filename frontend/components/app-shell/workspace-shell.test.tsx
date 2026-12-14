import { useContext, type ReactNode } from "react";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useQuery } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

const auth = vi.hoisted(() => ({ logout: vi.fn(), readSession: vi.fn() }));
vi.mock("@/lib/auth", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/auth")>()), ...auth }));
const navigation = vi.hoisted(() => ({ pathname: "/o/org-1/inventory" }));
vi.mock("next/navigation", () => ({ usePathname: () => navigation.pathname }));
const themeAction = vi.hoisted(() => ({ setTheme: vi.fn(async () => {}) }));
vi.mock("@/lib/theme-actions", () => themeAction);

import type { Role } from "@/lib/auth";
import { ThemeProvider } from "@/components/theme-menu";
import { AuthRequiredContext, queryKey, unwrapRead, useQueryScope } from "@/lib/query";
import { WorkspaceShell } from "./workspace-shell";
import { availableRoutes, navigationItems } from "./nav-model";

function shell({ role = "ADMIN", canSwitch = true, children = <p>재고 본문</p> }: { role?: Role; canSwitch?: boolean; children?: ReactNode } = {}) {
  return (
    <WorkspaceShell
      organization={{ id: "org-1", name: "한빛리빙(가상)", role }}
      canSwitch={canSwitch}
      userId="user-1"
      displayName="박도윤"
    >
      {children}
    </WorkspaceShell>
  );
}

// jsdom은 CSS를 적용하지 않아 내비 셋이 모두 보인다. 각각을 data-slot으로 찾는다.
const sideNav = () => document.querySelector<HTMLElement>("[data-slot='side-nav']")!;
const rail = () => document.querySelector<HTMLElement>("[data-slot='rail']")!;
const topBar = () => document.querySelector<HTMLElement>("[data-slot='top-bar']")!;
const classes = (element: Element) => element.className.split(/\s+/);

beforeEach(() => {
  // The receipt page (S04) exists, so the flag is on by default. The tests for the gate turn it off and the next test finds it on again.
  availableRoutes.receipts = true;
  navigation.pathname = "/o/org-1/inventory";
  document.documentElement.removeAttribute("data-theme");
  themeAction.setTheme.mockClear();
  auth.logout.mockReset();
  auth.readSession.mockReset();
});

afterEach(() => {
  availableRoutes.receipts = true;
});

describe("항목", () => {
  test("입고 페이지가 열려 있어(플래그 켬) ADMIN과 WAREHOUSE에게만 입고 등록 항목이 있다", () => {
    const names = (role: Role) => navigationItems({ id: "org-1", name: "조직", role }).map((item) => item.label);
    expect(names("ADMIN")).toEqual(["대시보드", "주문", "재고", "입고 등록", "발주", "상품", "거래처", "공급처", "구성원"]);
    expect(names("WAREHOUSE")).toEqual(["대시보드", "주문", "재고", "입고 등록", "발주", "공급처"]);
    expect(names("SALES")).toEqual(["대시보드", "주문", "재고", "발주", "거래처", "공급처"]);
  });

  test("플래그를 끄면(입고 페이지가 없는 상태) 어느 역할에도 입고 등록 항목이 없다", async () => {
    availableRoutes.receipts = false;
    const names = (role: Role) => navigationItems({ id: "org-1", name: "조직", role }).map((item) => item.label);
    expect(names("ADMIN")).toEqual(["대시보드", "주문", "재고", "발주", "상품", "거래처", "공급처", "구성원"]);
    expect(names("WAREHOUSE")).toEqual(["대시보드", "주문", "재고", "발주", "공급처"]);
    const user = userEvent.setup();
    render(shell({ role: "WAREHOUSE" }));
    expect(within(sideNav()).queryByRole("link", { name: "입고 등록" })).toBeNull();
    expect(within(rail()).queryByRole("link", { name: "입고 등록" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "메뉴 열기" }));
    expect(within(screen.getByRole("dialog")).queryByRole("link", { name: "입고 등록" })).toBeNull();
  });

  test("역할별 항목: 입고 등록은 관리자와 창고 담당만 본다", () => {
    const names = (role: Role) => navigationItems({ id: "org-1", name: "조직", role }).map((item) => item.label);
    expect(names("ADMIN")).toEqual(["대시보드", "주문", "재고", "입고 등록", "발주", "상품", "거래처", "공급처", "구성원"]);
    expect(names("WAREHOUSE")).toEqual(["대시보드", "주문", "재고", "입고 등록", "발주", "공급처"]);
    expect(names("SALES")).toEqual(["대시보드", "주문", "재고", "발주", "거래처", "공급처"]);
  });

  test("묶음: 업무 / 기준 정보(상품은 ADMIN만, 거래처는 ADMIN과 SALES) / 설정(구성원은 ADMIN만). 항목이 없는 묶음은 제목도 없다", () => {
    const { unmount } = render(shell({ role: "ADMIN" }));
    const nav = within(sideNav());
    const groups = nav.getAllByRole("group");
    expect(groups.map((group) => group.getAttribute("aria-labelledby") && document.getElementById(group.getAttribute("aria-labelledby")!)!.textContent)).toEqual(["업무", "기준 정보", "설정"]);
    expect(within(groups[0]).getAllByRole("link").map((link) => link.textContent)).toEqual(["대시보드", "주문", "재고", "입고 등록", "발주"]);
    expect(within(groups[1]).getAllByRole("link").map((link) => link.textContent)).toEqual(["상품", "거래처", "공급처"]);
    expect(within(groups[2]).getAllByRole("link").map((link) => [link.textContent, link.getAttribute("href")])).toEqual([["구성원", "/o/org-1/members"]]);
    // 제목은 링크가 아니다.
    expect(nav.getByText("기준 정보").closest("a")).toBeNull();
    unmount();

    render(shell({ role: "WAREHOUSE" }));
    // 창고 담당의 기준 정보 묶음에는 공급처 하나가 새로 생겼다(2.0 I-6, Decisions 187). 설정 묶음은 관리자에게만 있다.
    expect(within(sideNav()).getByText("기준 정보")).toBeTruthy();
    expect(within(sideNav()).queryByText("설정")).toBeNull();
    expect(within(sideNav()).getAllByRole("group")).toHaveLength(2);
  });

  test("64px 레일은 묶음 사이에 구분선만 두고 제목은 없다", () => {
    render(shell({ role: "ADMIN" }));
    expect(within(rail()).getAllByRole("separator")).toHaveLength(2);
    expect(within(rail()).queryByText("업무")).toBeNull();
    expect(within(rail()).queryByText("기준 정보")).toBeNull();
    expect(within(rail()).getByRole("link", { name: "상품" }).getAttribute("href")).toBe("/o/org-1/products");
  });

  test("발주 화면과 발주 상세는 발주 항목이, 공급처 화면은 공급처 항목이 현재 항목이다", () => {
    for (const [pathname, label] of [
      ["/o/org-1/purchase-orders", "발주"],
      ["/o/org-1/purchase-orders/new", "발주"],
      ["/o/org-1/purchase-orders/po-1", "발주"],
      ["/o/org-1/suppliers", "공급처"],
    ] as const) {
      navigation.pathname = pathname;
      const { unmount } = render(shell({ role: "SALES" }));
      const current = within(sideNav()).getAllByRole("link").filter((link) => link.getAttribute("aria-current") === "page");
      expect(current.map((link) => link.textContent)).toEqual([label]);
      unmount();
    }
  });

  test("상품 화면에서는 상품 항목이 현재 항목이다", () => {
    navigation.pathname = "/o/org-1/products";
    render(shell({ role: "ADMIN" }));
    const current = within(sideNav()).getAllByRole("link").filter((link) => link.getAttribute("aria-current") === "page");
    expect(current.map((link) => link.textContent)).toEqual(["상품"]);
  });

  test("영업 담당의 세 내비게이션 어디에도 입고 등록이 없다", async () => {
    const user = userEvent.setup();
    render(shell({ role: "SALES" }));
    expect(within(sideNav()).queryByRole("link", { name: "입고 등록" })).toBeNull();
    expect(within(rail()).queryByRole("link", { name: "입고 등록" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "메뉴 열기" }));
    const drawer = screen.getByRole("dialog");
    expect(within(drawer).getAllByRole("link").map((link) => link.textContent)).toEqual(["한빛리빙(가상)영업 담당", "대시보드", "주문", "재고", "발주", "거래처", "공급처"]);
  });

  test("거래처 화면에서는 거래처 항목이 현재 항목이고 영업 담당 기준 정보 묶음에는 거래처와 공급처가 있다", () => {
    navigation.pathname = "/o/org-1/customers";
    const { unmount } = render(shell({ role: "SALES" }));
    const nav = within(sideNav());
    const current = nav.getAllByRole("link").filter((link) => link.getAttribute("aria-current") === "page");
    expect(current.map((link) => link.textContent)).toEqual(["거래처"]);
    expect(current[0].getAttribute("href")).toBe("/o/org-1/customers");
    const groups = nav.getAllByRole("group");
    expect(within(groups[1]).getAllByRole("link").map((link) => link.textContent)).toEqual(["거래처", "공급처"]);
    unmount();
  });

  test("창고 담당의 주문 항목은 확정 필터로 열고 입고 등록은 입고 화면으로 간다", () => {
    render(shell({ role: "WAREHOUSE" }));
    const nav = within(sideNav());
    expect(nav.getByRole("link", { name: "주문" }).getAttribute("href")).toBe("/o/org-1/orders?status=CONFIRMED,PARTIALLY_SHIPPED");
    expect(nav.getByRole("link", { name: "재고" }).getAttribute("href")).toBe("/o/org-1/inventory");
    expect(nav.getByRole("link", { name: "입고 등록" }).getAttribute("href")).toBe("/o/org-1/receipts/new");
  });

  test("현재 항목은 aria-current와 bg-surface-3이고 하위 주소도 그 항목이다", () => {
    const { unmount } = render(shell());
    const current = within(sideNav()).getAllByRole("link").filter((link) => link.getAttribute("aria-current") === "page");
    expect(current.map((link) => link.textContent)).toEqual(["재고"]);
    expect(classes(current[0])).toEqual(expect.arrayContaining(["bg-surface-3", "text-strong"]));
    unmount();

    navigation.pathname = "/o/org-1/orders/123";
    render(shell());
    expect(within(sideNav()).getByRole("link", { name: "주문" }).getAttribute("aria-current")).toBe("page");
    expect(within(sideNav()).getByRole("link", { name: "재고" }).getAttribute("aria-current")).toBeNull();
  });

  test("대시보드는 모든 역할의 업무 묶음 첫 항목이고 대시보드 주소에서 현재 항목이다(1.0 기능 6)", () => {
    for (const role of ["ADMIN", "SALES", "WAREHOUSE"] as const) {
      navigation.pathname = "/o/org-1/dashboard";
      const { unmount } = render(shell({ role }));
      const links = within(sideNav()).getAllByRole("link");
      const first = links.find((link) => link.textContent === "대시보드")!;
      expect(first.getAttribute("href")).toBe("/o/org-1/dashboard");
      expect(first.getAttribute("aria-current")).toBe("page");
      expect(links.filter((link) => link.getAttribute("aria-current") === "page")).toHaveLength(1);
      expect(links[1]).toBe(first);
      unmount();
    }
  });

  test("조직 이름과 역할을 보이고 조직 전환은 조직 선택으로 간다", () => {
    render(shell({ role: "WAREHOUSE" }));
    const switcher = within(sideNav()).getByRole("link", { name: "조직 전환, 현재 한빛리빙(가상)" });
    expect(switcher.textContent).toBe("한빛리빙(가상)창고 담당");
    expect(switcher.getAttribute("href")).toBe("/organizations?from=org-1&view=inventory");
    expect(switcher.hasAttribute("data-org-switch")).toBe(true);
  });

  test("소속이 하나면 조직 전환 버튼이 없고 현재 조직만 보인다", () => {
    render(shell({ canSwitch: false }));
    expect(screen.queryByRole("link", { name: /조직 전환/ })).toBeNull();
    expect(sideNav().textContent).toContain("한빛리빙(가상)");
  });
});

describe("세 형태", () => {
  test("240px 내비, 64px 레일, 768px 미만 상단 띠와 드로어가 폭 규칙을 달고 있다", async () => {
    const user = userEvent.setup();
    render(shell());
    expect(classes(sideNav())).toEqual(expect.arrayContaining(["shell-nav", "w-60", "sticky", "bg-surface-1"]));
    expect(classes(rail())).toEqual(expect.arrayContaining(["shell-rail", "w-16", "sticky", "bg-surface-1"]));
    expect(classes(topBar())).toContain("shell-topbar");
    await user.click(screen.getByRole("button", { name: "메뉴 열기" }));
    expect(classes(screen.getByRole("dialog"))).toEqual(expect.arrayContaining(["w-70", "max-w-[calc(100%-3.5rem)]"]));
  });

  test("레일 항목은 44px 아이콘 버튼이고 이름은 aria-label이다", () => {
    render(shell());
    const links = within(rail()).getAllByRole("link");
    expect(links.map((link) => link.getAttribute("aria-label"))).toEqual(["조직 전환, 현재 한빛리빙(가상)", "대시보드", "주문", "재고", "입고 등록", "발주", "상품", "거래처", "공급처", "구성원"]);
    for (const link of links) {
      expect(classes(link)).toContain("size-11");
      expect(link.querySelector("svg[aria-hidden='true']")).not.toBeNull();
    }
    expect(within(rail()).getByRole("img", { name: "SmartFlow ERP" }).textContent).toBe("SF");
    expect(within(rail()).getByRole("button", { name: "사용자 메뉴, 박도윤" })).not.toBeNull();
  });

  test("이력 패널이 열린 동안 접히는 CSS 훅은 셸 바깥 요소의 data-shell이다", () => {
    render(shell({ children: <section data-history-open><p>이력</p></section> }));
    expect(document.querySelector("[data-shell]")!.querySelector("[data-history-open]")).not.toBeNull();
  });

  test("드로어: 현재 항목으로 포커스가 가고, 닫기 버튼과 Esc가 닫고 포커스가 메뉴 버튼으로 돌아온다", async () => {
    const user = userEvent.setup();
    render(shell());
    const open = screen.getByRole("button", { name: "메뉴 열기" });
    expect(open.getAttribute("aria-expanded")).toBe("false");
    await user.click(open);
    expect(open.getAttribute("aria-expanded")).toBe("true");
    const drawer = screen.getByRole("dialog");
    expect(document.activeElement).toBe(within(drawer).getByRole("link", { name: "재고" }));
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(open);

    await user.click(open);
    await user.click(screen.getByRole("button", { name: "메뉴 닫기" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(open);
  });

  test("드로어에서 현재 항목이 없으면 첫 항목에 포커스가 간다", async () => {
    navigation.pathname = "/o/org-1/unknown";
    const user = userEvent.setup();
    render(shell({ canSwitch: false }));
    await user.click(screen.getByRole("button", { name: "메뉴 열기" }));
    expect(document.activeElement).toBe(within(screen.getByRole("dialog")).getByRole("link", { name: "대시보드" }));
  });

  test("건너뛰기 링크가 문서의 첫 요소이고 포커스를 받을 때만 보인다", () => {
    render(shell());
    const skip = screen.getByRole("link", { name: "본문으로 건너뛰기" });
    expect(skip.getAttribute("href")).toBe("#main");
    expect(classes(skip)).toEqual(expect.arrayContaining(["sr-only", "focus:not-sr-only"]));
    expect(document.querySelector("[data-shell]")!.firstElementChild).toBe(skip);
    expect(screen.getByRole("main").id).toBe("main");
  });

  test("본문은 content-max까지이고, 도킹 이력 패널이 열려 있으면 상한이 풀린다(Decisions 144)", () => {
    render(shell());
    expect(classes(screen.getByRole("main"))).toEqual(
      expect.arrayContaining(["max-w-(--content-max)", "has-[[data-history-open]]:max-w-none"]),
    );
  });

  test("도킹 이력 패널이 있는 동안만 본문의 가로 넘침을 자른다: 들어오는 패널이 문서 폭을 넓혀 화면이 옆으로 튀지 않는다(이슈 #54)", () => {
    render(shell());
    expect(classes(screen.getByRole("main"))).toContain("has-[[data-history-open]]:overflow-x-clip");
    expect(classes(screen.getByRole("main"))).not.toContain("overflow-x-clip");
  });
});

describe("사용자 메뉴", () => {
  // 메뉴가 열려 있는 동안 Radix가 나머지를 aria-hidden으로 가린다. 버튼은 hidden: true로 찾는다.
  const trigger = () => within(sideNav()).getByRole("button", { name: "사용자 메뉴, 박도윤", hidden: true });
  const items = (menu: HTMLElement) => [...menu.querySelectorAll<HTMLElement>('[role^="menuitem"]')];

  test("버튼은 aria-haspopup과 aria-expanded를 갖고 열면 첫 항목에 포커스가 간다", async () => {
    const user = userEvent.setup();
    render(shell());
    expect(trigger().getAttribute("aria-haspopup")).toBe("menu");
    expect(trigger().getAttribute("aria-expanded")).toBe("false");
    expect(trigger().textContent).toBe("박도윤");

    await user.click(trigger());
    expect(trigger().getAttribute("aria-expanded")).toBe("true");
    const menu = screen.getByRole("menu");
    const entries = items(menu);
    expect(entries.map((item) => item.textContent)).toEqual(["시스템", "다크", "라이트", "로그아웃"]);
    expect(entries.map((item) => item.getAttribute("role"))).toEqual(["menuitemradio", "menuitemradio", "menuitemradio", "menuitem"]);
    expect(document.activeElement).toBe(entries[0]);
    // 면: bg-surface-2, border-panel, rounded-md, shadow-popover, z-popover
    expect(classes(menu)).toEqual(expect.arrayContaining(["bg-surface-2", "border-panel", "rounded-md", "shadow-popover", "z-popover"]));
  });

  test("Esc는 닫고 포커스가 버튼으로 돌아간다", async () => {
    const user = userEvent.setup();
    render(shell());
    await user.click(trigger());
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("menu")).toBeNull();
    expect(trigger().getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(trigger());
  });

  test("바깥 클릭은 닫고 포커스가 버튼으로 돌아간다", async () => {
    // 메뉴가 열려 있는 동안 바깥은 pointer-events: none이다. 바깥 클릭을 그대로 보내려고 검사를 끈다.
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    render(shell());
    await user.click(trigger());
    await user.click(document.body);
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    expect(document.activeElement).toBe(trigger());
  });

  test("레일의 메뉴는 버튼 오른쪽에 뜨고 같은 항목을 가진다", async () => {
    const user = userEvent.setup();
    render(shell());
    await user.click(within(rail()).getByRole("button", { name: "사용자 메뉴, 박도윤" }));
    const menu = screen.getByRole("menu");
    expect(menu.getAttribute("data-side")).toBe("right");
    expect(items(menu).map((item) => item.textContent)).toEqual(["시스템", "다크", "라이트", "로그아웃"]);
  });

  test("내비의 메뉴는 버튼 위로 뜬다", async () => {
    const user = userEvent.setup();
    render(shell());
    await user.click(trigger());
    expect(screen.getByRole("menu").getAttribute("data-side")).toBe("top");
  });

  test("테마를 고르면 서버 액션이 쿠키를 쓰고 <html>의 속성이 바로 바뀐다(localStorage는 쓰지 않는다)", async () => {
    const user = userEvent.setup();
    render(shell());
    await user.click(trigger());
    expect(screen.getByRole("menuitemradio", { name: "시스템" }).getAttribute("aria-checked")).toBe("true");
    await user.click(screen.getByRole("menuitemradio", { name: "라이트" }));
    expect(themeAction.setTheme).toHaveBeenCalledWith("light");
    expect(document.documentElement.getAttribute("data-theme")).toBe("light");
    expect(localStorage.length).toBe(0);
  });

  test("예전 localStorage의 dark는 쿠키가 없을 때 한 번 서버 액션으로 옮기고 키를 지운다", async () => {
    localStorage.setItem("smartflow-theme", "dark");
    render(shell());
    await waitFor(() => expect(themeAction.setTheme).toHaveBeenCalledExactlyOnceWith("dark"));
    expect(localStorage.getItem("smartflow-theme")).toBeNull();
    expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
  });

  test.each(["system", "light", "blue"])("예전 localStorage의 %s는 옮기지 않고 키만 지운다", async (legacy) => {
    localStorage.setItem("smartflow-theme", legacy);
    render(shell());
    await waitFor(() => expect(localStorage.getItem("smartflow-theme")).toBeNull());
    expect(themeAction.setTheme).not.toHaveBeenCalled();
  });

  test("서버가 이미 테마를 알고 있으면(쿠키 있음) 예전 dark를 옮기지 않고 키를 지운다", async () => {
    localStorage.setItem("smartflow-theme", "dark");
    render(<ThemeProvider value="light">{shell()}</ThemeProvider>);
    await waitFor(() => expect(localStorage.getItem("smartflow-theme")).toBeNull());
    expect(themeAction.setTheme).not.toHaveBeenCalled();
  });

  test("로그아웃에 실패하면 알림이 남는다", async () => {
    const user = userEvent.setup();
    auth.logout.mockResolvedValue("csrf");
    auth.readSession.mockResolvedValue({ status: "active", userId: "user-1", displayName: "박도윤", organizations: [] });
    render(shell());
    await user.click(trigger());
    await user.click(screen.getByRole("menuitem", { name: "로그아웃" }));
    expect(auth.logout).toHaveBeenCalledTimes(1);
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("로그아웃 요청을 확인하지 못했습니다");
  });
});

describe("세션 만료", () => {
  afterEach(() => vi.restoreAllMocks());

  function ExpireButton() {
    const expire = useContext(AuthRequiredContext);
    return <button type="button" onClick={expire}>세션 끝</button>;
  }

  test("셸과 업무 데이터를 모두 지우고 제품명과 로그인 하나만 남긴다", async () => {
    const user = userEvent.setup();
    render(shell({ children: <><p>재고 본문</p><ExpireButton /></> }));
    expect(screen.getByText("재고 본문")).not.toBeNull();
    await user.click(screen.getByRole("button", { name: "세션 끝" }));

    // 셸: 내비, 조직 이름, 역할, 사용자 이름이 없다.
    expect(document.querySelector("[data-slot='side-nav']")).toBeNull();
    expect(document.querySelector("[data-slot='rail']")).toBeNull();
    expect(screen.queryByText("재고 본문")).toBeNull();
    expect(document.body.textContent).not.toContain("한빛리빙");
    expect(document.body.textContent).not.toContain("박도윤");
    expect(document.body.textContent).not.toContain("관리자");
    // 제품명과 문구
    const heading = screen.getByRole("heading", { level: 1, name: "로그인이 만료됐습니다" });
    expect(screen.getByRole("banner").textContent).toContain("SmartFlow ERP");
    expect(screen.getByText("보안을 위해 화면의 업무 데이터를 지웠습니다. 다시 로그인하세요.")).not.toBeNull();
    // 포커스는 제목
    expect(document.activeElement).toBe(heading);
    // [로그인] 하나(primary)
    const login = screen.getByRole("link", { name: "로그인" });
    expect(login.getAttribute("href")).toBe("/login");
    expect(classes(login)).toContain("bg-accent");
    expect(screen.queryAllByRole("button")).toHaveLength(0);
    // 코드는 [지원 정보] 안
    expect(screen.getByText("지원 정보").closest("details")!.hasAttribute("open")).toBe(false);
    expect(screen.getByText("AUTH_REQUIRED · 403")).not.toBeNull();
    // 이 화면은 bfcache에서 지운 화면으로 가리지 않는다.
    expect(document.documentElement.dataset.sessionStale).toBeUndefined();
  });

  test("조회가 403 AUTH_REQUIRED를 받으면 같은 방식으로 셸이 바뀐다", async () => {
    function Reader() {
      const scope = useQueryScope();
      useQuery({
        queryKey: queryKey(scope, "probe"),
        queryFn: () => unwrapRead({ kind: "problem", problem: { status: 403, code: "AUTH_REQUIRED", title: "x", detail: "x" } as never }, () => 1),
      });
      return <p>읽는 중</p>;
    }
    render(shell({ children: <Reader /> }));
    expect(await screen.findByRole("heading", { level: 1, name: "로그인이 만료됐습니다" })).not.toBeNull();
    expect(document.querySelector("[data-slot='side-nav']")).toBeNull();
  });

  test("다른 조회 실패(404)는 셸을 바꾸지 않는다", async () => {
    function Reader() {
      const scope = useQueryScope();
      const query = useQuery({
        queryKey: queryKey(scope, "probe"),
        retry: false,
        queryFn: () => unwrapRead({ kind: "problem", problem: { status: 404, code: "NOT_FOUND", title: "x", detail: "x" } as never }, () => 1),
      });
      return <p>{query.status}</p>;
    }
    render(shell({ children: <Reader /> }));
    await waitFor(() => expect(screen.getByText("error")).not.toBeNull());
    expect(document.querySelector("[data-slot='side-nav']")).not.toBeNull();
  });

});
