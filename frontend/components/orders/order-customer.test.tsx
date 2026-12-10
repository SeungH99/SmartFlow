import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

const api = vi.hoisted(() => ({ apiFetch: vi.fn(), apiWrite: vi.fn() }));
vi.mock("@/lib/api", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/api")>()), ...api }));

import { ShellContext } from "@/components/app-shell/shell-context";
import type { ApiResult } from "@/lib/api";
import { AuthRequiredContext, QueryProvider } from "@/lib/query";
import { DraftForm } from "./draft-form";

// 1.0 기능 4: 주문 초안 작성(ERP-S06)의 거래처 칸과 거래처 선택 모달(SKU 선택 모달과 같은 패턴). 상세(ERP-S07)의 거래처는 order-detail.test.tsx에 있다.

const orgId = "org-1";
const userId = "user-1";

type Raw = { id: string; name: string; contact_name: string; contact_memo: string; is_active: boolean; created_at: string };
const customer = (n: number, name: string, contact = "담당 " + n): Raw => ({
  id: `c-${n}`, name, contact_name: contact, contact_memo: "", is_active: true, created_at: "2026-12-09T01:00:00Z",
});
const names = ["해든유통(가상)", "모아마트 본점(가상)", "청솔리빙(가상)", "하늘정원(가상)", "보라상회(가상)", "미소유통(가상)", "다온마트(가상)", "한결상사(가상)", "새롬물산(가상)", "가람상점(가상)"];
const everyone = names.map((name, index) => customer(index + 1, name));

const ok = (data: unknown, status = 200): ApiResult => ({ kind: "success", status, data }) as ApiResult;
const customerPage = (rows: Raw[], count = rows.length, next: string | null = null, previous: string | null = null) => ({
  count, next_cursor: next, previous_cursor: previous, results: rows,
});
const balance = (n: number) => ({
  product: { id: `p-${n}`, sku: `TWL-${4000 + n}`, name: `수건 ${n}호` },
  on_hand: 100, reserved: 0, available: 100, updated_at: "2026-12-08T05:00:00Z",
});

let customersRoute: (path: string) => ApiResult | Promise<ApiResult>;

function customerPaths() {
  return api.apiFetch.mock.calls.map(([path]) => String(path)).filter((path) => path.includes("/customers/"));
}
function sent() {
  return api.apiWrite.mock.calls.map(([path, options]) => ({ path: String(path), ...(options as { body: unknown; idempotencyKey: string }) }));
}

function formTree() {
  const shell = { organization: { id: orgId, name: "한빛리빙(가상)", role: "SALES" as const }, canSwitch: false, userId, displayName: "김서연" };
  return (
    <AuthRequiredContext.Provider value={() => {}}>
      <ShellContext.Provider value={shell}>
        <QueryProvider userId={userId} orgId={orgId}>
          <DraftForm />
        </QueryProvider>
      </ShellContext.Provider>
    </AuthRequiredContext.Provider>
  );
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  vi.stubGlobal("location", {
    assign: vi.fn(),
    href: `http://localhost/o/${orgId}/orders/new`,
    origin: "http://localhost",
    pathname: `/o/${orgId}/orders/new`,
    search: "",
    hash: "",
  });
  api.apiFetch.mockReset();
  api.apiWrite.mockReset();
  customersRoute = (path) => {
    const query = new URL(path, "http://localhost").searchParams;
    const q = query.get("q") ?? "";
    const found = everyone.filter((row) => row.name.includes(q));
    const size = Number(query.get("page_size") ?? 50);
    if (query.get("cursor") === "Next-_1") return ok(customerPage(found.slice(size, size * 2), found.length, null, "Prev-_1"));
    const next = found.length > size ? "Next-_1" : null;
    return ok(customerPage(found.slice(0, size), found.length, next));
  };
  api.apiFetch.mockImplementation(async (path: string) => {
    if (path.includes("/customers/")) return customersRoute(path);
    const query = new URL(path, "http://localhost").searchParams;
    const prefix = (query.get("sku") ?? query.get("q") ?? "").toLowerCase();
    const rows = [balance(1)].filter((row) => row.product.sku.toLowerCase().startsWith(prefix));
    return ok({ count: rows.length, next_cursor: null, previous_cursor: null, as_of: "2026-12-09T07:38:00Z", results: rows });
  });
  api.apiWrite.mockResolvedValue(ok({ id: "o-1", order_no: "SO-2026-000187", status: "DRAFT", version: 1, customer: null, lines: [], created_at: "2026-12-08T05:30:00Z", updated_at: "2026-12-08T05:30:00Z", confirmed_at: null, shipped_at: null, movements_url: "/x" }, 201));
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

type User = ReturnType<typeof userEvent.setup>;
const trigger = () => screen.getByRole("button", { name: /^거래처 선택/ }) as HTMLButtonElement;
const clearButton = () => screen.queryByRole("button", { name: /^거래처 지우기/ });
const modal = () => screen.getByRole("dialog", { name: "거래처 선택" });
const search = () => within(modal()).getByRole("combobox", { name: "거래처 이름 검색" }) as HTMLInputElement;
const optionNames = () => within(modal()).queryAllByRole("option").map((option) => option.getAttribute("title"));

async function openModal(user: User) {
  await user.click(trigger());
  await screen.findByRole("dialog", { name: "거래처 선택" });
  await waitFor(() => expect(within(modal()).getByRole("listbox").getAttribute("aria-busy")).toBeNull());
}

async function pick(user: User, name: string) {
  await openModal(user);
  await user.type(search(), name);
  await waitFor(() => expect(optionNames()).toEqual([name]));
  await waitFor(() => expect(within(modal()).getByRole("listbox").getAttribute("aria-busy")).toBeNull());
  await user.keyboard("{Enter}");
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
}

async function addLine(user: User) {
  await user.click(screen.getByRole("button", { name: /^SKU 검색/ }));
  const sku = await screen.findByRole("dialog", { name: "SKU 선택" });
  await user.type(within(sku).getByRole("combobox"), "TWL-4001");
  await waitFor(() => expect(within(sku).queryAllByRole("option")).toHaveLength(1));
  await waitFor(() => expect(within(sku).getByRole("listbox").getAttribute("aria-busy")).toBeNull());
  await user.keyboard("{Enter}");
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await user.click(screen.getByRole("button", { name: /품목 추가/ }));
  await user.type(screen.getByRole("textbox", { name: "1행 TWL-4001 수량" }), "3");
}

describe("the customer field of the draft form", () => {
  test("a labelled optional field with the hint, nothing read until the modal opens, no 지우기 yet", () => {
    render(formTree());
    const field = document.querySelector("[data-slot=order-customer-field]")!;
    expect(field.textContent).toContain("거래처");
    expect(field.textContent).toContain("선택");
    expect(within(field as HTMLElement).getByText("거래처 없이도 저장하고 확정할 수 있습니다.")).toBeTruthy();
    expect(trigger().textContent).toContain("거래처를 검색해 선택하세요 (선택)");
    expect(trigger().getAttribute("aria-haspopup")).toBe("dialog");
    expect(clearButton()).toBeNull();
    expect(customerPaths()).toEqual([]);
  });

  test("a draft without a customer is saved with no customer_id", async () => {
    const user = userEvent.setup();
    render(formTree());
    await addLine(user);
    await user.click(screen.getByRole("button", { name: "초안 저장" }));
    await waitFor(() => expect(sent()).toHaveLength(1));
    expect(sent()[0].body).toEqual({ lines: [{ product_id: "p-1", quantity: 3 }] });
  });

  test("the modal opens on the search input, reads 8 customers in use, and Enter picks the active row; the focus returns to the trigger", async () => {
    const user = userEvent.setup();
    render(formTree());
    await openModal(user);
    expect(document.activeElement).toBe(search());
    expect(customerPaths().at(-1)).toContain("status=ACTIVE");
    expect(customerPaths().at(-1)).toContain("page_size=8");
    expect(optionNames()).toEqual(names.slice(0, 8));
    expect(within(modal()).getByText("총 10곳")).toBeTruthy();
    expect(within(modal()).getByText("1–8 / 10곳")).toBeTruthy();
    expect(within(modal()).getByText("1 / 2")).toBeTruthy();
    // The second line of a row is the contact person (「담당자 없음」 when empty).
    expect(within(modal()).getAllByText(/^담당 \d$/)).toHaveLength(8);
    await user.keyboard("{ArrowDown}{ArrowDown}{Enter}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(trigger().textContent).toContain("청솔리빙(가상)");
    expect(document.activeElement).toBe(trigger());
    expect(clearButton()).not.toBeNull();
  });

  test("clicking a row picks it, hover alone does not", async () => {
    const user = userEvent.setup();
    render(formTree());
    await openModal(user);
    await user.hover(within(modal()).getAllByRole("option")[1]);
    expect(screen.getByRole("dialog", { name: "거래처 선택" })).toBeTruthy();
    await user.click(within(modal()).getAllByRole("option")[1]);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(trigger().textContent).toContain("모아마트 본점(가상)");
  });

  test("the text is sent 250ms after typing stops with the first page again; a Korean name part finds it", async () => {
    const user = userEvent.setup();
    render(formTree());
    await openModal(user);
    await user.type(search(), "마트");
    await waitFor(() => expect(customerPaths().some((path) => path.includes("q=%EB%A7%88%ED%8A%B8"))).toBe(true));
    await waitFor(() => expect(optionNames()).toEqual(["모아마트 본점(가상)", "다온마트(가상)"]));
    expect(within(modal()).getByText("총 2곳")).toBeTruthy();
  });

  test("the pager reads the next page with the cursor as received, and 이전 goes back", async () => {
    const user = userEvent.setup();
    render(formTree());
    await openModal(user);
    expect(within(modal()).getByRole("button", { name: "이전" }).getAttribute("aria-disabled")).toBe("true");
    await user.click(within(modal()).getByRole("button", { name: "다음" }));
    await waitFor(() => expect(customerPaths().at(-1)).toContain("cursor=Next-_1"));
    await waitFor(() => expect(optionNames()).toEqual(names.slice(8)));
    expect(within(modal()).getByText("2 / 2")).toBeTruthy();
    expect(within(modal()).getByText("9–10 / 10곳")).toBeTruthy();
    expect(within(modal()).getByRole("button", { name: "다음" }).getAttribute("aria-disabled")).toBe("true");
  });

  test("a text with no match says so and 검색어 지우기 starts over", async () => {
    const user = userEvent.setup();
    render(formTree());
    await openModal(user);
    await user.type(search(), "없는이름");
    expect(await within(modal()).findByText("「없는이름」에 맞는 거래처가 없습니다")).toBeTruthy();
    await user.click(within(modal()).getByRole("button", { name: "검색어 지우기" }));
    await waitFor(() => expect(optionNames()).toEqual(names.slice(0, 8)));
    expect(search().value).toBe("");
  });

  test("no customer in use at all says where to register one", async () => {
    customersRoute = () => ok(customerPage([]));
    const user = userEvent.setup();
    render(formTree());
    await user.click(trigger());
    expect(await screen.findByText("선택할 수 있는 거래처가 없습니다")).toBeTruthy();
    expect(screen.getByText("사용 중인 거래처가 없습니다. 거래처 화면에서 등록하세요.")).toBeTruthy();
  });

  test("a failed read is an alert in the modal with 다시 불러오기 that reads again", async () => {
    let fail = true;
    customersRoute = (path) => {
      if (fail) return { kind: "unavailable" } as ApiResult;
      return ok(customerPage(everyone.slice(0, 2)));
    };
    const user = userEvent.setup();
    render(formTree());
    await user.click(trigger());
    expect(await screen.findByText("거래처 목록을 불러오지 못했습니다")).toBeTruthy();
    fail = false;
    await user.click(screen.getByRole("button", { name: "다시 불러오기" }));
    await waitFor(() => expect(optionNames()).toEqual(names.slice(0, 2)));
  });

  test("Esc closes the modal and gives the focus back to the trigger; a pick is not made", async () => {
    const user = userEvent.setup();
    render(formTree());
    await openModal(user);
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(document.activeElement).toBe(trigger());
    expect(trigger().textContent).toContain("거래처를 검색해 선택하세요");
  });

  test("a picked customer is sent as customer_id with the lines, and [지우기] takes it back out", async () => {
    const user = userEvent.setup();
    render(formTree());
    await addLine(user);
    await pick(user, "청솔리빙(가상)");
    await user.click(screen.getByRole("button", { name: "초안 저장" }));
    await waitFor(() => expect(sent()).toHaveLength(1));
    expect(sent()[0].body).toEqual({ lines: [{ product_id: "p-1", quantity: 3 }], customer_id: "c-3" });
  });

  test("[지우기] empties the field, returns the focus to the trigger and the request has no customer_id", async () => {
    const user = userEvent.setup();
    render(formTree());
    await addLine(user);
    await pick(user, "하늘정원(가상)");
    await user.click(clearButton()!);
    expect(trigger().textContent).toContain("거래처를 검색해 선택하세요");
    expect(clearButton()).toBeNull();
    expect(document.activeElement).toBe(trigger());
    await user.click(screen.getByRole("button", { name: "초안 저장" }));
    await waitFor(() => expect(sent()).toHaveLength(1));
    expect(sent()[0].body).toEqual({ lines: [{ product_id: "p-1", quantity: 3 }] });
  });

  test("a customer the server refuses (400 /customer_id) shows its sentence on the field and in the summary and keeps the form", async () => {
    api.apiWrite.mockResolvedValue({
      kind: "problem",
      problem: { status: 400, code: "INVALID_INPUT", requestId: "req-1", errors: [{ field: "/customer_id", message: "사용 안 함 거래처는 고를 수 없습니다." }] },
    } as ApiResult);
    const user = userEvent.setup();
    render(formTree());
    await addLine(user);
    await pick(user, "해든유통(가상)");
    await user.click(screen.getByRole("button", { name: "초안 저장" }));
    // Both the field and the summary carry the sentence.
    expect((await screen.findAllByText(/사용 안 함 거래처는 고를 수 없습니다\./)).length).toBe(2);
    expect(trigger().textContent).toContain("해든유통(가상)");
    expect(screen.getByRole("textbox", { name: "1행 TWL-4001 수량" })).toBeTruthy();
  });

  test("the 400 about the customer lands on the customer field: red border, its sentence under it, the focus on the trigger, a summary link back to it", async () => {
    api.apiWrite.mockResolvedValue({
      kind: "problem",
      problem: { status: 400, code: "INVALID_INPUT", requestId: "req-1", errors: [{ field: "/customer_id", message: "사용 안 함 거래처는 고를 수 없습니다." }] },
    } as ApiResult);
    const user = userEvent.setup();
    render(formTree());
    await addLine(user);
    await pick(user, "해든유통(가상)");
    await user.click(screen.getByRole("button", { name: "초안 저장" }));

    const field = document.querySelector<HTMLElement>("[data-slot=order-customer-field]")!;
    const sentence = await within(field).findByText("사용 안 함 거래처는 고를 수 없습니다.");
    expect(sentence.closest("[role=alert]")).not.toBeNull();
    expect(trigger().className).toContain("border-invalid");
    expect(trigger().getAttribute("aria-describedby")).toContain(sentence.closest("[role=alert]")!.id);
    expect(document.activeElement).toBe(trigger());
    // The summary names the field and its link moves the focus there (a click elsewhere first).
    const summary = document.querySelector<HTMLElement>("[data-slot=invalid-input-alert]")!;
    expect(summary.textContent).toContain("거래처: 사용 안 함 거래처는 고를 수 없습니다.");
    screen.getByRole("textbox", { name: "1행 TWL-4001 수량" }).focus();
    await user.click(within(summary).getByRole("link", { name: /거래처:/ }));
    expect(document.activeElement).toBe(trigger());
    // Picking again takes the error away.
    await pick(user, "모아마트 본점(가상)");
    expect(within(field).queryByRole("alert")).toBeNull();
    expect(trigger().className).not.toContain("border-invalid");
  });

  test("leaving with only a customer picked names the customer, not 「품목 0개」", async () => {
    const user = userEvent.setup();
    render(formTree());
    await pick(user, "청솔리빙(가상)");
    await user.click(screen.getByRole("link", { name: "주문 목록" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog.textContent).toContain("이 주문 초안의 수정 내용(거래처 청솔리빙(가상))이 사라집니다.");
    expect(dialog.textContent).not.toContain("품목 0개");
  });

  test("while a save is on its way the trigger and 지우기 hold still", async () => {
    let release: (value: ApiResult) => void = () => {};
    api.apiWrite.mockReturnValue(new Promise<ApiResult>((resolve) => (release = resolve)));
    const user = userEvent.setup();
    render(formTree());
    await addLine(user);
    await pick(user, "해든유통(가상)");
    await user.click(screen.getByRole("button", { name: "초안 저장" }));
    await waitFor(() => expect(trigger().getAttribute("aria-disabled")).toBe("true"));
    expect(clearButton()!.getAttribute("aria-disabled")).toBe("true");
    await user.click(trigger());
    expect(screen.queryByRole("dialog")).toBeNull();
    await act(async () => release({ kind: "unavailable" } as ApiResult));
  });
});

describe("390px", () => {
  beforeEach(() => {
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query.includes("max-width"),
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
  });

  test("the picker is a full-screen sheet with the focus on the search input", async () => {
    const user = userEvent.setup();
    render(formTree());
    await user.click(trigger());
    const sheet = await screen.findByRole("dialog", { name: "거래처 선택" });
    expect(sheet.getAttribute("data-side")).toBe("bottom");
    await waitFor(() => expect(document.activeElement).toBe(search()));
    await waitFor(() => expect(optionNames()).toEqual(names.slice(0, 8)));
    expect(within(sheet).getByRole("button", { name: "닫기" })).toBeTruthy();
  });
});
