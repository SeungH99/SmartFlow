import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

const api = vi.hoisted(() => ({ apiFetch: vi.fn(), apiWrite: vi.fn() }));
vi.mock("@/lib/api", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/api")>()), ...api }));

import { ShellContext } from "@/components/app-shell/shell-context";
import type { ApiResult } from "@/lib/api";
import type { Role } from "@/lib/auth";
import { parseDashboard, type Period } from "@/lib/dashboard";
import { QueryProvider } from "@/lib/query";
import { DashboardScreen, type InitialRead } from "./dashboard-screen";

const orgId = "org-1";
const userId = "user-1";
const at = Date.UTC(2026, 11, 10, 3, 0, 0);

// ---- 서버가 보내는 본문(스네이크 케이스). 값은 서버가 센 것이고 화면은 더하지 않는다. -------------------------------------
const metric = (value: number, previous: number, percent: number | null, incomplete?: boolean) => ({
  value,
  previous,
  change_percent: percent,
  ...(incomplete === undefined ? {} : { previous_incomplete: incomplete }),
});

function bucket(day: number, revenue: number, purchases: number) {
  const date = `2026-12-${String(day).padStart(2, "0")}`;
  return { start: date, end: date, revenue, purchases };
}

function moneyBody(period: Period = 30, overrides: Record<string, unknown> = {}) {
  return {
    as_of: "2026-12-10T00:30:00Z",
    period,
    has_products: true,
    range: period === 30 ? { start: "2026-11-11", end: "2026-12-10" } : { start: "2026-09-12", end: "2026-12-10" },
    metrics: { revenue: metric(23_147_300, 20_587_400, 12), purchases: metric(10_794_300, 11_814_200, -9), shipped_orders: metric(99, 88, 13) },
    trend: { granularity: period === 30 ? "day" : "week", buckets: [bucket(1, 0, 971_500), bucket(2, 706_700, 0), bucket(3, 706_700, 971_500)] },
    top_products: [
      { product_id: "p-1", sku: "PLW-5070-BG", name: "메모리폼 베개 50×70 베이지", revenue: 6_368_000 },
      { product_id: "p-2", sku: "TMB-500-SV", name: "스테인리스 텀블러 500 실버", revenue: 4_736_000 },
    ],
    excluded: { shipped: 3, received: 2 },
    areas: {
      awaiting_ship: {
        count: 12,
        rows: [{ id: "o-1", order_no: "SO-2026-001301", status: "CONFIRMED", line_count: 3, first_product_name: "극세사 수건 40×80 그레이", total_quantity: 96, confirmed_at: "2026-12-08T05:02:00Z" }],
      },
      low_stock: {
        count: 4,
        rows: [
          { product: { id: "p-5", sku: "BOX-STR-500", name: "밀폐 보관용기 500ml 4개입" }, available: 120, safety_stock: 150 },
          { product: { id: "p-6", sku: "PLW-5070-BG", name: "메모리폼 베개 50×70 베이지" }, available: 36, safety_stock: 50 },
        ],
      },
      out_of_stock: { count: 3, rows: [{ product: { id: "p-9", sku: "MUG-350-CR", name: "머그잔 350 크림" }, updated_at: "2026-12-09T23:41:00Z" }] },
      drafts: { count: 4, rows: [{ id: "o-2", order_no: "SO-2026-001322", line_count: 2, first_product_name: "극세사 수건 40×80 그레이", total_quantity: 60, updated_at: "2026-12-10T00:12:00Z" }] },
    },
    ...overrides,
  };
}

function warehouseBody(period: Period = 30) {
  const body = moneyBody(period, {
    metrics: { shipped_quantity: metric(480, 400, 20), received_quantity: metric(520, 0, null), shipped_orders: metric(99, 88, 13) },
    trend: { granularity: "day", buckets: [{ start: "2026-12-01", end: "2026-12-01", shipped_quantity: 12, received_quantity: 0 }] },
    top_products: [{ product_id: "p-1", sku: "PLW-5070-BG", name: "메모리폼 베개 50×70 베이지", shipped_quantity: 140 }],
  }) as Record<string, any>;
  delete body.excluded;
  delete body.areas.drafts;
  return body;
}

const quietBody = () =>
  moneyBody(30, {
    metrics: { revenue: metric(0, 0, null), purchases: metric(0, 0, null), shipped_orders: metric(0, 0, null) },
    trend: { granularity: "day", buckets: [bucket(1, 0, 0), bucket(2, 0, 0)] },
    top_products: [],
    excluded: { shipped: 0, received: 0 },
    areas: {
      awaiting_ship: { count: 0, rows: [] },
      low_stock: { count: 0, rows: [] },
      out_of_stock: { count: 0, rows: [] },
      drafts: { count: 0, rows: [] },
    },
  });

const ok = (data: unknown): ApiResult => ({ kind: "success", status: 200, data }) as ApiResult;
const initialOf = (body: unknown, money = true): InitialRead => ({ at, data: parseDashboard(body, money) });
const initialLost: InitialRead = { at, data: null };

let answer: (path: string) => ApiResult | Promise<ApiResult>;

function screenFor({ role = "ADMIN", initial, period = 30 }: { role?: Role; initial: InitialRead; period?: Period }) {
  window.history.replaceState(null, "", `/o/${orgId}/dashboard${period === 90 ? "?period=90" : ""}`);
  const shell = { organization: { id: orgId, name: "한빛리빙(가상)", role }, canSwitch: false, userId, displayName: "박도윤" };
  return render(
    <ShellContext.Provider value={shell}>
      <QueryProvider userId={userId} orgId={orgId}>
        <DashboardScreen initialPeriod={period} initial={initial} />
      </QueryProvider>
    </ShellContext.Provider>,
  );
}

// jsdom은 크기를 재지 못해 Recharts의 ResponsiveContainer가 폭 0이라고 경고한다. 그려진 모습은 Playwright가 본다.
const sizeWarning = "of chart should be greater than 0";

beforeEach(() => {
  const warn = console.warn.bind(console);
  vi.spyOn(console, "warn").mockImplementation((...args) => {
    if (!String(args[0]).includes(sizeWarning)) warn(...args);
  });
  answer = () => ok(moneyBody());
  api.apiFetch.mockReset();
  api.apiFetch.mockImplementation(async (path: string) => answer(path));
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const dashboardCalls = () => api.apiFetch.mock.calls.map(([path]) => String(path)).filter((path) => path.includes("/dashboard/"));
const region = () => document.querySelector<HTMLElement>("[data-slot=dashboard]")!;
const kpis = () => [...document.querySelectorAll("[data-slot=kpi]")].map((node) => node.textContent);
const headings = () => screen.getAllByRole("heading", { level: 2 }).map((node) => node.textContent);

describe("정상(ADMIN, 30일)", () => {
  test("머리, 기간 줄, KPI 세 칸, 비교 문장, 단가 없는 건 캡션", () => {
    screenFor({ initial: initialOf(moneyBody()) });

    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("대시보드");
    expect(screen.getByRole("status", { name: "" }).textContent).toContain("12-10 09:30");
    expect(screen.getByText("11-11 ~ 12-10")).toBeTruthy();
    expect(kpis()).toEqual([
      "매출23,147,300원직전 30일보다 12% 많음 (20,587,400원)",
      "매입10,794,300원직전 30일보다 9% 적음 (11,814,200원)",
      "출고 주문 수99건직전 30일보다 13% 많음 (88건)",
    ]);
    expect(screen.getByText("금액은 출고 · 입고 시각 기준이고 반품은 반품 시각에 차감합니다. 부가세 별도 계산 안 함. 단가가 없는 출고 3건 · 입고 2건은 빠졌습니다.")).toBeTruthy();
    // 읽은 값을 그대로 둔다: 화면은 첫 읽기를 다시 하지 않는다.
    expect(dashboardCalls()).toEqual([]);
  });

  test("영역 순서: 상위 5 다음에 ADMIN은 출고 대기, 재고 부족, 판매 불가, 초안 주문", () => {
    screenFor({ initial: initialOf(moneyBody()) });
    expect(headings()).toEqual(["일별 매출과 매입", "상품별 매출 상위 5", "출고 대기12건", "재고 부족4개", "판매 불가3개", "초안 주문4건"]);
  });

  test("승인 대기 영역(2.0 I-8): ADMIN에게만 맨 앞에 있고 번호 링크, 공급처, 합계, 요청자, 요청 시각과 전체 보기(승인 대기 필터)가 있다", () => {
    const body = moneyBody();
    (body.areas as Record<string, unknown>).pending_approval = {
      count: 2,
      rows: [
        { id: "po-37", po_no: "PO-2026-000037", supplier_name: "새벽물산(가상)", total_amount: 8_640_000, requested_by: "박도윤", submitted_at: "2026-12-11T08:40:00Z" },
        { id: "po-29", po_no: "PO-2026-000029", supplier_name: "한결도매(가상)", total_amount: 6_200_000, requested_by: "박도윤", submitted_at: "2026-12-10T00:55:00Z" },
      ],
    };
    screenFor({ initial: initialOf(body) });
    expect(headings().slice(2)).toEqual(["승인 대기2건", "출고 대기12건", "재고 부족4개", "판매 불가3개", "초안 주문4건"]);
    const area = within(document.querySelector<HTMLElement>("[data-area=pendingApproval]")!);
    expect(area.getByRole("link", { name: "승인 대기 전체 보기" }).getAttribute("href")).toBe("/o/org-1/purchase-orders?status=PENDING_APPROVAL");
    expect(area.getByRole("link", { name: "PO-2026-000037" }).getAttribute("href")).toBe("/o/org-1/purchase-orders/po-37");
    for (const text of ["새벽물산(가상)", "8,640,000원", "한결도매(가상)", "6,200,000원"]) expect(area.getAllByText(text).length).toBeGreaterThan(0);
    expect(area.getAllByText("박도윤").length).toBe(2);
    expect(area.getAllByRole("columnheader").map((cell) => cell.textContent)).toEqual(["발주 번호", "공급처", "합계", "요청자", "요청 시각"]);
  });

  test("승인 대기가 없으면 표 대신 한 문장이고 전체 보기는 없다", () => {
    const body = moneyBody();
    (body.areas as Record<string, unknown>).pending_approval = { count: 0, rows: [] };
    screenFor({ initial: initialOf(body) });
    const area = within(document.querySelector<HTMLElement>("[data-area=pendingApproval]")!);
    expect(area.getByText("승인을 기다리는 발주가 없습니다")).toBeTruthy();
    expect(area.queryByRole("link")).toBeNull();
    expect(area.queryByRole("table")).toBeNull();
  });

  test("승인 대기 영역만 실패해도 나머지는 그대로고 그 영역에 다시 읽기가 있다", () => {
    const body = moneyBody() as Record<string, any>;
    body.unavailable = { pending_approval: { code: "DASHBOARD_UNAVAILABLE", status: 503, request_id: "req_x1" } };
    screenFor({ initial: initialOf(body) });
    expect(screen.getByText("승인 대기 목록을 불러오지 못했습니다")).toBeTruthy();
    expect(headings().slice(2)).toContain("출고 대기12건");
  });

  test("WAREHOUSE와 SALES의 영역 목록에는 승인 대기가 없다(서버가 보내지도 않는다)", () => {
    const { unmount } = screenFor({ role: "WAREHOUSE", initial: initialOf(warehouseBody(), false) });
    expect(document.querySelector("[data-area=pendingApproval]")).toBeNull();
    unmount();
    screenFor({ role: "SALES", initial: initialOf(moneyBody()) });
    expect(document.querySelector("[data-area=pendingApproval]")).toBeNull();
  });

  test("재고 부족 영역: 상품 링크와 SKU, 판매 가능, 안전재고, 전체 보기는 [부족] 토글이 켜진 재고 목록으로 간다", () => {
    screenFor({ initial: initialOf(moneyBody()) });
    const area = within(document.querySelector<HTMLElement>("[data-area=lowStock]")!);
    expect(area.getByRole("link", { name: "밀폐 보관용기 500ml 4개입" }).getAttribute("href")).toBe("/o/org-1/inventory?sku=BOX-STR-500&product=p-5");
    expect(area.getByText("BOX-STR-500")).toBeTruthy();
    expect(area.getByRole("link", { name: "재고 부족 전체 보기" }).getAttribute("href")).toBe("/o/org-1/inventory?stock_state=AVAILABLE&low_stock=1");
    const table = area.getByRole("region", { name: "재고 부족 목록" });
    // 1440: 상품 · 판매 가능 · 안전재고 열. 390: 판매 가능 아래 「안전재고 n」(768px 미만에서만 보이는 칸).
    expect(within(table).getAllByRole("columnheader").map((cell) => cell.textContent)).toEqual(["상품", "판매 가능", "안전재고", "판매 가능"]);
    const first = within(table).getAllByRole("row")[1];
    expect(within(first).getAllByRole("cell").map((cell) => cell.textContent)).toEqual(["밀폐 보관용기 500ml 4개입BOX-STR-500", "120", "150", "120안전재고 150"]);
  });

  test("재고 부족 영역에 할 일이 없으면 한 줄 문장이고 전체 보기가 없다", () => {
    screenFor({ initial: initialOf(quietBody()) });
    const area = within(document.querySelector<HTMLElement>("[data-area=lowStock]")!);
    expect(area.getByText("안전재고 아래인 상품이 없습니다.")).toBeTruthy();
    expect(area.queryByRole("link")).toBeNull();
    expect(area.queryByRole("table")).toBeNull();
  });

  test("서버가 재고 부족 영역을 보내지 않으면(2.0 이전 서버) 그 영역은 없다", () => {
    const body = moneyBody();
    delete (body.areas as Record<string, unknown>).low_stock;
    screenFor({ initial: initialOf(body) });
    expect(headings().slice(2)).toEqual(["출고 대기12건", "판매 불가3개", "초안 주문4건"]);
  });

  test("상위 5는 상품 이름 링크(재고 화면의 그 SKU), SKU, 값이고 이 화면은 값을 더하지 않는다", () => {
    screenFor({ initial: initialOf(moneyBody()) });
    const top = within(document.querySelector<HTMLElement>("[data-slot=top-bars]")!);
    const link = top.getByRole("link", { name: "메모리폼 베개 50×70 베이지" });
    expect(link.getAttribute("href")).toBe("/o/org-1/inventory?sku=PLW-5070-BG&product=p-1");
    expect(top.getByText("PLW-5070-BG")).toBeTruthy();
    expect(top.getByText("6,368,000원")).toBeTruthy();
    expect(top.getByText("4,736,000원")).toBeTruthy();
  });

  test("할 일 표: 첫 열이 링크이고 전체 보기는 필터가 걸린 목록으로 간다", () => {
    screenFor({ initial: initialOf(moneyBody()) });
    const awaiting = within(document.querySelector<HTMLElement>("[data-area=awaitingShip]")!);
    expect(awaiting.getByRole("link", { name: "SO-2026-001301" }).getAttribute("href")).toBe("/o/org-1/orders/o-1");
    expect(awaiting.getByRole("link", { name: "출고 대기 전체 보기" }).getAttribute("href")).toBe("/o/org-1/orders?status=CONFIRMED,PARTIALLY_SHIPPED");
    expect(awaiting.getAllByText("극세사 수건 40×80 그레이 외 2").length).toBeGreaterThan(0);
    expect(awaiting.getAllByText("12-08 14:02").length).toBeGreaterThan(0);
    expect(awaiting.getByText("확정")).toBeTruthy();
    const stock = within(document.querySelector<HTMLElement>("[data-area=outOfStock]")!);
    expect(stock.getByRole("link", { name: "머그잔 350 크림" }).getAttribute("href")).toBe("/o/org-1/inventory?sku=MUG-350-CR&product=p-9");
    expect(stock.getByText("MUG-350-CR")).toBeTruthy();
    expect(stock.getByRole("link", { name: "판매 불가 전체 보기" }).getAttribute("href")).toBe("/o/org-1/inventory?stock_state=OUT_OF_STOCK");
    const drafts = within(document.querySelector<HTMLElement>("[data-area=drafts]")!);
    expect(drafts.getByRole("link", { name: "초안 주문 전체 보기" }).getAttribute("href")).toBe("/o/org-1/orders?status=DRAFT");
  });

  test("SALES는 판매 불가, 재고 부족, 초안 주문 순서이고 출고 대기는 없다", () => {
    screenFor({ role: "SALES", initial: initialOf(moneyBody()) });
    expect(headings().slice(2)).toEqual(["판매 불가3개", "재고 부족4개", "초안 주문4건"]);
    expect(kpis()[0]).toContain("매출");
  });
});

describe("90일", () => {
  test("제목이 주별이고 비교 문장이 직전 90일이다", () => {
    screenFor({ period: 90, initial: initialOf(moneyBody(90)) });
    expect(screen.getByRole("heading", { name: "주별 매출과 매입" })).toBeTruthy();
    expect(kpis()[0]).toContain("직전 90일보다");
    expect(screen.getByText("09-12 ~ 12-10")).toBeTruthy();
    expect(screen.getByRole("radio", { name: "최근 90일" }).getAttribute("aria-checked")).toBe("true");
  });

  test("기간을 바꾸면 주소가 ?period=90이 되고 새 값을 읽는 동안 이전 값이 남고 aria-busy다", async () => {
    let finish!: (result: ApiResult) => void;
    answer = () => new Promise<ApiResult>((resolve) => (finish = resolve));
    const user = userEvent.setup();
    screenFor({ initial: initialOf(moneyBody()) });

    await user.click(screen.getByRole("radio", { name: "최근 90일" }));

    expect(window.location.search).toBe("?period=90");
    expect(dashboardCalls()).toEqual(["/api/v1/organizations/org-1/dashboard/?period=90"]);
    await waitFor(() => expect(region().getAttribute("aria-busy")).toBe("true"));
    expect(kpis()[0]).toContain("23,147,300원");
    expect(screen.getByRole("radio", { name: "최근 90일" }).getAttribute("aria-checked")).toBe("true");

    await act(async () => finish(ok(moneyBody(90, { metrics: { revenue: metric(70_000_000, 0, null), purchases: metric(1, 0, null), shipped_orders: metric(5, 0, null) } }))));
    await waitFor(() => expect(region().getAttribute("aria-busy")).toBeNull());
    expect(kpis()[0]).toBe("매출70,000,000원직전 90일 기록 없음");
    expect(screen.getByRole("heading", { name: "주별 매출과 매입" })).toBeTruthy();
  });

  test("뒤로 가기는 기간을 주소에서 되돌린다", async () => {
    const user = userEvent.setup();
    answer = (path) => ok(moneyBody(path.includes("period=90") ? 90 : 30));
    screenFor({ initial: initialOf(moneyBody()) });
    await user.click(screen.getByRole("radio", { name: "최근 90일" }));
    await waitFor(() => expect(screen.getByRole("heading", { name: "주별 매출과 매입" })).toBeTruthy());

    await act(async () => {
      window.history.replaceState(null, "", `/o/${orgId}/dashboard`);
      window.dispatchEvent(new PopStateEvent("popstate"));
    });

    await waitFor(() => expect(screen.getByRole("radio", { name: "최근 30일" }).getAttribute("aria-checked")).toBe("true"));
    await waitFor(() => expect(screen.getByRole("heading", { name: "일별 매출과 매입" })).toBeTruthy());
  });
});

describe("표 보기", () => {
  test("그래프 | 표 토글은 같은 데이터를 날짜가 최근인 쪽이 위인 표로 보인다", async () => {
    const user = userEvent.setup();
    screenFor({ initial: initialOf(moneyBody()) });
    expect(screen.getByRole("radio", { name: "그래프" }).getAttribute("aria-checked")).toBe("true");

    await user.click(screen.getByRole("radio", { name: "표" }));

    const table = screen.getByRole("region", { name: "일별 매출과 매입 표" });
    const cells = within(table).getAllByRole("row").slice(1).map((row) => within(row).getAllByRole("cell").map((cell) => cell.textContent));
    expect(cells).toEqual([
      ["12-03 (목)", "706,700원", "971,500원"],
      ["12-02 (수)", "706,700원", "0원"],
      ["12-01 (화)", "0원", "971,500원"],
    ]);
    expect(within(table).getAllByRole("columnheader").map((cell) => cell.textContent)).toEqual(["날짜", "매출", "매입"]);

    await user.click(screen.getByRole("radio", { name: "그래프" }));
    expect(screen.queryByRole("region", { name: "일별 매출과 매입 표" })).toBeNull();
  });

  test("그래프 보기는 기간과 합계를 요약 문장으로 전하고 범례에 이름이 있다", () => {
    screenFor({ initial: initialOf(moneyBody()) });
    const chart = document.querySelector<HTMLElement>("[data-slot=trend-chart]")!;
    expect(chart.getAttribute("aria-label")).toBe("최근 30일 매출 23,147,300원, 매입 10,794,300원. 자세한 값은 표 보기에서 읽습니다.");
    expect(within(chart.querySelector<HTMLElement>("[data-slot=chart-legend]")!).getAllByRole("listitem").map((item) => item.textContent)).toEqual(["매출", "매입"]);
  });
});

describe("기간에 거래가 없을 때", () => {
  test("KPI는 0이고 비교는 기록 없음이며 그래프 위에 캡션, 상위 5와 할 일 영역은 빈 문장", () => {
    screenFor({ initial: initialOf(quietBody()) });
    expect(kpis()).toEqual(["매출0원직전 30일 기록 없음", "매입0원직전 30일 기록 없음", "출고 주문 수0건직전 30일 기록 없음"]);
    expect(screen.getByText("이 기간에 출고·입고가 없습니다.")).toBeTruthy();
    expect(screen.getByText("이 기간에 출고가 없습니다.")).toBeTruthy();
    expect(headings()).toEqual(["일별 매출과 매입", "상품별 매출 상위 5", "출고 대기0건", "재고 부족0개", "판매 불가0개", "초안 주문0건"]);
    expect(screen.getByText("출고를 기다리는 주문이 없습니다.")).toBeTruthy();
    expect(screen.getByText("판매 가능 수량이 0인 상품이 없습니다.")).toBeTruthy();
    expect(screen.getByText("확정을 기다리는 초안이 없습니다.")).toBeTruthy();
    expect(screen.queryByRole("link", { name: /전체 보기/ })).toBeNull();
    // 단가 없는 건이 0이면 뒷문장은 없다.
    expect(screen.getByText("금액은 출고 · 입고 시각 기준이고 반품은 반품 시각에 차감합니다. 부가세 별도 계산 안 함.")).toBeTruthy();
  });
});

describe("단가 없는 기록", () => {
  test("단가 없는 건수(excluded)를 못 읽었으면 합계가 완전한 것처럼 그리지 않고 알림을 둔다", () => {
    const unavailable = { code: "DASHBOARD_UNAVAILABLE", status: 503, request_id: "req-ex" };
    const body = moneyBody(30, { excluded: null, unavailable: { excluded: unavailable } });
    screenFor({ initial: initialOf(body) });

    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain("단가 없는 건수를 불러오지 못했습니다");
    expect(alert.textContent).toContain("합계가 전부가 아닐 수 있습니다");
    expect(alert.textContent).toContain("req-ex");
    expect(screen.queryByText(/부가세 별도 계산 안 함/)).toBeNull();
    expect(kpis()[0]).toContain("23,147,300원");
  });

  test("직전 기간에 단가 없는 기록이 있으면 KPI는 퍼센트 대신 이유를 쓴다(기록 없음이 아니다)", () => {
    const metrics = { revenue: metric(23_147_300, 20_587_400, null, true), purchases: metric(10_794_300, 0, null, false), shipped_orders: metric(99, 88, 13) };
    screenFor({ initial: initialOf(moneyBody(30, { metrics })) });

    expect(kpis()).toEqual([
      "매출23,147,300원직전 30일에 단가 없는 기록이 있어 비교하지 않음",
      "매입10,794,300원직전 30일 기록 없음",
      "출고 주문 수99건직전 30일보다 13% 많음 (88건)",
    ]);
  });
});

describe("구간이 없는 추세", () => {
  test("구간 목록이 비어 있는 본문은 그리지 않고 읽기 실패로 다룬다(그래프가 쓰러지지 않는다)", async () => {
    answer = () => ok(moneyBody(30, { trend: { granularity: "day", buckets: [] } }));
    screenFor({ initial: initialLost });

    const alert = await screen.findByRole("alert", undefined, { timeout: 4000 });
    expect(alert.textContent).toContain("대시보드를 불러오지 못했습니다");
  });
});

describe("영역 실패", () => {
  test("서버가 알린 영역만 그 안에서 danger 알림과 다시 읽기를 두고 나머지는 그대로다", async () => {
    const unavailable = { code: "DASHBOARD_UNAVAILABLE", status: 503, request_id: "req-3b90d1f7" };
    const body = moneyBody(30, { trend: null });
    body.areas = { ...body.areas, out_of_stock: null, low_stock: null } as unknown as typeof body.areas;
    (body as Record<string, unknown>).unavailable = {
      trend: unavailable,
      out_of_stock: { ...unavailable, request_id: "req-7e2a41c9" },
      low_stock: { ...unavailable, request_id: "req-5c18d0a2" },
    };
    const user = userEvent.setup();
    screenFor({ initial: initialOf(body) });

    const alerts = screen.getAllByRole("alert");
    expect(alerts.map((alert) => alert.textContent)).toEqual([
      expect.stringContaining("일별 매출과 매입 그래프를 불러오지 못했습니다"),
      expect.stringContaining("재고 부족 목록을 불러오지 못했습니다"),
      expect.stringContaining("판매 불가 목록을 불러오지 못했습니다"),
    ]);
    expect(alerts[0].textContent).toContain("req-3b90d1f7");
    expect(alerts[0].textContent).toContain("DASHBOARD_UNAVAILABLE · 503");
    // 다른 영역은 값 그대로다.
    expect(kpis()[0]).toContain("23,147,300원");
    expect(screen.getByRole("link", { name: "SO-2026-001301" })).toBeTruthy();

    answer = () => ok(moneyBody());
    await user.click(within(alerts[0]).getByRole("button", { name: "다시 읽기" }));
    await waitFor(() => expect(screen.queryAllByRole("alert")).toEqual([]));
    expect(dashboardCalls()).toHaveLength(1);
  });

  test("첫 읽기가 없고 다시 읽어도 안 되면 목록 오류와 다시 시도다", async () => {
    answer = () => ({ kind: "unavailable" }) as ApiResult;
    const user = userEvent.setup();
    screenFor({ initial: initialLost });

    const alert = await screen.findByRole("alert", undefined, { timeout: 4000 });
    expect(alert.textContent).toContain("대시보드를 불러오지 못했습니다");
    answer = () => ok(moneyBody());
    await user.click(within(alert).getByRole("button", { name: "다시 시도" }));
    await waitFor(() => expect(kpis()[0]).toContain("23,147,300원"));
  });
});

describe("읽는 중", () => {
  test("읽기가 끝나기 전에는 KPI 틀과 라벨이 있고 값 자리는 스켈레톤이며 aria-busy다", () => {
    answer = () => new Promise<ApiResult>(() => {});
    screenFor({ initial: initialLost });

    expect(document.querySelector("[aria-busy=true]")).toBeTruthy();
    expect(kpis()).toEqual(["매출", "매입", "출고 주문 수"]);
    expect(document.querySelectorAll("[data-slot=kpi] [data-slot=skeleton]").length).toBeGreaterThanOrEqual(6);
    expect(screen.getByText("불러오는 중입니다")).toBeTruthy();
    // 추세와 상위 5의 틀은 자리 확보용이라 보조 기술에는 숨긴다(aria-hidden).
    expect(headings()).toEqual(["승인 대기", "출고 대기", "재고 부족", "판매 불가", "초안 주문"]);
  });

  test("할 일 영역의 행 스켈레톤은 300ms 뒤에 나온다", async () => {
    vi.useFakeTimers();
    answer = () => new Promise<ApiResult>(() => {});
    screenFor({ initial: initialLost });
    expect(document.querySelector("[data-slot=list-loading]")).toBeNull();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    expect(document.querySelectorAll("[data-slot=list-loading]").length).toBe(5);
  });
});

describe("상품이 없는 조직", () => {
  const noProducts = { as_of: "2026-12-10T00:30:00Z", period: 30, has_products: false };

  test("ADMIN은 EmptyState 하나와 [상품 등록]이고 KPI, 기간 줄, 그래프를 그리지 않는다", () => {
    screenFor({ initial: initialOf(noProducts) });
    expect(screen.getByText("아직 상품이 없습니다")).toBeTruthy();
    expect(screen.getByText("상품을 등록하면 매출·매입 지표와 출고 대기, 판매 불가, 초안 주문이 여기에 표시됩니다.")).toBeTruthy();
    expect(screen.getByRole("link", { name: "상품 등록" }).getAttribute("href")).toBe("/o/org-1/products");
    expect(document.querySelector("[data-slot=kpi]")).toBeNull();
    expect(screen.queryByRole("radio")).toBeNull();
    expect(screen.queryAllByRole("heading", { level: 2 })).toEqual([]);
  });

  test("SALES와 WAREHOUSE는 문장만 있고 버튼이 없다", () => {
    screenFor({ role: "SALES", initial: initialOf(noProducts) });
    expect(screen.getByText("관리자가 상품을 등록하면 여기에 지표와 할 일이 표시됩니다.")).toBeTruthy();
    expect(screen.queryByRole("link", { name: "상품 등록" })).toBeNull();
  });
});

describe("창고 담당(금액 없음)", () => {
  test("수량 KPI, 수량 그래프 제목, 상위 5는 출고 수량이고 금액과 단가 캡션이 없다", () => {
    screenFor({ role: "WAREHOUSE", initial: initialOf(warehouseBody(), false) });

    expect(kpis()).toEqual([
      "출고 수량480개직전 30일보다 20% 많음 (400개)",
      "입고 수량520개직전 30일 기록 없음",
      "출고 주문 수99건직전 30일보다 13% 많음 (88건)",
    ]);
    expect(headings()).toEqual(["일별 출고 수량과 입고 수량", "상품별 출고 수량 상위 5", "출고 대기12건", "재고 부족4개", "판매 불가3개"]);
    expect(screen.getByText("140개")).toBeTruthy();
    expect(screen.queryByText(/부가세/)).toBeNull();
    expect(screen.queryByText(/원$/)).toBeNull();
    expect(screen.queryByText("초안 주문", { exact: false })).toBeNull();
    const legend = document.querySelector<HTMLElement>("[data-slot=chart-legend]")!;
    expect(within(legend).getAllByRole("listitem").map((item) => item.textContent)).toEqual(["출고 수량", "입고 수량"]);
  });

  test("표 보기도 수량이다", async () => {
    const user = userEvent.setup();
    screenFor({ role: "WAREHOUSE", initial: initialOf(warehouseBody(), false) });
    await user.click(screen.getByRole("radio", { name: "표" }));
    const table = screen.getByRole("region", { name: "일별 출고 수량과 입고 수량 표" });
    expect(within(table).getAllByRole("columnheader").map((cell) => cell.textContent)).toEqual(["날짜", "출고 수량", "입고 수량"]);
    expect(within(table).getByText("12개")).toBeTruthy();
  });

  test("창고 응답을 금액 역할로 읽지 않는다: 요청은 같은 경로이고 모양이 틀리면 오류 상태다", async () => {
    // 서버가 금액 키가 든 본문을 창고 담당에게 보내는 일은 없지만, 그런 본문은 화면이 그리지 않는다.
    answer = () => ok(moneyBody());
    screenFor({ role: "WAREHOUSE", initial: initialLost });
    await screen.findByRole("alert", undefined, { timeout: 4000 });
    expect(screen.queryByText("23,147,300원")).toBeNull();
  });
});
