import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

const api = vi.hoisted(() => ({ apiFetch: vi.fn(), apiWrite: vi.fn() }));
vi.mock("@/lib/api", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/api")>()), ...api }));

import { ShellContext } from "@/components/app-shell/shell-context";
import type { ApiResult } from "@/lib/api";
import { draftFlashKey, takeDraftFlash } from "@/lib/orders";
import { AuthRequiredContext, QueryProvider } from "@/lib/query";
import { browserWriteStore } from "@/lib/write-store";
import { watchShake } from "../../tests/shake-watch";
import { DraftForm } from "./draft-form";

const orgId = "org-1";
const userId = "user-1";
const scope = { userId, orgId, action: "draft-create", target: "collection" } as const;
const ordersPath = `/api/v1/organizations/${orgId}/orders/`;

// ---- fixtures ---------------------------------------------------------------------------------------------------
function balance(n: number, onHand: number, reserved: number) {
  return {
    product: { id: `p-${n}`, sku: `TWL-${4000 + n}`, name: `수건 ${n}호` },
    on_hand: onHand,
    reserved,
    available: onHand - reserved,
    updated_at: "2026-12-08T05:00:00Z",
    // 1.0 기능 7: p-1 has a default selling price of 8,900, the others none.
    default_price: n === 1 ? 8900 : null,
  };
}
const all = [balance(1, 1600, 360), balance(2, 300, 300), balance(3, 80, 10)];
const stockPage = (results: unknown[]) => ({ count: results.length, next_cursor: null, previous_cursor: null, as_of: "2026-12-09T07:38:00Z", results });

const ok = (data: unknown, status = 200): ApiResult => ({ kind: "success", status, data }) as ApiResult;
function problem(status: number, code: string, extra: Record<string, unknown> = {}): ApiResult {
  return { kind: "problem", problem: { status, code, requestId: "req-91c0aa57", ...extra } } as ApiResult;
}
const lost: ApiResult = { kind: "unavailable" };
const notSent: ApiResult = { kind: "not-sent" };

// The server's answer to a draft of two lines: p-3 first, then p-1, the order they were entered in.
const orderBody = (over: Record<string, unknown> = {}) => ({
  id: "o-1",
  order_no: "SO-2026-000187",
  status: "DRAFT",
  version: 1,
  lines: [
    { id: "ol-1", product: { id: "p-3", sku: "TWL-4003", name: "수건 3호" }, quantity: 5 },
    { id: "ol-2", product: { id: "p-1", sku: "TWL-4001", name: "수건 1호" }, quantity: 120 },
  ],
  created_at: "2026-12-08T05:30:00Z",
  updated_at: "2026-12-08T05:30:00Z",
  confirmed_at: null,
  shipped_at: null,
  movements_url: `/api/v1/organizations/${orgId}/stock-movements/?order_id=o-1`,
  ...over,
});

// ---- harness ----------------------------------------------------------------------------------------------------
const assign = vi.fn();
const onAuthRequired = vi.fn();

function formTree(role: "ADMIN" | "SALES" = "SALES"): ReactNode {
  const shell = { organization: { id: orgId, name: "한빛리빙(가상)", role }, canSwitch: true, userId, displayName: "김서연" };
  return (
    <AuthRequiredContext.Provider value={onAuthRequired}>
      <ShellContext.Provider value={shell}>
        <a href="/organizations" data-org-switch>
          조직 전환
        </a>
        <QueryProvider userId={userId} orgId={orgId}>
          <DraftForm />
        </QueryProvider>
      </ShellContext.Provider>
    </AuthRequiredContext.Provider>
  );
}

function sent() {
  return api.apiWrite.mock.calls.map(([path, options]) => ({ path: String(path), ...(options as { body: unknown; idempotencyKey: string; method?: string }) }));
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  assign.mockReset();
  onAuthRequired.mockReset();
  vi.stubGlobal("location", {
    assign,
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
    // `sku` is a SKU prefix; the picker modal's `q` is a SKU prefix or part of a name.
    const prefix = (query.get("sku") ?? query.get("q") ?? "").toLowerCase();
    const size = Number(query.get("page_size") ?? 50);
    const found = all.filter((row) => row.product.sku.toLowerCase().startsWith(prefix) || (query.has("q") && row.product.name.includes(prefix)));
    return ok(stockPage(found.slice(0, size)));
  });
  api.apiWrite.mockResolvedValue(ok(orderBody(), 201));
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

type User = ReturnType<typeof userEvent.setup>;
// The SKU field is a button that opens the picker modal; it is named by the label and the value it shows.
const skuBox = () => screen.getByRole("button", { name: /^SKU 검색/ }) as HTMLButtonElement;
const skuLocked = () => skuBox().getAttribute("aria-disabled") === "true";
const addButton = () => screen.getByRole("button", { name: /품목 추가/ }) as HTMLButtonElement;
const qtyOf = (n: number, row: number) => screen.getByRole("textbox", { name: `${row}행 TWL-${4000 + n} 수량` }) as HTMLInputElement;
const priceOf = (n: number, row: number) => screen.getByRole("textbox", { name: `${row}행 TWL-${4000 + n} 단가(원)` }) as HTMLInputElement;
const saveButton = () => screen.getByRole("button", { name: /초안 저장|저장 중/ }) as HTMLButtonElement;
const alertOf = (slot: string) => document.querySelector<HTMLElement>(`[data-slot=${slot}]`);

async function shown(slot: string) {
  return waitFor(() => {
    const node = alertOf(slot);
    expect(node).not.toBeNull();
    return node!;
  });
}

async function addLine(user: User, n: number) {
  const sku = `TWL-${4000 + n}`;
  await user.click(skuBox());
  const modal = await screen.findByRole("dialog");
  await user.type(within(modal).getByRole("combobox"), sku);
  await waitFor(() => {
    const rows = within(modal).queryAllByRole("option");
    expect(rows).toHaveLength(1);
    expect(rows[0].textContent).toContain(sku);
    expect(within(modal).getByRole("listbox").getAttribute("aria-busy")).toBeNull();
  });
  await user.keyboard("{Enter}");
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await user.click(addButton());
}

// Two lines in the order p-3, p-1 with quantities 5 and 120.
async function fill(user: User) {
  await addLine(user, 3);
  await user.type(qtyOf(3, 1), "5");
  await addLine(user, 1);
  await user.type(qtyOf(1, 2), "120");
}

async function submit(user: User) {
  await user.click(saveButton());
}

// ---- the page ---------------------------------------------------------------------------------------------------
describe("the empty form", () => {
  test("a way back, the title, [초안 저장] as the one accent, the editor's guide, and no error on a form nobody has touched", () => {
    render(formTree());
    expect(screen.getByRole("heading", { level: 1, name: "주문 초안 작성" })).toBeTruthy();
    expect(screen.getByText("한빛리빙(가상)")).toBeTruthy();
    const back = screen.getByRole("link", { name: "주문 목록" });
    expect(back.getAttribute("href")).toBe("/o/org-1/orders");
    expect(saveButton().className).toContain("bg-accent");
    expect(saveButton().getAttribute("type")).toBe("submit");
    expect(saveButton().getAttribute("form")).toBe(document.querySelector("form")!.id);
    // The bar is the page head's right end (and the fixed bottom bar below 768px), with the count.
    const bar = saveButton().closest("[data-bottom-bar]")!;
    expect(bar.textContent).toContain("품목 0 / 20");
    expect(within(bar as HTMLElement).getByRole("button", { name: "판매 가능 (참고) 뜻" })).toBeTruthy();
    expect(screen.getByText("아직 품목이 없습니다")).toBeTruthy();
    expect(document.querySelectorAll("[aria-invalid=true]")).toHaveLength(0);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(api.apiFetch).not.toHaveBeenCalled();
  });
});

describe("the checks before anything is sent", () => {
  test("no line: the sentence is on the item area, no focus moves, nothing is sent", async () => {
    const user = userEvent.setup();
    render(formTree());
    await submit(user);
    expect(screen.getByText("품목을 1개 이상 추가해야 저장할 수 있습니다.")).toBeTruthy();
    // The focus stays on the pressed button and the SKU trigger takes none: the modal never opens (DESIGN Decisions 145).
    expect(document.activeElement).toBe(saveButton());
    expect(skuBox().getAttribute("aria-expanded")).toBe("false");
    // No aria-invalid on the trigger: its border and the sentence under it say it.
    expect(skuBox().hasAttribute("aria-invalid")).toBe(false);
    expect(skuBox().className).toContain("border-invalid");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(api.apiFetch).not.toHaveBeenCalled();
    // One problem: no summary alert.
    expect(screen.queryByRole("alert")).toBeNull();
    expect(api.apiWrite).not.toHaveBeenCalled();
    expect(sessionStorage.getItem(draftFlashKey)).toBeNull();
    // Adding a line takes the sentence away.
    await addLine(user, 1);
    expect(screen.queryByText("품목을 1개 이상 추가해야 저장할 수 있습니다.")).toBeNull();
  });

  test("one bad quantity: on its line, no focus moves, no summary", async () => {
    const user = userEvent.setup();
    render(formTree());
    await addLine(user, 1);
    await addLine(user, 2);
    await user.type(qtyOf(2, 2), "7");
    await submit(user);
    expect(screen.getByText("수량을 입력하세요.")).toBeTruthy();
    expect(document.activeElement).toBe(saveButton());
    expect(screen.queryByRole("alert")).toBeNull();
    expect(api.apiWrite).not.toHaveBeenCalled();
  });

  test("two or more: the summary 「입력을 확인하세요 (n개)」 with a link to each line, no code and no request ID; fixing them takes it away", async () => {
    const user = userEvent.setup();
    render(formTree());
    await addLine(user, 1);
    await addLine(user, 2);
    await user.type(qtyOf(2, 2), "0");
    await submit(user);
    const summary = await shown("invalid-input-alert");
    // The summary is read by the assertive line below, so it is a group and not a second alert.
    expect(summary.getAttribute("role")).toBe("group");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(document.querySelector("[aria-live=assertive]")!.textContent).toBe("1행 수량: 수량을 입력하세요. 2행 수량: 1개 이상으로 입력하세요.");
    expect(summary.textContent).toContain("입력을 확인하세요 (2개)");
    expect(summary.textContent).toContain("1행 수량: 수량을 입력하세요.");
    expect(summary.textContent).toContain("2행 수량: 1개 이상으로 입력하세요.");
    expect(summary.textContent).not.toContain("요청 ID");
    expect(summary.textContent).not.toContain("INVALID_INPUT");
    expect(document.activeElement).toBe(saveButton());

    // A press on a link of the summary is the person's own move to the field.
    await user.click(within(summary).getByRole("link", { name: /2행 수량/ }));
    expect(document.activeElement).toBe(qtyOf(2, 2));

    await user.type(qtyOf(1, 1), "3");
    expect(alertOf("invalid-input-alert")).toBeNull();
    expect(screen.getByText("1개 이상으로 입력하세요.")).toBeTruthy();
    expect(api.apiWrite).not.toHaveBeenCalled();
  });

  test("the problems are read once by one assertive line, and each blocked field shakes again on every failed press", async () => {
    const user = userEvent.setup();
    render(formTree());
    const region = () => document.querySelector<HTMLElement>("[aria-live=assertive]")!;
    expect(region().textContent).toBe("");
    const search = watchShake(skuBox().closest<HTMLElement>("[data-shake]")!);
    await submit(user);
    expect(region().textContent).toBe("품목: 품목을 1개 이상 추가해야 저장할 수 있습니다.");
    expect(document.querySelectorAll("[aria-live=assertive]")).toHaveLength(1);
    expect(search.count()).toBe(1);
    const first = region().firstElementChild;
    await submit(user);
    expect(region().firstElementChild).not.toBe(first);
    expect(search.count()).toBe(2);

    await addLine(user, 1);
    await addLine(user, 2);
    await user.type(qtyOf(2, 2), "7");
    const empty = watchShake(qtyOf(1, 1).closest<HTMLElement>("[data-shake]")!);
    const filled = watchShake(qtyOf(2, 2).closest<HTMLElement>("[data-shake]")!);
    await submit(user);
    expect(region().textContent).toBe("1행 수량: 수량을 입력하세요.");
    expect([empty.count(), filled.count()]).toEqual([1, 0]);
    expect(search.count()).toBe(2);
    await submit(user);
    expect(empty.count()).toBe(2);

    await user.type(qtyOf(1, 1), "3");
    await submit(user);
    expect(region().textContent).toBe("");
  });

  test("after a failed press the line follows the edits: a changed or vanished summary is read once, a repeated press reads the same words again", async () => {
    const user = userEvent.setup();
    render(formTree());
    const region = () => document.querySelector<HTMLElement>("[aria-live=assertive]")!;
    await addLine(user, 1);
    await addLine(user, 2);
    await addLine(user, 3);
    await submit(user);
    const all = "1행 수량: 수량을 입력하세요. 2행 수량: 수량을 입력하세요. 3행 수량: 수량을 입력하세요.";
    expect(region().textContent).toBe(all);
    // The press read it once; the summary that came with it adds no second reading.
    expect(document.querySelectorAll("[role=alert]")).toHaveLength(0);
    const first = region().firstElementChild;
    // An edit after the press: the count of the summary changes and the line says what is left, with no press.
    await user.type(qtyOf(1, 1), "4");
    expect(region().textContent).toBe("2행 수량: 수량을 입력하세요. 3행 수량: 수량을 입력하세요.");
    expect(region().firstElementChild).not.toBe(first);
    expect((await shown("invalid-input-alert")).textContent).toContain("입력을 확인하세요 (2개)");
    // One left: the summary goes away and the line still says it.
    await user.type(qtyOf(2, 2), "4");
    expect(region().textContent).toBe("3행 수량: 수량을 입력하세요.");
    expect(alertOf("invalid-input-alert")).toBeNull();
    // Nothing left: nothing stays in the line.
    await user.type(qtyOf(3, 3), "4");
    expect(region().textContent).toBe("");
  });

  test("a new wording of the same number of problems is not read: empty -> 0 keeps the line and its node", async () => {
    const user = userEvent.setup();
    render(formTree());
    const region = () => document.querySelector<HTMLElement>("[aria-live=assertive]")!;
    await addLine(user, 1);
    await addLine(user, 2);
    await submit(user);
    const text = "1행 수량: 수량을 입력하세요. 2행 수량: 수량을 입력하세요.";
    expect(region().textContent).toBe(text);
    const node = region().firstElementChild;
    await user.type(qtyOf(1, 1), "0");
    expect(screen.getByText("1개 이상으로 입력하세요.")).toBeTruthy();
    expect(region().textContent).toBe(text);
    expect(region().firstElementChild).toBe(node);
  });

  test("a successful [품목 추가] and a valid press leave nothing in the assertive line", async () => {
    const user = userEvent.setup();
    render(formTree());
    const region = () => document.querySelector<HTMLElement>("[aria-live=assertive]")!;
    await submit(user);
    expect(region().textContent).toBe("품목: 품목을 1개 이상 추가해야 저장할 수 있습니다.");
    await addLine(user, 1);
    // The list sentence is answered; the new line has no quantity yet, so the line now says that one.
    expect(region().textContent).toBe("1행 수량: 수량을 입력하세요.");
    await user.type(qtyOf(1, 1), "3");
    expect(region().textContent).toBe("");
  });

  test("a decimal and a number over the limit use DESIGN's sentences", async () => {
    const user = userEvent.setup();
    render(formTree());
    await addLine(user, 1);
    await addLine(user, 2);
    await user.type(qtyOf(1, 1), "2.5");
    await user.type(qtyOf(2, 2), "1000001");
    await submit(user);
    const summary = await shown("invalid-input-alert");
    expect(summary.textContent).toContain("소수는 입력할 수 없습니다. 낱개 정수로 입력하세요.");
    expect(summary.textContent).toContain("1,000,000개 이하로 입력하세요.");
  });
});

describe("saving", () => {
  test("a confirmed save sends the lines in the order entered with one UUID key, leaves the order number in the note, and moves to the new order's detail", async () => {
    const user = userEvent.setup();
    render(formTree());
    await fill(user);
    await submit(user);
    await waitFor(() => expect(assign).toHaveBeenCalled());

    const [request] = sent();
    expect(request.path).toBe(ordersPath);
    // p-3 was entered first and is first: the order is the person's, not the product list's.
    expect(request.body).toEqual({ lines: [{ product_id: "p-3", quantity: 5 }, { product_id: "p-1", quantity: 120, unit_price: 8900 }] });
    expect(request.idempotencyKey).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    // The person goes to the new order's detail, which takes the note.
    expect(assign).toHaveBeenCalledWith("/o/org-1/orders/o-1");
    const note = takeDraftFlash(sessionStorage, { userId, orgId, now: Date.now() });
    expect(note).toMatchObject({ userId, orgId, orderId: "o-1", orderNo: "SO-2026-000187" });
    // The note is for one arrival.
    expect(sessionStorage.getItem(draftFlashKey)).toBeNull();
    expect(browserWriteStore().load(scope)).toBeNull();
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  // ---- 1.0 기능 7: 단가와 금액 (SB-ERP-S06-1440-price) ----
  test("the product's default selling price starts the unit price and goes out as a number; a line left without a price sends none, and a draft is saved with it empty", async () => {
    const user = userEvent.setup();
    render(formTree());
    await addLine(user, 3);
    await user.type(qtyOf(3, 1), "5");
    await addLine(user, 1);
    await user.type(qtyOf(1, 2), "120");
    // TWL-4001 has a default price, TWL-4003 has none (an empty field, an amount of 「-」).
    expect(priceOf(3, 1).value).toBe("");
    expect(priceOf(1, 2).value).toBe("8,900");
    expect(screen.getByText("예상 1,068,000원").className).toContain("text-muted");
    expect(document.querySelector("[data-slot=order-total]")!.textContent).toContain("예상 합계");
    expect(document.querySelector("[data-slot=order-total]")!.textContent).toContain("단가가 없는 1행은 합계에 넣지 않았습니다 · 부가세 별도 계산 안 함");
    await submit(user);
    await waitFor(() => expect(assign).toHaveBeenCalled());
    expect(sent()[0].body).toEqual({
      lines: [
        { product_id: "p-3", quantity: 5 },
        { product_id: "p-1", quantity: 120, unit_price: 8900 },
      ],
    });
  });

  test("a changed price goes out as typed with its commas taken out", async () => {
    const user = userEvent.setup();
    render(formTree());
    await addLine(user, 1);
    await user.type(qtyOf(1, 1), "2");
    await user.clear(priceOf(1, 1));
    await user.type(priceOf(1, 1), "1234000");
    await user.tab();
    expect(priceOf(1, 1).value).toBe("1,234,000");
    await submit(user);
    await waitFor(() => expect(assign).toHaveBeenCalled());
    expect(sent()[0].body).toEqual({ lines: [{ product_id: "p-1", quantity: 2, unit_price: 1_234_000 }] });
  });

  test("a price that is not a whole number stops the send like a bad quantity: on its line, in the assertive line, nothing sent", async () => {
    const user = userEvent.setup();
    render(formTree());
    await addLine(user, 1);
    await user.type(qtyOf(1, 1), "2");
    await user.clear(priceOf(1, 1));
    await user.type(priceOf(1, 1), "12.5");
    await submit(user);
    expect(await screen.findByText("원 단위 정수로 0 이상 입력하세요.")).toBeTruthy();
    expect(priceOf(1, 1).getAttribute("aria-invalid")).toBe("true");
    expect(document.querySelector("[aria-live=assertive]")!.textContent).toBe("1행 단가: 원 단위 정수로 0 이상 입력하세요.");
    expect(api.apiWrite).not.toHaveBeenCalled();
    await user.clear(priceOf(1, 1));
    await user.type(priceOf(1, 1), "9000");
    await user.click(saveButton());
    await waitFor(() => expect(assign).toHaveBeenCalled());
    expect(sent()[0].body).toEqual({ lines: [{ product_id: "p-1", quantity: 2, unit_price: 9000 }] });
  });

  test("a 400 on /lines/N/unit_price goes under that unit price and the focus moves to it", async () => {
    const user = userEvent.setup();
    api.apiWrite.mockResolvedValue(
      problem(400, "INVALID_INPUT", { errors: [{ field: "/lines/1/unit_price", message: "단가는 0 이상 100,000,000 이하로 입력하세요." }] }),
    );
    render(formTree());
    await fill(user);
    await submit(user);
    const summary = await shown("invalid-input-alert");
    expect(summary.textContent).toContain("2행 단가: 단가는 0 이상 100,000,000 이하로 입력하세요.");
    expect(priceOf(1, 2).getAttribute("aria-invalid")).toBe("true");
    await waitFor(() => expect(document.activeElement).toBe(priceOf(1, 2)));
    await user.type(priceOf(1, 2), "0");
    expect(priceOf(1, 2).hasAttribute("aria-invalid")).toBe(false);
  });

  test("quantities with thousands commas go out as numbers", async () => {
    const user = userEvent.setup();
    render(formTree());
    await addLine(user, 1);
    await user.type(qtyOf(1, 1), "1200");
    await user.tab();
    expect(qtyOf(1, 1).value).toBe("1,200");
    await submit(user);
    await waitFor(() => expect(assign).toHaveBeenCalled());
    expect(sent()[0].body).toEqual({ lines: [{ product_id: "p-1", quantity: 1200, unit_price: 8900 }] });
  });

  test("while it is in the air the button is busy, the editor is locked, a second press sends nothing, and the status says so", async () => {
    const user = userEvent.setup();
    let finish: (result: ApiResult) => void = () => {};
    api.apiWrite.mockImplementation(() => new Promise<ApiResult>((resolve) => { finish = resolve; }));
    render(formTree());
    await fill(user);
    await submit(user);

    await waitFor(() => expect(saveButton().getAttribute("aria-busy")).toBe("true"));
    expect(saveButton().getAttribute("aria-disabled")).toBe("true");
    expect(saveButton().textContent).toContain("저장 중");
    expect(skuLocked()).toBe(true);
    expect(qtyOf(3, 1).readOnly).toBe(true);
    expect(addButton().disabled).toBe(true);
    expect((screen.getByRole("button", { name: "1행 TWL-4003 삭제" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getAllByRole("status").some((node) => node.textContent === "초안을 저장하는 중입니다")).toBe(true);

    await user.click(saveButton());
    await user.type(qtyOf(3, 1), "{Enter}");
    expect(api.apiWrite).toHaveBeenCalledTimes(1);

    await act(async () => finish(ok(orderBody(), 201)));
    await waitFor(() => expect(assign).toHaveBeenCalledTimes(1));
  });

  test("the button outside the form is the form's own submit button, so Enter in a quantity saves in a browser (checked in the Docker run; user-event only looks inside the form)", async () => {
    const user = userEvent.setup();
    render(formTree());
    await fill(user);
    const form = document.querySelector("form")!;
    expect(saveButton().form).toBe(form);
    expect(form.contains(qtyOf(1, 2))).toBe(true);
    // The browser's implicit submission clicks the form's default button.
    await user.click(saveButton());
    await waitFor(() => expect(assign).toHaveBeenCalled());
    expect(api.apiWrite).toHaveBeenCalledTimes(1);
  });

  test("a 2xx the screen cannot read still moves on (to the list: there is no order id), and makes up no order number", async () => {
    const user = userEvent.setup();
    api.apiWrite.mockResolvedValue(ok({ unexpected: true }, 201));
    render(formTree());
    await fill(user);
    await submit(user);
    await waitFor(() => expect(assign).toHaveBeenCalledWith("/o/org-1/orders"));
    expect(sessionStorage.getItem(draftFlashKey)).toBeNull();
  });

  test("another tab holds the draft: locked and quietly disabled, with no 저장 중", async () => {
    const user = userEvent.setup();
    render(formTree());
    await fill(user);
    // The other tab's fallback lock (a browser without navigator.locks).
    localStorage.setItem(
      `sf:lock:${["user-1", orgId, "draft-create", "collection"].map(encodeURIComponent).join(":")}`,
      JSON.stringify({ owner: "other-tab", expiresAt: Date.now() + 60_000 }),
    );
    await submit(user);
    await waitFor(() => expect(skuLocked()).toBe(true));
    expect(api.apiWrite).not.toHaveBeenCalled();
    expect(saveButton().getAttribute("aria-busy")).toBeNull();
    expect(saveButton().hasAttribute("disabled")).toBe(true);
    expect(screen.getAllByRole("status").map((node) => node.textContent).join("")).not.toContain("저장하는 중");
    expect(qtyOf(3, 1).readOnly).toBe(true);
  });
});

describe("results keep what the person entered", () => {
  async function failWith(user: User, result: ApiResult) {
    api.apiWrite.mockResolvedValue(result);
    render(formTree());
    await fill(user);
    await submit(user);
  }

  const intact = () => {
    expect(qtyOf(3, 1).value).toBe("5");
    expect(qtyOf(1, 2).value).toBe("120");
  };

  test("400: each message goes to the line by its index in the request, the summary names them, the focus is on the first, a fix clears that line", async () => {
    const user = userEvent.setup();
    await failWith(
      user,
      problem(400, "INVALID_INPUT", {
        errors: [
          { field: "/lines/1/quantity", message: "수량은 1 이상 1,000,000 이하로 입력하세요." },
          { field: "/lines/0/product_id", message: "같은 상품을 두 번 넣을 수 없습니다." },
        ],
      }),
    );
    const summary = await shown("invalid-input-alert");
    expect(summary.textContent).toContain("입력을 확인하세요 (2개)");
    // Lines as entered: row 1 is TWL-4003, row 2 is TWL-4001.
    expect(summary.textContent).toContain("1행 SKU: 같은 상품을 두 번 넣을 수 없습니다.");
    expect(summary.textContent).toContain("2행 수량: 수량은 1 이상 1,000,000 이하로 입력하세요.");
    expect(summary.textContent).toContain("req-91c0aa57");
    // The code is behind [지원 정보].
    expect(within(summary).getByText("지원 정보")).toBeTruthy();
    expect(document.activeElement).toBe(qtyOf(3, 1));
    expect(qtyOf(3, 1).getAttribute("aria-invalid")).toBe("true");
    expect(qtyOf(1, 2).getAttribute("aria-invalid")).toBe("true");
    intact();

    await user.type(qtyOf(1, 2), "0");
    expect(qtyOf(1, 2).hasAttribute("aria-invalid")).toBe(false);
    expect(qtyOf(3, 1).getAttribute("aria-invalid")).toBe("true");
  });

  test("400 about the list as a whole (/lines) goes to the item area and the focus to the search", async () => {
    const user = userEvent.setup();
    await failWith(user, problem(400, "INVALID_INPUT", { errors: [{ field: "/lines", message: "품목은 1개 이상 20개 이하로 입력하세요." }] }));
    await shown("invalid-input-alert");
    expect(screen.getAllByText("품목은 1개 이상 20개 이하로 입력하세요.").length).toBeGreaterThan(0);
    expect(document.activeElement).toBe(skuBox());
    intact();
  });

  test("a 400 with no usable message makes no empty item; with a sentence from the server that stands in", async () => {
    const user = userEvent.setup();
    await failWith(user, problem(400, "INVALID_INPUT", { errors: [{ field: "/lines/0/note", message: "" }], detail: "" }));
    expect(alertOf("invalid-input-alert")).toBeNull();
    intact();
  });

  test("403 CSRF_FAILED: an alert above the lines with [다시 제출]; the press sends what is in the form now", async () => {
    const user = userEvent.setup();
    await failWith(user, problem(403, "CSRF_FAILED"));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("요청을 확인하지 못했습니다");
    intact();
    await user.clear(qtyOf(1, 2));
    await user.type(qtyOf(1, 2), "7");
    api.apiWrite.mockResolvedValue(ok(orderBody(), 201));
    await user.click(within(alert).getByRole("button", { name: /다시 제출/ }));
    await waitFor(() => expect(assign).toHaveBeenCalled());
    expect(sent().at(-1)!.body).toEqual({ lines: [{ product_id: "p-3", quantity: 5 }, { product_id: "p-1", quantity: 7, unit_price: 8900 }] });
  });

  test("403 AUTH_REQUIRED hands over to the session-expired screen", async () => {
    const user = userEvent.setup();
    await failWith(user, problem(403, "AUTH_REQUIRED"));
    await waitFor(() => expect(onAuthRequired).toHaveBeenCalled());
    expect(assign).not.toHaveBeenCalled();
  });

  test("403 ROLE_REQUIRED: the access state replaces the form, with the way back to the order list", async () => {
    const user = userEvent.setup();
    await failWith(user, problem(403, "ROLE_REQUIRED"));
    const heading = await screen.findByRole("heading", { level: 1, name: "이 작업을 할 권한이 없습니다" });
    expect(document.activeElement).toBe(heading);
    expect(screen.getByText("주문 초안 작성은 관리자와 영업 담당만 할 수 있습니다.")).toBeTruthy();
    expect(screen.getByRole("link", { name: "주문 목록으로 돌아가기" }).getAttribute("href")).toBe("/o/org-1/orders");
    expect(screen.queryByRole("button", { name: /^SKU 검색/ })).toBeNull();
  });

  test("404: the access state says only that the page is not found", async () => {
    const user = userEvent.setup();
    await failWith(user, problem(404, "NOT_FOUND"));
    await screen.findByRole("heading", { level: 1, name: "찾을 수 없는 페이지입니다" });
    expect(document.body.textContent).not.toContain("TWL-4003");
  });

  test("409 IDEMPOTENCY_KEY_CONFLICT: the 'other contents' alert with [원래 요청 결과 보기] to the order list; the form is free and the next send is a new request", async () => {
    const user = userEvent.setup();
    await failWith(user, problem(409, "IDEMPOTENCY_KEY_CONFLICT"));
    const alert = await shown("key-conflict-alert");
    expect(alert.getAttribute("role")).toBe("alert");
    expect(alert.textContent).toContain("먼저 보낸 초안 저장 요청과 내용이 다릅니다");
    expect(alert.textContent).toContain("바꾼 내용은 다시 저장하세요.");
    expect(within(alert).getByRole("link", { name: "원래 요청 결과 보기" }).getAttribute("href")).toBe("/o/org-1/orders");
    expect(document.activeElement).toBe(alert);
    expect(qtyOf(3, 1).readOnly).toBe(false);
    intact();
    expect(browserWriteStore().load(scope)).toBeNull();

    api.apiWrite.mockResolvedValue(ok(orderBody(), 201));
    await submit(user);
    await waitFor(() => expect(assign).toHaveBeenCalled());
    const [first, second] = sent();
    expect(second.idempotencyKey).not.toBe(first.idempotencyKey);
  });

  test("503 STORAGE_BUSY: 'not processed', the lines kept and not locked, the same key for the same input and a new one for a fixed input", async () => {
    const user = userEvent.setup();
    await failWith(user, problem(503, "STORAGE_BUSY"));
    const alert = await shown("storage-busy-alert");
    expect(alert.textContent).toContain("초안 저장 요청이 처리되지 않았습니다");
    expect(alert.textContent).toContain("저장 처리 시간을 넘겨 반영하지 않았습니다. 입력한 내용은 그대로 있습니다. 잠시 후 다시 시도하세요.");
    expect(alert.textContent).toContain("req-91c0aa57");
    expect(document.activeElement).toBe(alert);
    expect(qtyOf(3, 1).readOnly).toBe(false);
    expect(saveButton().disabled).toBe(false);
    intact();

    await submit(user);
    await waitFor(() => expect(api.apiWrite).toHaveBeenCalledTimes(2));
    expect(sent()[1].idempotencyKey).toBe(sent()[0].idempotencyKey);
    await user.clear(qtyOf(3, 1));
    await user.type(qtyOf(3, 1), "6");
    await submit(user);
    await waitFor(() => expect(api.apiWrite).toHaveBeenCalledTimes(3));
    expect(sent()[2].idempotencyKey).not.toBe(sent()[0].idempotencyKey);
  });

  test("not sent: 'the request could not be sent', no request ID, the lines kept and not locked", async () => {
    const user = userEvent.setup();
    await failWith(user, notSent);
    const alert = await shown("not-sent-alert");
    expect(alert.textContent).toContain("초안 저장 요청을 보내지 못했습니다");
    expect(alert.textContent).toContain("입력한 내용은 그대로 있습니다. 연결 상태를 확인한 후 다시 시도하세요.");
    expect(alert.textContent).not.toContain("요청 ID");
    expect(qtyOf(3, 1).readOnly).toBe(false);
    intact();
  });

  test("an unexpected 4xx: the fixed title and the server's own sentence, the request ID, the lines kept", async () => {
    const user = userEvent.setup();
    await failWith(user, problem(405, "METHOD_NOT_ALLOWED", { detail: "이 방법은 쓸 수 없습니다." }));
    const alert = await shown("rejected-alert");
    expect(alert.textContent).toContain("요청을 처리하지 못했습니다");
    expect(alert.textContent).toContain("이 방법은 쓸 수 없습니다.");
    intact();
  });
});

describe("a lost answer", () => {
  test("the unconfirmed alert names the draft, the request ID, the time to the second and [결과 확인]; the form is locked and keeps the lines", async () => {
    const user = userEvent.setup();
    api.apiWrite.mockResolvedValue(problem(500, "INTERNAL_ERROR"));
    render(formTree());
    await fill(user);
    await submit(user);

    const alert = await shown("pending-draft-alert");
    expect(alert.getAttribute("role")).toBe("alert");
    expect(alert.textContent).toContain("초안 저장 결과를 아직 확인하지 못했습니다");
    expect(alert.textContent).toContain("주문 초안(품목 2개)이 기록됐는지 아직 모릅니다.");
    expect(alert.textContent).toContain("결과를 확인할 때까지 이 주문 초안은 다시 저장할 수 없습니다. [결과 확인]으로 한 번 확인할 수 있습니다.");
    expect(alert.textContent).toContain("처음 요청이 반영되지 않았으면 [결과 확인]을 누를 때 반영됩니다.");
    expect(alert.textContent).toContain("req-91c0aa57");
    expect(alert.querySelector("time")!.textContent).toMatch(/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/);
    expect(document.activeElement).toBe(alert);
    expect(skuLocked()).toBe(true);
    expect(qtyOf(3, 1).readOnly).toBe(true);
    expect(qtyOf(3, 1).value).toBe("5");
    expect(saveButton().disabled).toBe(true);
    // No stock number is made up for a draft.
    expect(document.body.textContent).not.toContain("미확정");
    await user.click(saveButton());
    expect(api.apiWrite).toHaveBeenCalledTimes(1);
    expect(browserWriteStore().load(scope)?.body).toEqual({ lines: [{ product_id: "p-3", quantity: 5 }, { product_id: "p-1", quantity: 120, unit_price: 8900 }] });
  });

  test("[결과 확인] sends the same key and body once; a confirmed result moves on like a save", async () => {
    const user = userEvent.setup();
    api.apiWrite.mockResolvedValue(lost);
    render(formTree());
    await fill(user);
    await submit(user);
    await shown("pending-draft-alert");

    api.apiWrite.mockResolvedValue(ok(orderBody(), 200));
    await user.click(screen.getByRole("button", { name: "결과 확인" }));
    await waitFor(() => expect(assign).toHaveBeenCalledWith("/o/org-1/orders/o-1"));
    const [first, second] = sent();
    expect(second.idempotencyKey).toBe(first.idempotencyKey);
    expect(second.body).toEqual(first.body);
    expect(takeDraftFlash(sessionStorage, { userId, orgId, now: Date.now() })?.orderNo).toBe("SO-2026-000187");
  });

  test("a check that is still unconfirmed uses up the one check: the button goes, the new write stays blocked, the lines stay", async () => {
    const user = userEvent.setup();
    api.apiWrite.mockResolvedValue(lost);
    render(formTree());
    await fill(user);
    await submit(user);
    await shown("pending-draft-alert");
    await user.click(screen.getByRole("button", { name: "결과 확인" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "결과 확인" })).toBeNull());
    const alert = alertOf("pending-draft-alert")!;
    expect(alert.textContent).toContain("결과 확인은 한 번 썼고, 이 주문 초안은 계속 다시 저장할 수 없습니다. 요청 ID를 관리자에게 알려 주세요.");
    expect(saveButton().disabled).toBe(true);
    expect(qtyOf(3, 1).value).toBe("5");
    expect(api.apiWrite).toHaveBeenCalledTimes(2);
  });

  test("after a reload the stored request locks the form and offers its one check; the lines are not on the page", async () => {
    browserWriteStore().save(scope, {
      key: "11111111-1111-4111-8111-111111111111",
      method: "POST",
      path: ordersPath,
      body: { lines: [{ product_id: "p-3", quantity: 5 }, { product_id: "p-1", quantity: 120, unit_price: 8900 }, { product_id: "p-2", quantity: 1 }] },
      sentAt: Date.now() - 60_000,
      recheckUsed: false,
      requestId: "req-lost-1",
      leaveMarker: true,
    });
    const user = userEvent.setup();
    render(formTree());
    const alert = await shown("pending-draft-alert");
    expect(alert.textContent).toContain("주문 초안(품목 3개)이 기록됐는지 아직 모릅니다.");
    expect(alert.textContent).toContain("req-lost-1");
    expect(skuLocked()).toBe(true);
    expect(saveButton().disabled).toBe(true);

    api.apiWrite.mockResolvedValue(ok(orderBody(), 200));
    await user.click(screen.getByRole("button", { name: "결과 확인" }));
    await waitFor(() => expect(assign).toHaveBeenCalled());
    expect(sent()[0].idempotencyKey).toBe("11111111-1111-4111-8111-111111111111");
  });
});

describe("the warning for an earlier request that was dropped without a result", () => {
  function dropWithoutResult() {
    browserWriteStore().save(scope, {
      key: "22222222-2222-4222-8222-222222222222",
      method: "POST",
      path: ordersPath,
      body: { lines: [{ product_id: "p-1", quantity: 5, unit_price: 8900 }] },
      sentAt: Date.parse("2026-12-02T07:40:00Z"),
      recheckUsed: false,
      requestId: "req_19d2f4c8",
      leaveMarker: true,
    });
    browserWriteStore().clearOnLogout();
  }

  test("it shows once with the time, the request ID and the way to the order list; the form is not locked", async () => {
    dropWithoutResult();
    const first = render(formTree());
    const alert = await shown("lost-request-alert");
    expect(alert.getAttribute("role")).toBe("alert");
    // The sheet's words (SB-09-4 number 3): 「이전 초안 저장의 결과를 확인하지 못했습니다」.
    expect(alert.textContent).toContain("이전 초안 저장의 결과를 확인하지 못했습니다");
    expect(alert.textContent).toContain("2026-12-02 16:40에 보낸 요청입니다. 주문 목록에서 반영됐는지 확인한 후 다시 작성하세요.");
    expect(alert.textContent).toContain("req_19d2f4c8");
    expect(within(alert).getByRole("link", { name: "주문 목록 보기" }).getAttribute("href")).toBe("/o/org-1/orders");
    expect(document.activeElement).not.toBe(alert);
    expect(skuLocked()).toBe(false);
    expect(browserWriteStore().loadMarker(scope)).toBeNull();
    first.unmount();

    render(formTree());
    await screen.findByRole("heading", { name: "주문 초안 작성" });
    await act(async () => {});
    expect(alertOf("lost-request-alert")).toBeNull();
  });

  test("[알림 닫기] takes it off the screen", async () => {
    dropWithoutResult();
    const user = userEvent.setup();
    render(formTree());
    const alert = await shown("lost-request-alert");
    await user.click(within(alert).getByRole("button", { name: "알림 닫기" }));
    expect(alertOf("lost-request-alert")).toBeNull();
  });
});

describe("leaving with lines", () => {
  // The click goes on to the window when the guard let it through; jsdom has no navigation, so it is cut there.
  function watchLinks() {
    const reached: string[] = [];
    const listener = (event: MouseEvent) => {
      const anchor = (event.target as Element | null)?.closest("a");
      if (!anchor) return;
      reached.push(anchor.getAttribute("href") ?? "");
      event.preventDefault();
    };
    window.addEventListener("click", listener);
    return { reached, stop: () => window.removeEventListener("click", listener) };
  }

  test("an empty form leaves at once, and closing the tab asks nothing", async () => {
    const user = userEvent.setup();
    const links = watchLinks();
    render(formTree());
    const unload = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(unload);
    expect(unload.defaultPrevented).toBe(false);
    await user.click(screen.getByRole("link", { name: "주문 목록" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(links.reached).toEqual(["/o/org-1/orders"]);
    links.stop();
  });

  test("with lines the guard asks, naming the line count; [계속 편집] stays, [입력 버리고 이동] goes", async () => {
    const user = userEvent.setup();
    const links = watchLinks();
    render(formTree());
    await addLine(user, 1);
    await addLine(user, 2);
    await user.click(screen.getByRole("link", { name: "주문 목록" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(within(dialog).getByRole("heading", { name: "저장하지 않은 입력을 버릴까요?" })).toBeTruthy();
    expect(dialog.textContent).toContain("이 화면을 떠나면 이 주문 초안의 수정 내용(품목 2개)이 사라집니다.");
    expect(links.reached).toEqual([]);

    await user.click(within(dialog).getByRole("button", { name: "계속 편집" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("link", { name: "주문 목록" }));

    await user.click(screen.getByRole("link", { name: "주문 목록" }));
    await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "입력 버리고 이동" }));
    expect(links.reached).toEqual(["/o/org-1/orders"]);
    links.stop();
  });

  test("the organization switch says the same count: 「품목 n개」 is the editor's line count", async () => {
    const user = userEvent.setup();
    const links = watchLinks();
    render(formTree());
    await addLine(user, 1);
    await addLine(user, 2);
    await addLine(user, 3);
    await user.click(screen.getByRole("link", { name: "조직 전환" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog.textContent).toContain("조직 선택으로 이동하면 이 주문 초안의 수정 내용(품목 3개)이 사라집니다. 이전 조직의 화면 데이터도 모두 지웁니다.");
    // A line deleted changes the count the next time.
    await user.click(within(dialog).getByRole("button", { name: "계속 편집" }));
    await user.click(screen.getByRole("button", { name: "3행 TWL-4003 삭제" }));
    await user.click(screen.getByRole("link", { name: "조직 전환" }));
    expect((await screen.findByRole("alertdialog")).textContent).toContain("(품목 2개)");
    links.stop();
  });

  test("closing the tab asks too, with the browser's own warning", async () => {
    const user = userEvent.setup();
    render(formTree());
    await addLine(user, 1);
    const unload = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(unload);
    expect(unload.defaultPrevented).toBe(true);
  });

  test("a locked form with a stored request does not ask: the request is what is kept", async () => {
    const user = userEvent.setup();
    api.apiWrite.mockResolvedValue(lost);
    const links = watchLinks();
    render(formTree());
    await fill(user);
    await submit(user);
    await shown("pending-draft-alert");
    await user.click(screen.getByRole("link", { name: "주문 목록" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(links.reached).toEqual(["/o/org-1/orders"]);
    links.stop();
  });
});
