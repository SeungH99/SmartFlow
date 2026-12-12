import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

const api = vi.hoisted(() => ({ apiFetch: vi.fn(), apiWrite: vi.fn() }));
vi.mock("@/lib/api", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/api")>()), ...api }));

import { ShellContext } from "@/components/app-shell/shell-context";
import type { ApiResult } from "@/lib/api";
import { AuthRequiredContext, QueryProvider } from "@/lib/query";
import { DraftForm } from "./draft-form";

// 2.0 I-1 원본 주문번호: 주문 초안 작성(ERP-S06)의 칸과 중복 409(SB-ERP-S06-1440-external, -390-external). 상세(ERP-S07)의 칸은 order-detail.test.tsx에 있다.

const orgId = "org-1";
const userId = "user-1";

const ok = (data: unknown, status = 200): ApiResult => ({ kind: "success", status, data }) as ApiResult;
function problem(status: number, code: string, extra: Record<string, unknown> = {}): ApiResult {
  return { kind: "problem", problem: { status, code, requestId: "req-4b81e0d2", ...extra } } as ApiResult;
}
const balance = (n: number) => ({
  product: { id: `p-${n}`, sku: `TWL-${4000 + n}`, name: `수건 ${n}호` },
  on_hand: 100, reserved: 0, available: 100, updated_at: "2026-12-08T05:00:00Z",
});
const saved = {
  id: "o-1", order_no: "SO-2026-000187", status: "DRAFT", version: 1, customer: null, lines: [],
  created_at: "2026-12-08T05:30:00Z", updated_at: "2026-12-08T05:30:00Z", confirmed_at: null, shipped_at: null, movements_url: "/x",
};

function sent() {
  return api.apiWrite.mock.calls.map(([path, options]) => ({ path: String(path), ...(options as { body: Record<string, unknown>; idempotencyKey: string }) }));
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
  api.apiFetch.mockImplementation(async (path: string) => {
    const query = new URL(path, "http://localhost").searchParams;
    const prefix = (query.get("sku") ?? query.get("q") ?? "").toLowerCase();
    const rows = [balance(1)].filter((row) => row.product.sku.toLowerCase().startsWith(prefix));
    return ok({ count: rows.length, next_cursor: null, previous_cursor: null, as_of: "2026-12-09T07:38:00Z", results: rows });
  });
  api.apiWrite.mockResolvedValue(ok(saved, 201));
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

type User = ReturnType<typeof userEvent.setup>;
const field = () => screen.getByRole("textbox", { name: /^원본 주문번호/ }) as HTMLInputElement;
const slot = () => document.querySelector<HTMLElement>("[data-slot=order-external-no-field]")!;
const existingLink = () => screen.queryByRole("link", { name: /기존 주문/ });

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

describe("the original order number field of the draft form", () => {
  test("an optional mono field beside the customer field with the placeholder, the limit and the hint (both widths, CSS shows one)", () => {
    render(formTree());
    expect(slot().textContent).toContain("원본 주문번호");
    expect(slot().textContent).toContain("선택");
    expect(field().value).toBe("");
    expect(field().getAttribute("placeholder")).toBe("예: ORD-20261203-0112");
    // The field does not cut the text (a `maxlength` counts UTF-16 units of the raw text): the length is checked, see below.
    expect(field().getAttribute("maxlength")).toBeNull();
    expect(field().className).toContain("font-mono");
    expect(field().getAttribute("aria-invalid")).toBeNull();
    // 1440 text and 390 text: the screen draws both and CSS shows one, so the hint reads once either way.
    const help = document.getElementById(field().getAttribute("aria-describedby")!)!;
    expect(within(help).getByText("쇼핑몰 · 거래처에서 온 주문 번호. 같은 번호로 두 번 등록할 수 없습니다.").className).toContain("max-md:hidden");
    expect(within(help).getByText("쇼핑몰 · 거래처에서 온 주문 번호입니다.").className).toContain("md:hidden");
    const row = document.querySelector("[data-slot=order-header-fields]")!;
    expect(row.contains(document.querySelector("[data-slot=order-customer-field]"))).toBe(true);
    expect(row.contains(slot())).toBe(true);
  });

  test("a draft without a number sends no external_order_no, and spaces alone are no number", async () => {
    const user = userEvent.setup();
    render(formTree());
    await addLine(user);
    await user.type(field(), "   ");
    await user.click(screen.getByRole("button", { name: "초안 저장" }));
    await waitFor(() => expect(sent()).toHaveLength(1));
    expect(sent()[0].body).toEqual({ lines: [{ product_id: "p-1", quantity: 3 }] });
  });

  test("the number goes with the lines trimmed and as typed (case kept)", async () => {
    const user = userEvent.setup();
    render(formTree());
    await addLine(user);
    await user.type(field(), "  ord-20261203-0112  ");
    await user.click(screen.getByRole("button", { name: "초안 저장" }));
    await waitFor(() => expect(sent()).toHaveLength(1));
    expect(sent()[0].body).toEqual({ lines: [{ product_id: "p-1", quantity: 3 }], external_order_no: "ord-20261203-0112" });
  });

  test("409 EXTERNAL_ORDER_NO_ALREADY_EXISTS: the field error and the link to the existing order, the input and the lines stay, the focus is on the field", async () => {
    api.apiWrite.mockResolvedValue(
      problem(409, "EXTERNAL_ORDER_NO_ALREADY_EXISTS", { existingOrder: { id: "o-9", orderNo: "SO-2026-001279" } }),
    );
    const user = userEvent.setup();
    render(formTree());
    await addLine(user);
    await user.type(field(), "ord-20261130-0388");
    await user.click(screen.getByRole("button", { name: "초안 저장" }));
    await waitFor(() => expect(sent()).toHaveLength(1));

    const alert = await within(slot()).findByRole("alert");
    expect(alert.textContent).toBe("이미 등록된 원본 주문번호입니다");
    expect(field().getAttribute("aria-invalid")).toBe("true");
    expect(field().getAttribute("aria-describedby")).toContain(alert.id);
    expect(field().value).toBe("ord-20261130-0388");
    expect(document.activeElement).toBe(field());
    expect(existingLink()!.getAttribute("href")).toBe("/o/org-1/orders/o-9");
    expect(existingLink()!.textContent).toContain("SO-2026-001279");
    // The lines stay and no other alert is drawn for this answer.
    expect(screen.getByRole("textbox", { name: "1행 TWL-4001 수량" })).toHaveProperty("value", "3");
    expect(screen.queryByText(/요청을 처리하지 못했습니다/)).toBeNull();
    // The form is free again: the button works.
    expect((screen.getByRole("button", { name: "초안 저장" }) as HTMLButtonElement).disabled).toBe(false);

    // Typing takes the error and the link away; the next save sends the new text as a new request.
    await user.type(field(), "1");
    expect(within(slot()).queryByRole("alert")).toBeNull();
    expect(existingLink()).toBeNull();
    api.apiWrite.mockResolvedValue(ok(saved, 201));
    await user.click(screen.getByRole("button", { name: "초안 저장" }));
    await waitFor(() => expect(sent()).toHaveLength(2));
    expect(sent()[1].body.external_order_no).toBe("ord-20261130-03881");
    expect(sent()[1].idempotencyKey).not.toBe(sent()[0].idempotencyKey);
  });

  test("a 409 without the order's id and number still says it in the field, with no link", async () => {
    api.apiWrite.mockResolvedValue(problem(409, "EXTERNAL_ORDER_NO_ALREADY_EXISTS"));
    const user = userEvent.setup();
    render(formTree());
    await addLine(user);
    await user.type(field(), "ORD-1");
    await user.click(screen.getByRole("button", { name: "초안 저장" }));
    expect((await within(slot()).findByRole("alert")).textContent).toBe("이미 등록된 원본 주문번호입니다");
    expect(existingLink()).toBeNull();
  });

  test("a 400 on /external_order_no goes under the field and into the summary with the focus on the field", async () => {
    api.apiWrite.mockResolvedValue(
      problem(400, "INVALID_INPUT", { errors: [{ field: "/external_order_no", message: "원본 주문번호는 64자 이하로 입력하세요." }] }),
    );
    const user = userEvent.setup();
    render(formTree());
    await addLine(user);
    await user.type(field(), "ORD-1");
    await user.click(screen.getByRole("button", { name: "초안 저장" }));
    expect((await within(slot()).findByRole("alert")).textContent).toBe("원본 주문번호는 64자 이하로 입력하세요.");
    expect(document.activeElement).toBe(field());
    expect(existingLink()).toBeNull();
  });

  test("the field does not cut the text: a pasted space and 64 characters are all kept and saved trimmed", async () => {
    const user = userEvent.setup();
    render(formTree());
    await addLine(user);
    const value = "A".repeat(64);
    await user.click(field());
    await user.paste(` ${value} `);
    expect(field().getAttribute("maxlength")).toBeNull();
    expect(field().value).toBe(` ${value} `);
    expect(within(slot()).queryByRole("alert")).toBeNull();
    await user.click(screen.getByRole("button", { name: "초안 저장" }));
    await waitFor(() => expect(sent()).toHaveLength(1));
    expect(sent()[0].body.external_order_no).toBe(value);
  });

  test("65 characters (trimmed) is a field error in the server's words, nothing is cut or sent, and fixing it frees the save", async () => {
    const user = userEvent.setup();
    render(formTree());
    await addLine(user);
    await user.click(field());
    await user.paste("B".repeat(65));
    expect(field().value).toHaveLength(65);
    expect((await within(slot()).findByRole("alert")).textContent).toBe("원본 주문번호는 64자 이하로 입력하세요.");
    expect(field().getAttribute("aria-invalid")).toBe("true");
    await user.click(screen.getByRole("button", { name: "초안 저장" }));
    expect(sent()).toHaveLength(0);
    expect(document.activeElement).toBe(field());
    expect(field().value).toHaveLength(65);
    await user.type(field(), "{Backspace}");
    expect(within(slot()).queryByRole("alert")).toBeNull();
    await user.click(screen.getByRole("button", { name: "초안 저장" }));
    await waitFor(() => expect(sent()).toHaveLength(1));
    expect(sent()[0].body.external_order_no).toBe("B".repeat(64));
  });

  test("the limit counts characters, not UTF-16 units: 64 emoji pass and 65 do not", async () => {
    const user = userEvent.setup();
    render(formTree());
    await addLine(user);
    await user.click(field());
    await user.paste("\u{1F600}".repeat(64));
    expect(field().value).toHaveLength(128);
    expect(within(slot()).queryByRole("alert")).toBeNull();
    await user.paste("\u{1F600}");
    expect((await within(slot()).findByRole("alert")).textContent).toBe("원본 주문번호는 64자 이하로 입력하세요.");
  });

  test("a lost answer, then [결과 확인] replays the stored 409: the field error and the link, the form is free again", async () => {
    api.apiWrite.mockResolvedValue(problem(500, "INTERNAL_ERROR"));
    const user = userEvent.setup();
    render(formTree());
    await addLine(user);
    await user.type(field(), "ord-20261130-0388");
    await user.click(screen.getByRole("button", { name: "초안 저장" }));
    const check = await screen.findByRole("button", { name: "결과 확인" });
    expect(sent()).toHaveLength(1);
    api.apiWrite.mockResolvedValue(
      problem(409, "EXTERNAL_ORDER_NO_ALREADY_EXISTS", { existingOrder: { id: "o-9", orderNo: "SO-2026-001279" } }),
    );
    await user.click(check);

    expect((await within(slot()).findByRole("alert")).textContent).toBe("이미 등록된 원본 주문번호입니다");
    expect(existingLink()!.getAttribute("href")).toBe("/o/org-1/orders/o-9");
    expect(document.activeElement).toBe(field());
    expect(field().readOnly).toBe(false);
    expect(field().value).toBe("ord-20261130-0388");
    expect(document.querySelector("[data-slot=pending-draft-alert]")).toBeNull();
    expect((screen.getByRole("button", { name: "초안 저장" }) as HTMLButtonElement).disabled).toBe(false);
    // The check sent the same key and body (the server replays the stored answer).
    expect(sent()[1].idempotencyKey).toBe(sent()[0].idempotencyKey);
  });

  test("an unsaved number is unsaved work: the leave question names it", async () => {
    const user = userEvent.setup();
    render(formTree());
    await user.type(field(), "ORD-1");
    const link = screen.getByRole("link", { name: "주문 목록" });
    await user.click(link);
    expect(await screen.findByRole("alertdialog")).toBeTruthy();
    expect(screen.getByRole("alertdialog").textContent).toContain("원본 주문번호 ORD-1");
  });
});
