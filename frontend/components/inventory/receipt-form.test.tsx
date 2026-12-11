import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

const api = vi.hoisted(() => ({ apiFetch: vi.fn(), apiWrite: vi.fn() }));
vi.mock("@/lib/api", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/api")>()), ...api }));

import { ShellContext } from "@/components/app-shell/shell-context";
import type { ApiResult } from "@/lib/api";
import { receiptFlashKey, takeReceiptFlash } from "@/lib/inventory";
import { watchShake } from "../../tests/shake-watch";
import { AuthRequiredContext, QueryProvider } from "@/lib/query";
import { browserWriteStore } from "@/lib/write-store";
import { ReceiptForm } from "./receipt-form";

const orgId = "org-1";
const userId = "user-1";
const scope = { userId, orgId, action: "receipt", target: "collection" } as const;
const receiptPath = `/api/v1/organizations/${orgId}/receipts/`;

// ---- fixtures ---------------------------------------------------------------------------------------------------
function balance(n: number, onHand: number, reserved: number) {
  return {
    product: { id: `p-${n}`, sku: `TWL-${4000 + n}`, name: `수건 ${n}호` },
    on_hand: onHand,
    reserved,
    available: onHand - reserved,
    updated_at: "2026-12-08T05:00:00Z",
  };
}
const all = [balance(1, 1600, 360), balance(2, 300, 300), balance(3, 80, 10)];
const asOf = "2026-12-08T05:10:00Z";
const stockPage = (results: unknown[]) => ({ count: results.length, next_cursor: null, previous_cursor: null, as_of: asOf, results });

const ok = (data: unknown, status = 200): ApiResult => ({ kind: "success", status, data }) as ApiResult;
function problem(status: number, code: string, extra: Record<string, unknown> = {}): ApiResult {
  return { kind: "problem", problem: { status, code, requestId: "req-91c0aa57", ...extra } } as ApiResult;
}
const lost: ApiResult = { kind: "unavailable" };
const notSent: ApiResult = { kind: "not-sent" };

// The server's answer to a receipt of 120 for the first product. The balance is what the server computed after it.
const receiptBody = (over: Record<string, unknown> = {}) => ({
  id: "r-1",
  receipt_no: "RC-2026-000012",
  product: { id: "p-1", sku: "TWL-4001", name: "수건 1호" },
  quantity: 120,
  unit_cost: 1500,
  amount: 180000,
  balance: { on_hand: 1720, reserved: 360, available: 1360 },
  movement_id: "m-1",
  created_at: "2026-12-08T05:30:00Z",
  ...over,
});

// ---- harness ----------------------------------------------------------------------------------------------------
const assign = vi.fn();
const onAuthRequired = vi.fn();

function formTree(): ReactNode {
  const shell = { organization: { id: orgId, name: "한빛리빙(가상)", role: "WAREHOUSE" as const }, canSwitch: false, userId, displayName: "박도윤" };
  return (
    <AuthRequiredContext.Provider value={onAuthRequired}>
      <ShellContext.Provider value={shell}>
        <QueryProvider userId={userId} orgId={orgId}>
          <ReceiptForm />
        </QueryProvider>
      </ShellContext.Provider>
    </AuthRequiredContext.Provider>
  );
}

function skuPaths() {
  return api.apiFetch.mock.calls.map(([path]) => String(path)).filter((path) => path.includes("stock-balances/"));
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
    href: `http://localhost/o/${orgId}/receipts/new`,
    origin: "http://localhost",
    pathname: `/o/${orgId}/receipts/new`,
    search: "",
    hash: "",
  });
  api.apiFetch.mockReset();
  api.apiWrite.mockReset();
  // The stock balances as the server answers them: `sku` is a SKU prefix, `q` a SKU prefix or part of a name (at most page_size rows).
  api.apiFetch.mockImplementation(async (path: string) => {
    const query = new URL(path, "http://localhost").searchParams;
    const prefix = (query.get("sku") ?? query.get("q") ?? "").toLowerCase();
    const size = Number(query.get("page_size") ?? 50);
    const found = all.filter((row) => row.product.sku.toLowerCase().startsWith(prefix) || (query.has("q") && row.product.name.includes(prefix)));
    return ok(stockPage(found.slice(0, size)));
  });
  api.apiWrite.mockResolvedValue(ok(receiptBody(), 201));
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

// The SKU field is a button that opens the picker modal; it is named by the label and the value it shows.
const skuBox = () => screen.getByRole("button", { name: /^SKU/ }) as HTMLButtonElement;
const skuLocked = () => skuBox().getAttribute("aria-disabled") === "true";
const picker = () => screen.getByRole("dialog");
const qtyBox = () => screen.getByRole("textbox", { name: /수량/ }) as HTMLInputElement;
const costBox = () => screen.getByRole("textbox", { name: /매입 단가/ }) as HTMLInputElement;
const saveButton = () => screen.getByRole("button", { name: /입고 저장|저장 중/ });
const alertOf = (slot: string) => document.querySelector<HTMLElement>(`[data-slot=${slot}]`);

// The alert of that slot, once it is on the page (a waitFor that returns null would pass at once, so this asserts).
async function shown(slot: string) {
  return waitFor(() => {
    const node = alertOf(slot);
    expect(node).not.toBeNull();
    return node!;
  });
}

// Opens the modal, picks the first product (TWL-4001) with the keyboard and waits for the modal to leave.
async function pickProduct(user: ReturnType<typeof userEvent.setup>) {
  await user.click(skuBox());
  await screen.findByRole("option", { name: /TWL-4001/ });
  await user.keyboard("{Enter}");
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
}

// 1.0 기능 7: a new receipt carries its purchase price per unit (필수, whole won), 1,500 here.
async function fill(user: ReturnType<typeof userEvent.setup>, quantity = "120", cost = "1500") {
  await pickProduct(user);
  await user.type(qtyBox(), quantity);
  if (cost) await user.type(costBox(), cost);
}

async function submit(user: ReturnType<typeof userEvent.setup>) {
  await user.click(saveButton());
}

// ---- the page ---------------------------------------------------------------------------------------------------
describe("the empty form", () => {
  test("title, the two fields, the buttons, and no error on a form nobody has touched", () => {
    render(formTree());
    expect(screen.getByRole("heading", { level: 1, name: "입고 등록" })).toBeTruthy();
    expect(screen.getByText("한빛리빙(가상)")).toBeTruthy();
    expect(skuBox()).toBeTruthy();
    expect(screen.getByText("모달에서 SKU나 상품명으로 찾습니다.")).toBeTruthy();
    expect(screen.getByText("필수 · 개")).toBeTruthy();
    expect(qtyBox().getAttribute("inputmode")).toBe("numeric");
    expect(saveButton().textContent).toContain("입고 저장");
    expect(saveButton().className).toContain("bg-accent");
    const back = screen.getByRole("link", { name: "재고로 돌아가기" });
    expect(back.getAttribute("href")).toBe("/o/org-1/inventory");
    expect(back.className).not.toContain("bg-accent");
    expect(document.querySelectorAll("[aria-invalid=true]")).toHaveLength(0);
    expect(screen.queryByRole("alert")).toBeNull();
    // Nothing is read until the modal is opened.
    expect(skuPaths()).toEqual([]);
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("the SKU picker in the form", () => {
  test("the SKU field is a button: it names the field, opens the picker modal, and reads the first 8 products only then", async () => {
    const user = userEvent.setup();
    render(formTree());
    expect(skuBox().getAttribute("aria-haspopup")).toBe("dialog");
    expect(screen.queryByRole("combobox")).toBeNull();
    await user.click(skuBox());
    await screen.findByRole("option", { name: /TWL-4001/ });
    expect(picker().textContent).toContain("입고할 상품을 고르세요.");
    expect(skuPaths()).toEqual([`/api/v1/organizations/${orgId}/stock-balances/?page_size=8`]);
    // The receipt modal says 판매 상태 with badges and shows no number of stock.
    expect(within(picker()).getByText("판매 상태", { selector: "span" })).toBeTruthy();
    expect(within(picker()).getAllByRole("option")[0].querySelector("[data-slot=status-badge]")).toBeTruthy();
    expect(within(picker()).queryByText("판매 가능 (참고)")).toBeNull();
    expect(within(picker()).queryByText(/1,600/)).toBeNull();
  });

  test("a pick shows the SKU and the name on the trigger; the helper says the name and 확인 중 while the server is asked, then the real stock with its time", async () => {
    const user = userEvent.setup();
    let release: () => void = () => {};
    render(formTree());
    await user.click(skuBox());
    await screen.findByRole("option", { name: /TWL-4001/ });
    // The read of the product that follows the pick waits here; the modal's own read already answered.
    api.apiFetch.mockImplementation(
      (path: string) =>
        new Promise<ApiResult>((resolve) => {
          release = () => resolve(ok(stockPage(all.filter((row) => row.product.sku.startsWith(new URL(path, "http://localhost").searchParams.get("sku") ?? "")))));
        }),
    );
    await user.keyboard("{Enter}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(skuBox().textContent).toContain("TWL-4001");
    expect(skuBox().textContent).toContain("수건 1호");
    expect(document.activeElement).toBe(skuBox());
    const help = document.getElementById(skuBox().getAttribute("aria-describedby")!.split(" ")[0])!;
    expect(help.getAttribute("role")).toBe("status");
    await waitFor(() => expect(help.textContent).toMatch(/^수건 1호 · 현재 실재고 확인 중$/));
    expect(help.querySelector("[data-slot=spinner]")).toBeTruthy();
    expect(help.textContent).not.toMatch(/\d,?\d{3}/);
    await waitFor(() => expect(release).not.toBe(undefined));
    release();
    await waitFor(() => expect(help.textContent).toMatch(/^수건 1호 · 현재 실재고 1,600개 · \d\d-\d\d \d\d:\d\d 기준$/));
    expect(help.querySelector("time")).toBeTruthy();
    expect(help.querySelector("time")!.textContent).toBe("12-08 14:10");
    // The read of the product is by its SKU, one product.
    expect(skuPaths().at(-1)).toBe(`/api/v1/organizations/${orgId}/stock-balances/?page_size=20&sku=TWL-4001`);
  });

  test("when the read of the product fails the helper keeps the numbers and the time of the modal's page", async () => {
    const user = userEvent.setup();
    render(formTree());
    await user.click(skuBox());
    await screen.findByRole("option", { name: /TWL-4001/ });
    api.apiFetch.mockImplementation(async () => lost);
    await user.keyboard("{Enter}");
    const help = () => document.getElementById(skuBox().getAttribute("aria-describedby")!.split(" ")[0])!;
    await waitFor(() => expect(help().textContent).toMatch(/^수건 1호 · 현재 실재고 1,600개 · 12-08 14:10 기준$/), { timeout: 4000 });
  }, 10_000);

  test("picking another product replaces the first, and a failed check afterwards no longer names the SKU", async () => {
    const user = userEvent.setup();
    render(formTree());
    await pickProduct(user);
    await user.click(skuBox());
    await screen.findByRole("option", { name: /TWL-4002/ });
    await user.keyboard("{ArrowDown}{Enter}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(skuBox().textContent).toContain("TWL-4002");
    expect(skuBox().textContent).not.toContain("TWL-4001");
    await waitFor(() => expect(document.body.textContent).toContain("수건 2호 · 현재 실재고 300개"));
  });

  test("Esc closes the modal without a pick and returns the focus to the trigger", async () => {
    const user = userEvent.setup();
    render(formTree());
    await user.click(skuBox());
    await screen.findByRole("option", { name: /TWL-4001/ });
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(document.activeElement).toBe(skuBox());
    expect(skuBox().textContent).toContain("SKU를 검색해 선택하세요");
    await submit(user);
    expect(screen.getByText("SKU를 선택하세요.")).toBeTruthy();
  });

  test("a failed read in the modal leaves the quantity and a valid pick as they are, and its retry brings the rows back", async () => {
    const user = userEvent.setup();
    render(formTree());
    await fill(user, "240");
    api.apiFetch.mockImplementation(async () => lost);
    await user.click(skuBox());
    const alert = await within(await screen.findByRole("dialog")).findByRole("alert", {}, { timeout: 3000 });
    expect(alert.textContent).toContain("상품 목록을 불러오지 못했습니다");
    api.apiFetch.mockImplementation(async () => ok(stockPage(all)));
    await user.click(within(alert).getByRole("button", { name: "다시 불러오기" }));
    await screen.findByRole("option", { name: /TWL-4001/ });
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(skuBox().textContent).toContain("TWL-4001");
    expect(qtyBox().value).toBe("240");
  }, 10_000);
});

describe("the quantity", () => {
  test("empty, zero, a decimal and too many each get DESIGN's sentence on the field, linked to it; nothing is sent", async () => {
    const user = userEvent.setup();
    render(formTree());
    await pickProduct(user);
    const cases: [string, string][] = [
      ["", "수량을 입력하세요."],
      ["0", "1개 이상으로 입력하세요."],
      ["12.5", "소수는 입력할 수 없습니다. 낱개 정수로 입력하세요."],
      ["1000001", "1,000,000개 이하로 입력하세요."],
    ];
    for (const [typed, message] of cases) {
      await user.clear(qtyBox());
      if (typed) await user.type(qtyBox(), typed);
      await submit(user);
      const error = screen.getByText(message);
      expect(qtyBox().getAttribute("aria-invalid")).toBe("true");
      expect(qtyBox().getAttribute("aria-describedby")).toBe(error.id);
      expect(error.className).toContain("text-danger-text");
      // The check of the screen moves no focus: it stays on the pressed button (DESIGN Decisions 145).
      expect(document.activeElement).toBe(saveButton());
    }
    expect(api.apiWrite).not.toHaveBeenCalled();
  });

  test("a failed check moves no focus and opens no modal: the SKU keeps its message and the focus stays on [입고 저장]", async () => {
    const user = userEvent.setup();
    render(formTree());
    await submit(user);
    expect(document.activeElement).toBe(saveButton());
    const message = screen.getByText("SKU를 선택하세요.");
    // The trigger has no aria-invalid: its border, the message with its icon, and aria-describedby say it.
    expect(skuBox().hasAttribute("aria-invalid")).toBe(false);
    expect(skuBox().className).toContain("border-invalid");
    expect(skuBox().getAttribute("aria-describedby")).toContain(message.id);
    expect(message.querySelector("svg")).toBeTruthy();
    expect(skuBox().getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("dialog")).toBeNull();
    // The modal was never opened: no read of the products went out because of the check.
    expect(skuPaths()).toEqual([]);
    expect(api.apiWrite).not.toHaveBeenCalled();
  });

  test("the Enter of a field submits the same way: the focus stays in the field and no modal opens", async () => {
    const user = userEvent.setup();
    render(formTree());
    await user.click(qtyBox());
    await user.keyboard("{Enter}");
    expect(document.activeElement).toBe(qtyBox());
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(skuBox().className).toContain("border-invalid");
  });

  test("the messages are read once by an assertive region, which is not a status; each failed press is read again", async () => {
    const user = userEvent.setup();
    render(formTree());
    const region = () => document.querySelector<HTMLElement>("[aria-live=assertive]")!;
    expect(region().textContent).toBe("");
    expect(region().getAttribute("role")).toBeNull();
    await submit(user);
    expect(region().textContent).toBe("SKU: SKU를 선택하세요. 수량: 수량을 입력하세요. 매입 단가: 매입 단가를 입력하세요.");
    expect(document.querySelectorAll("[aria-live=assertive]")).toHaveLength(1);
    // The same words again are a new node, so a screen reader reads them again.
    const first = region().firstElementChild;
    await submit(user);
    expect(region().firstElementChild).not.toBe(first);
    expect(region().textContent).toBe("SKU: SKU를 선택하세요. 수량: 수량을 입력하세요. 매입 단가: 매입 단가를 입력하세요.");
    // Only the blocked field is named; a valid input clears the line.
    await pickProduct(user);
    await submit(user);
    expect(region().textContent).toBe("수량: 수량을 입력하세요. 매입 단가: 매입 단가를 입력하세요.");
    await user.type(qtyBox(), "5");
    await submit(user);
    expect(region().textContent).toBe("매입 단가: 매입 단가를 입력하세요.");
    await user.type(costBox(), "1500");
    await submit(user);
    expect(region().textContent).toBe("");
  });

  test("each blocked field shakes once per failed press and starts again on the next one; a valid field does not shake", async () => {
    const user = userEvent.setup();
    render(formTree());
    const skuField = skuBox().closest<HTMLElement>("[data-shake]")!;
    const qtyField = qtyBox().closest<HTMLElement>("[data-shake]")!;
    expect(skuField).not.toBe(qtyField);
    const sku = watchShake(skuField);
    const qty = watchShake(qtyField);
    expect(sku.count()).toBe(0);
    await submit(user);
    expect([sku.count(), qty.count()]).toEqual([1, 1]);
    await submit(user);
    expect([sku.count(), qty.count()]).toEqual([2, 2]);
    // With the SKU picked only the quantity blocks the send.
    await pickProduct(user);
    await submit(user);
    expect([sku.count(), qty.count()]).toEqual([2, 3]);
  });

  test("only an EMPTY field shakes: a quantity of 0 keeps border, sentence and announcement and stays still, while the empty SKU trigger shakes", async () => {
    const user = userEvent.setup();
    render(formTree());
    const skuField = skuBox().closest<HTMLElement>("[data-shake]")!;
    const qtyField = qtyBox().closest<HTMLElement>("[data-shake]")!;
    const sku = watchShake(skuField);
    const qty = watchShake(qtyField);
    await user.type(qtyBox(), "0");
    await submit(user);
    expect([sku.count(), qty.count()]).toEqual([1, 0]);
    expect(qtyBox().getAttribute("aria-invalid")).toBe("true");
    expect(document.querySelector("[aria-live=assertive]")!.textContent).toBe("SKU: SKU를 선택하세요. 수량: 1개 이상으로 입력하세요. 매입 단가: 매입 단가를 입력하세요.");
    // With the SKU picked and the quantity emptied, only the quantity shakes.
    await pickProduct(user);
    await user.clear(qtyBox());
    await submit(user);
    expect([sku.count(), qty.count()]).toEqual([1, 1]);
  });

  test("after a failed press the line follows the number of problems: a new wording of the same count is not read, a changed count is, zero clears", async () => {
    const user = userEvent.setup();
    render(formTree());
    const region = () => document.querySelector<HTMLElement>("[aria-live=assertive]")!;
    await submit(user);
    expect(region().textContent).toBe("SKU: SKU를 선택하세요. 수량: 수량을 입력하세요. 매입 단가: 매입 단가를 입력하세요.");
    const first = region().firstElementChild;
    // Empty -> "0": still three problems, so the line neither changes nor is read again.
    await user.type(qtyBox(), "0");
    expect(qtyBox().getAttribute("aria-describedby")).not.toBeNull();
    expect(region().textContent).toBe("SKU: SKU를 선택하세요. 수량: 수량을 입력하세요. 매입 단가: 매입 단가를 입력하세요.");
    expect(region().firstElementChild).toBe(first);
    await user.clear(qtyBox());
    expect(region().firstElementChild).toBe(first);
    await user.type(qtyBox(), "5");
    expect(region().textContent).toBe("SKU: SKU를 선택하세요. 매입 단가: 매입 단가를 입력하세요.");
    await pickProduct(user);
    expect(region().textContent).toBe("매입 단가: 매입 단가를 입력하세요.");
    await user.type(costBox(), "1500");
    expect(region().textContent).toBe("");
    expect(api.apiWrite).not.toHaveBeenCalled();
  });

  test("a server 400 still moves the focus to the first error field", async () => {
    const user = userEvent.setup();
    api.apiWrite.mockResolvedValue(
      problem(400, "INVALID_INPUT", { errors: [{ field: "/quantity", message: "수량이 너무 큽니다." }] }),
    );
    render(formTree());
    await fill(user, "10");
    await submit(user);
    await waitFor(() => expect(document.activeElement).toBe(qtyBox()));
  });

  test("the thousands commas are shown when the field is left and taken out before the request", async () => {
    const user = userEvent.setup();
    render(formTree());
    await pickProduct(user);
    await user.type(qtyBox(), "1200");
    await user.tab();
    expect(qtyBox().value).toBe("1,200");
    await user.type(costBox(), "1500000");
    await user.tab();
    expect(costBox().value).toBe("1,500,000");
    await submit(user);
    expect(sent()[0].body).toEqual({ product_id: "p-1", quantity: 1200, unit_cost: 1_500_000 });
  });

  test("letters are not kept, a decimal is told when the field is left, and a field nobody typed in shows nothing", async () => {
    const user = userEvent.setup();
    render(formTree());
    await user.click(qtyBox());
    await user.tab();
    expect(screen.queryByText("수량을 입력하세요.")).toBeNull();
    await user.type(qtyBox(), "1a2.5");
    expect(qtyBox().value).toBe("12.5");
    await user.tab();
    expect(screen.getByText("소수는 입력할 수 없습니다. 낱개 정수로 입력하세요.")).toBeTruthy();
  });
});

// ---- saving -----------------------------------------------------------------------------------------------------
describe("saving", () => {
  test("a confirmed save sends product_id and quantity with one UUID key, writes the note for ERP-S03 from the server's answer, and moves there", async () => {
    const user = userEvent.setup();
    render(formTree());
    await fill(user, "120");
    await submit(user);
    await waitFor(() => expect(assign).toHaveBeenCalled());

    const [request] = sent();
    expect(request.path).toBe(receiptPath);
    expect(request.body).toEqual({ product_id: "p-1", quantity: 120, unit_cost: 1500 });
    expect(request.idempotencyKey).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(assign).toHaveBeenCalledWith("/o/org-1/inventory?sku=TWL-4001&product=p-1");

    // The note holds what the server said: the quantity of the receipt and the sellable number after it (1,360 here is the
    // server's, not 1,600 - 360 + 120).
    const note = JSON.parse(sessionStorage.getItem(receiptFlashKey)!);
    expect(note).toMatchObject({ userId, orgId, productId: "p-1", sku: "TWL-4001", quantity: 120, available: 1360 });
    expect(takeReceiptFlash(sessionStorage, { userId, orgId, productId: "p-1", now: Date.now() })).not.toBeNull();
    // The stored request is gone and the leaving guard asked nothing.
    expect(browserWriteStore().load(scope)).toBeNull();
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  test("while it is in the air the button is busy, the inputs are locked, a second press sends nothing, and the status says so", async () => {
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
    expect(qtyBox().readOnly).toBe(true);
    expect(screen.getAllByRole("status").some((node) => node.textContent === "입고를 저장하는 중입니다")).toBe(true);

    await user.click(saveButton());
    await user.type(qtyBox(), "{Enter}");
    expect(api.apiWrite).toHaveBeenCalledTimes(1);

    await act(async () => finish(ok(receiptBody(), 201)));
    await waitFor(() => expect(assign).toHaveBeenCalledTimes(1));
  });

  test("another tab holds the receipt: the form is locked and the button quietly disabled, with no 저장 중 and no saving announcement", async () => {
    const user = userEvent.setup();
    render(formTree());
    await fill(user);
    // The other tab's fallback lock (a browser without navigator.locks).
    localStorage.setItem(
      `sf:lock:${["user-1", orgId, "receipt", "collection"].map(encodeURIComponent).join(":")}`,
      JSON.stringify({ owner: "other-tab", expiresAt: Date.now() + 60_000 }),
    );
    await submit(user);
    await waitFor(() => expect(skuLocked()).toBe(true));
    expect(api.apiWrite).not.toHaveBeenCalled();
    expect(saveButton().getAttribute("aria-busy")).toBeNull();
    expect(saveButton().hasAttribute("disabled")).toBe(true);
    expect(document.querySelector("form")!.getAttribute("aria-busy")).toBeNull();
    expect(screen.getAllByRole("status").map((node) => node.textContent).join("")).not.toContain("저장하는 중");
    expect(qtyBox().readOnly).toBe(true);
  });

  test("Enter in the quantity saves too", async () => {
    const user = userEvent.setup();
    render(formTree());
    await fill(user, "5{Enter}", "");
    // Enter in the quantity with the price still empty sends nothing: the price is required.
    expect(api.apiWrite).not.toHaveBeenCalled();
    await user.type(costBox(), "1500{Enter}");
    await waitFor(() => expect(api.apiWrite).toHaveBeenCalledTimes(1));
    expect(sent()[0].body).toEqual({ product_id: "p-1", quantity: 5, unit_cost: 1500 });
  });

  test("a 2xx the screen cannot read still moves on, to the product, and makes up no note", async () => {
    const user = userEvent.setup();
    api.apiWrite.mockResolvedValue(ok({ unexpected: true }, 201));
    render(formTree());
    await fill(user);
    await submit(user);
    await waitFor(() => expect(assign).toHaveBeenCalledWith("/o/org-1/inventory?sku=TWL-4001&product=p-1"));
    expect(sessionStorage.getItem(receiptFlashKey)).toBeNull();
  });

  test("a receipt replayed from before receipt numbers (no receipt_no) saves and moves on all the same", async () => {
    const user = userEvent.setup();
    const { receipt_no: _gone, ...old } = receiptBody();
    api.apiWrite.mockResolvedValue(ok(old, 201));
    render(formTree());
    await fill(user);
    await submit(user);
    await waitFor(() => expect(assign).toHaveBeenCalledWith("/o/org-1/inventory?sku=TWL-4001&product=p-1"));
    expect(JSON.parse(sessionStorage.getItem(receiptFlashKey)!).available).toBe(1360);
    expect(document.body.textContent).not.toMatch(/RC-/);
  });
});

// ---- every kind of result ---------------------------------------------------------------------------------------
describe("results keep what the person typed", () => {
  const kept = () => {
    expect(skuBox().textContent).toContain("TWL-4001");
    expect(qtyBox().value).toBe("120");
  };

  test("400 from the server: each message is on its field, a summary links to them, the focus is on the first error field, a fix clears it", async () => {
    const user = userEvent.setup();
    api.apiWrite.mockResolvedValue(
      problem(400, "INVALID_INPUT", { errors: [{ field: "/quantity", message: "입고 뒤 실재고가 허용 상한(2,147,483,647)을 넘습니다." }] }),
    );
    render(formTree());
    await fill(user);
    await submit(user);

    const summary = await shown("invalid-input-alert");
    expect(summary.getAttribute("role")).toBe("alert");
    expect(summary.textContent).toContain("입력을 확인하세요 (1개)");
    // On the field itself and in the summary link ("수량: ...").
    expect(screen.getByText("입고 뒤 실재고가 허용 상한(2,147,483,647)을 넘습니다.")).toBeTruthy();
    expect(summary.textContent).toContain("수량: 입고 뒤 실재고가 허용 상한(2,147,483,647)을 넘습니다.");
    expect(qtyBox().getAttribute("aria-invalid")).toBe("true");
    expect(document.activeElement).toBe(qtyBox());
    kept();
    // The request ID is shown, the code is behind 지원 정보.
    expect(summary.textContent).toContain("req-91c0aa57");
    expect(within(summary).getByText("지원 정보")).toBeTruthy();
    // The link goes to the field.
    await user.click(within(summary).getByRole("link", { name: /수량: / }));
    expect(document.activeElement).toBe(qtyBox());
    // Editing the field takes its message away, and the summary with it.
    await user.type(qtyBox(), "0");
    expect(alertOf("invalid-input-alert")).toBeNull();
    expect(qtyBox().getAttribute("aria-invalid")).toBeNull();
    // The form is not locked: a fixed request goes with a new key.
    api.apiWrite.mockResolvedValue(ok(receiptBody(), 201));
    await user.clear(qtyBox());
    await user.type(qtyBox(), "5");
    await submit(user);
    await waitFor(() => expect(api.apiWrite).toHaveBeenCalledTimes(2));
    expect(sent()[1].idempotencyKey).not.toBe(sent()[0].idempotencyKey);
  });

  test("400 on the product goes to the SKU field", async () => {
    const user = userEvent.setup();
    api.apiWrite.mockResolvedValue(problem(400, "INVALID_INPUT", { errors: [{ field: "/product_id", message: "UUID 형식으로 입력하세요." }] }));
    render(formTree());
    await fill(user);
    await submit(user);
    await waitFor(() => expect(screen.getByText("UUID 형식으로 입력하세요.")).toBeTruthy());
    // The focus goes to the trigger, which opens nothing; no aria-invalid on the button, the message is joined by aria-describedby.
    expect(document.activeElement).toBe(skuBox());
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(skuBox().hasAttribute("aria-invalid")).toBe(false);
    expect(skuBox().getAttribute("aria-describedby")).toContain(screen.getByText("UUID 형식으로 입력하세요.").id);
    expect(alertOf("invalid-input-alert")!.textContent).toContain("SKU: UUID 형식으로 입력하세요.");
  });

  test("403 CSRF_FAILED: an alert above the input with [다시 제출], the focus on the alert, the input kept; the press sends the same input again", async () => {
    const user = userEvent.setup();
    api.apiWrite.mockResolvedValueOnce(problem(403, "CSRF_FAILED"));
    render(formTree());
    await fill(user);
    await submit(user);

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("요청을 확인하지 못했습니다");
    expect(alert.textContent).toContain("세션 정보를 다시 준비했습니다. 입력은 그대로이니 한 번 더 제출하세요.");
    expect(document.activeElement).toBe(alert);
    // Above the input: the alert comes before the form in the page.
    expect(alert.compareDocumentPosition(skuBox()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    kept();
    expect(skuLocked()).toBe(false);

    await user.click(within(alert).getByRole("button", { name: "다시 제출" }));
    await waitFor(() => expect(assign).toHaveBeenCalled());
    expect(sent()).toHaveLength(2);
    expect(sent()[1].body).toEqual(sent()[0].body);
  });

  test("[다시 제출] after CSRF_FAILED sends what is in the form now: an edited quantity goes out, not the old one", async () => {
    const user = userEvent.setup();
    api.apiWrite.mockResolvedValueOnce(problem(403, "CSRF_FAILED"));
    render(formTree());
    await fill(user, "120");
    await submit(user);
    const alert = await screen.findByRole("alert");
    await user.clear(qtyBox());
    await user.type(qtyBox(), "77");
    await user.click(within(alert).getByRole("button", { name: "다시 제출" }));
    await waitFor(() => expect(sent()).toHaveLength(2));
    expect(sent()[1].body).toEqual({ product_id: "p-1", quantity: 77, unit_cost: 1500 });
  });

  test("[다시 제출] with an input that is no longer valid validates like the first press and sends nothing", async () => {
    const user = userEvent.setup();
    api.apiWrite.mockResolvedValueOnce(problem(403, "CSRF_FAILED"));
    render(formTree());
    await fill(user, "120");
    await submit(user);
    const alert = await screen.findByRole("alert");
    await user.clear(qtyBox());
    await user.click(within(alert).getByRole("button", { name: "다시 제출" }));
    expect(screen.getByText("수량을 입력하세요.")).toBeTruthy();
    expect(sent()).toHaveLength(1);
  });

  test("403 AUTH_REQUIRED hands over to the session-expired screen (the shell's job) and leaves nothing stored", async () => {
    const user = userEvent.setup();
    api.apiWrite.mockResolvedValue(problem(403, "AUTH_REQUIRED"));
    render(formTree());
    await fill(user);
    await submit(user);
    await waitFor(() => expect(onAuthRequired).toHaveBeenCalledTimes(1));
    expect(assign).not.toHaveBeenCalled();
    expect(browserWriteStore().load(scope)).toBeNull();
  });

  test("403 ROLE_REQUIRED: the access state replaces the form, with the way back to the stock list", async () => {
    const user = userEvent.setup();
    api.apiWrite.mockResolvedValue(problem(403, "ROLE_REQUIRED"));
    render(formTree());
    await fill(user);
    await submit(user);
    const title = await screen.findByRole("heading", { name: "이 작업을 할 권한이 없습니다" });
    expect(document.activeElement).toBe(title);
    expect(screen.getByText("입고 등록은 관리자와 창고 담당만 할 수 있습니다.")).toBeTruthy();
    expect(screen.getByRole("link", { name: "재고 목록으로 돌아가기" }).getAttribute("href")).toBe("/o/org-1/inventory");
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(screen.queryByRole("heading", { name: "입고 등록" })).toBeNull();
  });

  test("404: the access state says only that the page is not found", async () => {
    const user = userEvent.setup();
    api.apiWrite.mockResolvedValue(problem(404, "NOT_FOUND"));
    render(formTree());
    await fill(user);
    await submit(user);
    await screen.findByRole("heading", { name: "찾을 수 없는 페이지입니다" });
    expect(screen.getByText("주소가 바뀌었거나 볼 수 있는 범위 밖입니다.")).toBeTruthy();
    expect(document.body.textContent).not.toContain("TWL-4001");
  });

  test("409 IDEMPOTENCY_KEY_CONFLICT: the 'other contents' alert and [원래 요청 결과 보기] to the stock list; the form is free with its input, and the next submit is a new request", async () => {
    const user = userEvent.setup();
    api.apiWrite.mockResolvedValue(problem(409, "IDEMPOTENCY_KEY_CONFLICT"));
    render(formTree());
    await fill(user);
    await submit(user);
    const alert = await shown("key-conflict-alert");
    expect(alert.textContent).toContain("먼저 보낸 입고 요청과 내용이 다릅니다");
    expect(alert.textContent).toContain("같은 작업이 이미 다른 내용으로 접수돼 있습니다. 먼저 보낸 요청의 결과를 확인한 뒤, 바꾼 내용은 다시 등록하세요.");
    expect(alert.textContent).not.toMatch(/요청 키|같은 요청/);
    expect(within(alert).getByRole("link", { name: "원래 요청 결과 보기" }).getAttribute("href")).toBe("/o/org-1/inventory");
    expect(document.activeElement).toBe(alert);
    expect(alert.textContent).toContain("req-91c0aa57");
    kept();
    // User decision 2026-12-08 (SB-09-2 number 4): the stored request is dropped and the form is free with its input.
    expect(skuLocked()).toBe(false);
    expect(qtyBox().readOnly).toBe(false);
    expect(browserWriteStore().load(scope)).toBeNull();
    expect(api.apiWrite).toHaveBeenCalledTimes(1);
    // The next submit is a new request with a new key.
    api.apiWrite.mockResolvedValue(ok(receiptBody(), 201));
    await submit(user);
    await waitFor(() => expect(api.apiWrite).toHaveBeenCalledTimes(2));
    expect(sent()[1].idempotencyKey).not.toBe(sent()[0].idempotencyKey);
    expect(sent()[1].body).toEqual(sent()[0].body);
  });

  test("503 STORAGE_BUSY: 'not processed', the input kept and not locked, the same key for the same input and a new one for a fixed input", async () => {
    const user = userEvent.setup();
    api.apiWrite.mockResolvedValue(problem(503, "STORAGE_BUSY"));
    render(formTree());
    await fill(user);
    await submit(user);

    const alert = await shown("storage-busy-alert");
    expect(alert.textContent).toContain("입고 요청이 처리되지 않았습니다");
    expect(alert.textContent).toContain("저장 처리 시간을 넘겨 반영하지 않았습니다. 입력한 내용은 그대로 있습니다. 잠시 후 다시 시도하세요.");
    expect(alert.textContent).toContain("req-91c0aa57");
    expect(document.activeElement).toBe(alert);
    kept();
    expect(skuLocked()).toBe(false);
    expect(alertOf("pending-receipt-alert")).toBeNull();

    await submit(user);
    await waitFor(() => expect(api.apiWrite).toHaveBeenCalledTimes(2));
    expect(sent()[1].idempotencyKey).toBe(sent()[0].idempotencyKey);
    await screen.findByText("입고 요청이 처리되지 않았습니다");
    await user.clear(qtyBox());
    await user.type(qtyBox(), "121");
    await submit(user);
    await waitFor(() => expect(api.apiWrite).toHaveBeenCalledTimes(3));
    expect(sent()[2].idempotencyKey).not.toBe(sent()[0].idempotencyKey);
  });

  test("not sent: 'the request could not be sent', no request ID, the input kept and not locked, the next press is a new request", async () => {
    const user = userEvent.setup();
    api.apiWrite.mockResolvedValue(notSent);
    render(formTree());
    await fill(user);
    await submit(user);
    const alert = await shown("not-sent-alert");
    expect(alert.textContent).toContain("입고 요청을 보내지 못했습니다");
    expect(alert.textContent).toContain("입력한 내용은 그대로 있습니다. 연결 상태를 확인한 후 다시 시도하세요.");
    expect(alert.textContent).not.toContain("요청 ID");
    expect(document.activeElement).toBe(alert);
    kept();
    expect(skuLocked()).toBe(false);
    expect(browserWriteStore().load(scope)).toBeNull();
    await submit(user);
    await waitFor(() => expect(api.apiWrite).toHaveBeenCalledTimes(2));
    expect(sent()[1].idempotencyKey).not.toBe(sent()[0].idempotencyKey);
  });

  test("an unexpected 4xx: the fixed title and the server's own sentence, the request ID, the input kept", async () => {
    const user = userEvent.setup();
    api.apiWrite.mockResolvedValue(problem(405, "METHOD_NOT_ALLOWED", { detail: "이 주소는 입고를 받지 않습니다." }));
    render(formTree());
    await fill(user);
    await submit(user);
    const alert = await shown("rejected-alert");
    expect(alert.textContent).toContain("요청을 처리하지 못했습니다");
    expect(alert.textContent).toContain("이 주소는 입고를 받지 않습니다.");
    expect(alert.textContent).toContain("req-91c0aa57");
    kept();
    expect(skuLocked()).toBe(false);
  });
});

describe("a lost answer", () => {
  test("the unconfirmed alert has the request ID, the time to the second, [결과 확인] and DESIGN's sentence; the form is locked and keeps its input and the same work cannot be written again", async () => {
    const user = userEvent.setup();
    api.apiWrite.mockResolvedValue(problem(500, "INTERNAL_ERROR"));
    render(formTree());
    await fill(user, "120");
    await submit(user);

    const alert = await shown("pending-receipt-alert");
    expect(alert.getAttribute("role")).toBe("alert");
    expect(alert.textContent).toContain("입고 결과를 아직 확인하지 못했습니다");
    expect(alert.textContent).toContain("TWL-4001");
    expect(alert.textContent).toContain("입고 120개가 기록됐는지 아직 모릅니다.");
    expect(alert.textContent).toContain("결과를 확인할 때까지 이 입고는 다시 등록할 수 없습니다. [결과 확인]으로 한 번 확인할 수 있습니다.");
    expect(alert.textContent).toContain("처음 요청이 반영되지 않았으면 [결과 확인]을 누를 때 반영됩니다.");
    expect(alert.textContent).toContain("req-91c0aa57");
    expect(alert.querySelector("time")!.textContent).toMatch(/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/);
    expect(document.activeElement).toBe(alert);
    // Locked, with the input in place, and the last confirmed stock marked as not confirmed (no expected number).
    expect(skuLocked()).toBe(true);
    expect(qtyBox().readOnly).toBe(true);
    expect(skuBox().textContent).toContain("TWL-4001");
    expect(qtyBox().value).toBe("120");
    expect(saveButton().hasAttribute("disabled")).toBe(true);
    const pending = document.querySelector("[data-slot=pending-value]")!;
    expect(pending.textContent).toContain("1,600");
    expect(pending.textContent).toContain("미확정");
    expect(document.body.textContent).not.toContain("1,720");
    expect(document.body.textContent).not.toContain("1,360");
    await user.click(saveButton());
    expect(api.apiWrite).toHaveBeenCalledTimes(1);
    // The request is kept for the check.
    expect(browserWriteStore().load(scope)?.body).toEqual({ product_id: "p-1", quantity: 120, unit_cost: 1500 });
  });

  test("a 400 with no usable message makes no empty item", async () => {
    const user = userEvent.setup();
    api.apiWrite.mockResolvedValue(problem(400, "INVALID_INPUT", { detail: "", title: "", errors: [{ field: "/other", message: "" }] }));
    render(formTree());
    await fill(user);
    await submit(user);
    await waitFor(() => expect(api.apiWrite).toHaveBeenCalledTimes(1));
    await act(async () => {});
    expect(alertOf("invalid-input-alert")).toBeNull();
    expect(document.querySelectorAll("[aria-invalid=true]")).toHaveLength(0);
  });

  test("[결과 확인] sends the same key and body once; a confirmed result moves on like a save", async () => {
    const user = userEvent.setup();
    api.apiWrite.mockResolvedValueOnce(lost);
    render(formTree());
    await fill(user);
    await submit(user);
    await shown("pending-receipt-alert");
    api.apiWrite.mockResolvedValue(ok(receiptBody(), 200));
    await user.click(screen.getByRole("button", { name: "결과 확인" }));

    await waitFor(() => expect(assign).toHaveBeenCalledWith("/o/org-1/inventory?sku=TWL-4001&product=p-1"));
    expect(sent()).toHaveLength(2);
    expect(sent()[1].idempotencyKey).toBe(sent()[0].idempotencyKey);
    expect(sent()[1].body).toEqual(sent()[0].body);
    expect(JSON.parse(sessionStorage.getItem(receiptFlashKey)!).available).toBe(1360);
    expect(browserWriteStore().load(scope)).toBeNull();
  });

  test("a check that is still unconfirmed uses up the one check: the button goes, the new write stays blocked, the input stays", async () => {
    const user = userEvent.setup();
    api.apiWrite.mockResolvedValue(lost);
    render(formTree());
    await fill(user);
    await submit(user);
    await shown("pending-receipt-alert");
    await user.click(screen.getByRole("button", { name: "결과 확인" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "결과 확인" })).toBeNull());

    const alert = alertOf("pending-receipt-alert")!;
    expect(alert.textContent).toContain("결과 확인은 한 번 썼고, 이 입고는 계속 다시 등록할 수 없습니다. 요청 ID를 관리자에게 알려 주세요.");
    expect(skuLocked()).toBe(true);
    expect(qtyBox().value).toBe("120");
    await user.click(saveButton());
    expect(api.apiWrite).toHaveBeenCalledTimes(2);
    expect(assign).not.toHaveBeenCalled();
  });

  test("a check that could not be sent is said so and does not use up the check", async () => {
    const user = userEvent.setup();
    api.apiWrite.mockResolvedValueOnce(lost);
    render(formTree());
    await fill(user);
    await submit(user);
    await shown("pending-receipt-alert");
    api.apiWrite.mockResolvedValue(notSent);
    await user.click(screen.getByRole("button", { name: "결과 확인" }));
    await waitFor(() => expect(alertOf("pending-receipt-alert")!.textContent).toContain("결과 확인 요청을 보내지 못했습니다. 연결 상태를 확인한 후 다시 누르세요."));
    expect(screen.getByRole("button", { name: "결과 확인" })).toBeTruthy();
  });

  test("a check that comes back 409 key conflict shows the conflict alert, leaves a mark, drops the request and frees the form with its input", async () => {
    const user = userEvent.setup();
    api.apiWrite.mockResolvedValueOnce(lost);
    render(formTree());
    await fill(user);
    await submit(user);
    await shown("pending-receipt-alert");
    api.apiWrite.mockResolvedValue(problem(409, "IDEMPOTENCY_KEY_CONFLICT"));
    await user.click(screen.getByRole("button", { name: "결과 확인" }));

    const alert = await shown("key-conflict-alert");
    expect(within(alert).getByRole("link", { name: "원래 요청 결과 보기" }).getAttribute("href")).toBe("/o/org-1/inventory");
    expect(alertOf("pending-receipt-alert")).toBeNull();
    expect(skuLocked()).toBe(false);
    expect(qtyBox().value).toBe("120");
    expect(browserWriteStore().load(scope)).toBeNull();
    expect(browserWriteStore().loadMarker(scope)).not.toBeNull();
  });

  test("a check refused with 400 shows the field messages (the request was never applied)", async () => {
    const user = userEvent.setup();
    api.apiWrite.mockResolvedValueOnce(lost);
    render(formTree());
    await fill(user);
    await submit(user);
    await shown("pending-receipt-alert");
    api.apiWrite.mockResolvedValue(problem(400, "INVALID_INPUT", { errors: [{ field: "/quantity", message: "수량은 정수로 입력하세요." }] }));
    await user.click(screen.getByRole("button", { name: "결과 확인" }));
    await waitFor(() => expect(alertOf("invalid-input-alert")).not.toBeNull());
    expect(qtyBox().getAttribute("aria-invalid")).toBe("true");
    expect(skuLocked()).toBe(false);
  });

  test("after a reload the stored request locks the form and offers its one check; the input is empty because the page forgot it", async () => {
    browserWriteStore().save(scope, {
      key: "11111111-1111-4111-8111-111111111111",
      method: "POST",
      path: receiptPath,
      body: { product_id: "p-1", quantity: 120, unit_cost: 1500 },
      sentAt: Date.now() - 60_000,
      recheckUsed: false,
      requestId: "req-lost-1",
      leaveMarker: true,
    });
    const user = userEvent.setup();
    render(formTree());
    const alert = await shown("pending-receipt-alert");
    expect(alert.textContent).toContain("입고 120개가 기록됐는지 아직 모릅니다.");
    expect(alert.textContent).toContain("req-lost-1");
    expect(skuLocked()).toBe(true);
    expect(saveButton().hasAttribute("disabled")).toBe(true);

    api.apiWrite.mockResolvedValue(ok(receiptBody(), 200));
    await user.click(screen.getByRole("button", { name: "결과 확인" }));
    await waitFor(() => expect(assign).toHaveBeenCalled());
    expect(sent()[0].idempotencyKey).toBe("11111111-1111-4111-8111-111111111111");
  });
});

// ---- the mark of an earlier lost receipt -------------------------------------------------------------------------
describe("the warning for an earlier request that was dropped without a result", () => {
  function dropWithoutResult() {
    browserWriteStore().save(scope, {
      key: "22222222-2222-4222-8222-222222222222",
      method: "POST",
      path: receiptPath,
      body: { product_id: "p-1", quantity: 5 },
      sentAt: Date.parse("2026-12-02T07:40:00Z"),
      recheckUsed: false,
      requestId: "req_7f3a9c21-0b4e",
      leaveMarker: true,
    });
    browserWriteStore().clearOnLogout();
  }

  test("it shows once with the time and the request ID, does not lock the form, and the mark is gone from the browser", async () => {
    dropWithoutResult();
    expect(browserWriteStore().loadMarker(scope)).not.toBeNull();
    const user = userEvent.setup();
    const first = render(formTree());
    const alert = await shown("lost-request-alert");
    expect(alert.getAttribute("role")).toBe("alert");
    expect(alert.textContent).toContain("이전 입고의 결과를 확인하지 못했습니다");
    expect(alert.textContent).toContain("2026-12-02 16:40에 보낸 요청입니다. 재고 이력에서 반영됐는지 확인한 후 다시 등록하세요.");
    expect(alert.textContent).toContain("req_7f3a9c21-0b4e");
    expect(within(alert).getByRole("link", { name: "재고 이력 보기" }).getAttribute("href")).toBe("/o/org-1/inventory");
    // The focus is the page title's, as on the sheet (the screen opens with it); the form is free.
    expect(document.activeElement).not.toBe(alert);
    expect(skuLocked()).toBe(false);
    expect(browserWriteStore().loadMarker(scope)).toBeNull();
    first.unmount();

    // Opened again: not shown again.
    render(formTree());
    await screen.findByRole("heading", { name: "입고 등록" });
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

  test("an old mark (written more than 7 days ago) is not shown", async () => {
    dropWithoutResult();
    // The store's clock is Date.now as it was when the store was made, so the age is written into the stored mark.
    const key = Object.keys(localStorage).find((name) => name.startsWith("sf:marker:"))!;
    const stored = JSON.parse(localStorage.getItem(key)!);
    localStorage.setItem(key, JSON.stringify({ ...stored, writtenAt: Date.now() - 8 * 24 * 60 * 60 * 1000 }));
    render(formTree());
    await act(async () => {});
    expect(alertOf("lost-request-alert")).toBeNull();
  });

});

// ---- leaving ------------------------------------------------------------------------------------------------------
describe("leaving with input", () => {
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

  test("no input: [재고로 돌아가기] goes at once", async () => {
    const user = userEvent.setup();
    const links = watchLinks();
    render(formTree());
    await user.click(screen.getByRole("link", { name: "재고로 돌아가기" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(links.reached).toEqual(["/o/org-1/inventory"]);
    links.stop();
  });

  test("a SKU and a quantity: the guard asks, naming what is lost; [계속 편집] stays with the input, [입력 버리고 이동] goes", async () => {
    const user = userEvent.setup();
    const links = watchLinks();
    render(formTree());
    await fill(user, "120");
    await user.click(screen.getByRole("link", { name: "재고로 돌아가기" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(within(dialog).getByRole("heading", { name: "저장하지 않은 입력을 버릴까요?" })).toBeTruthy();
    expect(dialog.textContent).toContain("이 화면을 떠나면 입력 중인 입고(TWL-4001 · 120개)가 사라집니다.");
    expect(links.reached).toEqual([]);

    await user.click(within(dialog).getByRole("button", { name: "계속 편집" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(qtyBox().value).toBe("120");
    expect(document.activeElement).toBe(screen.getByRole("link", { name: "재고로 돌아가기" }));

    await user.click(screen.getByRole("link", { name: "재고로 돌아가기" }));
    await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "입력 버리고 이동" }));
    expect(links.reached).toEqual(["/o/org-1/inventory"]);
    links.stop();
  });

  test.each([
    ["only a quantity", async (user: ReturnType<typeof userEvent.setup>) => user.type(qtyBox(), "120"), "입력 중인 입고(수량 120개)"],
    ["only a SKU", async (user: ReturnType<typeof userEvent.setup>) => pickProduct(user), "입력 중인 입고(TWL-4001)"],
  ])("%s: the dialog names only what is there", async (_name, act_, words) => {
    const user = userEvent.setup();
    const links = watchLinks();
    render(formTree());
    await act_(user);
    await user.click(screen.getByRole("link", { name: "재고로 돌아가기" }));
    expect((await screen.findByRole("alertdialog")).textContent).toContain(words);
    links.stop();
  });

  test("closing the tab asks too, with the browser's own warning", async () => {
    const user = userEvent.setup();
    render(formTree());
    await fill(user);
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
    await shown("pending-receipt-alert");
    await user.click(screen.getByRole("link", { name: "재고로 돌아가기" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(links.reached).toEqual(["/o/org-1/inventory"]);
    links.stop();
  });
});

// ---- 1.0 기능 7: 매입 단가와 예상 금액 (SB-ERP-S04-1440-price, -390-price) ---------------------------------------------------------
describe("purchase price and the estimated amount", () => {
  const estimate = () => document.querySelector<HTMLElement>("[data-slot=receipt-estimate]")!;

  test("the field is 「매입 단가 필수 · 원」 under the quantity, numeric, with the estimate and the VAT caption below it", () => {
    render(formTree());
    expect(screen.getByText("필수 · 원")).toBeTruthy();
    expect(costBox().getAttribute("inputmode")).toBe("numeric");
    const order = [...document.querySelectorAll("input[type=text]")].map((node) => node.id);
    expect(order.indexOf(qtyBox().id)).toBeLessThan(order.indexOf(costBox().id));
    expect(estimate().textContent).toContain("예상 금액-");
    expect(estimate().textContent).toContain("수량 × 매입 단가 · 부가세 별도 계산 안 함. 저장하면 서버가 계산한 금액이 이력에 남습니다.");
    // Read politely as it changes.
    expect(estimate().getAttribute("aria-live")).toBe("polite");
    expect(costBox().getAttribute("aria-describedby")).toContain(estimate().id);
  });

  test("the estimate follows quantity x price as it is typed, is 「예상」 in text-muted, and is 「-」 while either is missing or wrong", async () => {
    const user = userEvent.setup();
    render(formTree());
    await user.type(qtyBox(), "120");
    expect(estimate().textContent).toContain("예상 금액-");
    await user.type(costBox(), "12000");
    const amount = within(estimate()).getByText("1,440,000원");
    expect(amount.className).toContain("text-muted");
    expect(amount.className).not.toContain("text-strong");
    await user.clear(costBox());
    await user.type(costBox(), "1.5");
    expect(estimate().textContent).toContain("예상 금액-");
    await user.clear(costBox());
    await user.type(costBox(), "0");
    expect(within(estimate()).getByText("0원")).toBeTruthy();
    await user.clear(qtyBox());
    expect(estimate().textContent).toContain("예상 금액-");
  });

  test("an empty price stops the send (focus stays on the button, the field says so and shakes); a decimal says the whole-number sentence after the field is left", async () => {
    const user = userEvent.setup();
    render(formTree());
    await fill(user, "10", "");
    const shake = watchShake(costBox().closest("[data-shake]")!);
    await submit(user);
    expect(api.apiWrite).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(saveButton());
    expect(screen.getByText("매입 단가를 입력하세요.")).toBeTruthy();
    expect(costBox().getAttribute("aria-invalid")).toBe("true");
    expect(shake.count()).toBe(1);
    shake.stop();
    await user.type(costBox(), "12.5");
    await user.tab();
    expect(screen.getByText("원 단위 정수로 0 이상 입력하세요.")).toBeTruthy();
    await submit(user);
    expect(api.apiWrite).not.toHaveBeenCalled();
  });

  test("a server 400 on /unit_cost goes under the price and the focus to it", async () => {
    const user = userEvent.setup();
    api.apiWrite.mockResolvedValue(
      problem(400, "INVALID_INPUT", { errors: [{ field: "/unit_cost", message: "매입 단가는 0 이상 100,000,000 이하로 입력하세요." }] }),
    );
    render(formTree());
    await fill(user, "10", "5");
    await submit(user);
    expect(await screen.findAllByText("매입 단가는 0 이상 100,000,000 이하로 입력하세요.")).not.toHaveLength(0);
    await waitFor(() => expect(document.activeElement).toBe(costBox()));
    expect(costBox().getAttribute("aria-invalid")).toBe("true");
    await user.type(costBox(), "0");
    expect(costBox().hasAttribute("aria-invalid")).toBe(false);
  });

  test("the note for ERP-S03 carries the amount the SERVER worked out, not this form's estimate", async () => {
    const user = userEvent.setup();
    api.apiWrite.mockResolvedValue(ok(receiptBody({ unit_cost: 1500, amount: 180001 }), 201));
    render(formTree());
    await fill(user, "120", "1500");
    expect(within(estimate()).getByText("180,000원")).toBeTruthy();
    await submit(user);
    await waitFor(() => expect(assign).toHaveBeenCalled());
    const note = takeReceiptFlash(sessionStorage, { userId, orgId, productId: "p-1", now: Date.now() });
    expect(note).toMatchObject({ quantity: 120, amount: 180001 });
  });

  test("a receipt answer without an amount (replayed from before prices) leaves the amount out of the note", async () => {
    const user = userEvent.setup();
    api.apiWrite.mockResolvedValue(ok(receiptBody({ unit_cost: null, amount: null }), 201));
    render(formTree());
    await fill(user);
    await submit(user);
    await waitFor(() => expect(assign).toHaveBeenCalled());
    const note = takeReceiptFlash(sessionStorage, { userId, orgId, productId: "p-1", now: Date.now() });
    expect(note).not.toBeNull();
    expect(note).not.toHaveProperty("amount");
  });
});

// ---- 이슈 #84: 상품의 기본 매입가가 있으면 매입 단가는 선택이다 -------------------------------------------------------------------
describe("a product with a default purchase price", () => {
  const estimate = () => document.querySelector<HTMLElement>("[data-slot=receipt-estimate]")!;
  const helpText = "이 상품의 기본 매입가는 5,600원입니다. 값을 바꿀 수 있고, 비우면 기본 매입가를 씁니다.";

  // 첫 상품(TWL-4001)만 기본 매입가 5600원이다. 둘째, 셋째는 없다.
  beforeEach(() => {
    Object.assign(all[0], { default_cost: 5600 });
  });
  afterEach(() => {
    delete (all[0] as Record<string, unknown>).default_cost;
  });

  // 둘째 상품(TWL-4002)을 고른다. 기본 매입가가 없다.
  async function pickSecond(user: ReturnType<typeof userEvent.setup>) {
    await user.click(skuBox());
    await screen.findByRole("option", { name: /TWL-4002/ });
    await user.click(screen.getByRole("option", { name: /TWL-4002/ }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  }

  test("before a pick the price is required; a pick fills it with the default, marks it 「(선택)」 and says where the number comes from", async () => {
    const user = userEvent.setup();
    render(formTree());
    expect(screen.getByText("필수 · 원")).toBeTruthy();
    await pickProduct(user);
    expect(costBox().value).toBe("5,600");
    expect(screen.getByText("(선택) · 원")).toBeTruthy();
    expect(screen.queryByText("필수 · 원")).toBeNull();
    const help = screen.getByText(helpText);
    expect(costBox().getAttribute("aria-describedby")).toContain(help.id);
  });

  test("the estimate uses the filled default, follows an edit, and uses the default again when the field is emptied", async () => {
    const user = userEvent.setup();
    render(formTree());
    await pickProduct(user);
    await user.type(qtyBox(), "10");
    const amount = within(estimate()).getByText("56,000원");
    expect(amount.className).toContain("text-muted");
    await user.clear(costBox());
    expect(within(estimate()).getByText("56,000원")).toBeTruthy();
    await user.type(costBox(), "6000");
    expect(within(estimate()).getByText("60,000원")).toBeTruthy();
  });

  test("a save with the filled default sends the number as unit_cost", async () => {
    const user = userEvent.setup();
    render(formTree());
    await pickProduct(user);
    await user.type(qtyBox(), "120");
    await submit(user);
    await waitFor(() => expect(api.apiWrite).toHaveBeenCalledTimes(1));
    expect(sent()[0].body).toEqual({ product_id: "p-1", quantity: 120, unit_cost: 5600 });
  });

  test("an emptied price is allowed and sends no unit_cost, so the server uses the default; a typed number goes out", async () => {
    const user = userEvent.setup();
    render(formTree());
    await pickProduct(user);
    await user.type(qtyBox(), "120");
    await user.clear(costBox());
    await submit(user);
    await waitFor(() => expect(api.apiWrite).toHaveBeenCalledTimes(1));
    expect(sent()[0].body).toEqual({ product_id: "p-1", quantity: 120 });
    expect(screen.queryByText("매입 단가를 입력하세요.")).toBeNull();
  });

  test("a wrong typed price still stops the send even though the field is optional", async () => {
    const user = userEvent.setup();
    render(formTree());
    await pickProduct(user);
    await user.type(qtyBox(), "10");
    await user.clear(costBox());
    await user.type(costBox(), "12.5");
    await user.tab();
    expect(screen.getByText("원 단위 정수로 0 이상 입력하세요.")).toBeTruthy();
    await submit(user);
    expect(api.apiWrite).not.toHaveBeenCalled();
  });

  test("a second pick replaces the fill: a product without a default empties the field and makes it required again, with the old message", async () => {
    const user = userEvent.setup();
    render(formTree());
    await pickProduct(user);
    expect(costBox().value).toBe("5,600");
    await pickSecond(user);
    expect(costBox().value).toBe("");
    expect(screen.getByText("필수 · 원")).toBeTruthy();
    expect(screen.queryByText(helpText)).toBeNull();
    await user.type(qtyBox(), "10");
    await submit(user);
    expect(api.apiWrite).not.toHaveBeenCalled();
    expect(screen.getByText("매입 단가를 입력하세요.")).toBeTruthy();
  });

  test("a price the person typed is kept when another product is picked (only a fill is replaced)", async () => {
    const user = userEvent.setup();
    render(formTree());
    await pickSecond(user);
    await user.type(costBox(), "7000");
    await pickProduct(user);
    expect(costBox().value).toBe("7,000");
    expect(screen.getByText("(선택) · 원")).toBeTruthy();
    // The typed 7,000 is the number in the field, so it is the one sent.
    await user.type(qtyBox(), "2");
    await submit(user);
    await waitFor(() => expect(api.apiWrite).toHaveBeenCalledTimes(1));
    expect(sent()[0].body).toEqual({ product_id: "p-1", quantity: 2, unit_cost: 7000 });
  });

  // The read right after a pick (it asks by `sku=`) answers with `cost` for the first product; the modal's page keeps the 5,600 of the fixture.
  function freshReadSays(cost: number | null) {
    const modalRead = api.apiFetch.getMockImplementation()!;
    api.apiFetch.mockImplementation(async (path: string) => {
      const result = (await modalRead(path)) as { kind: "success"; data: { results: Record<string, unknown>[] } };
      if (!new URL(path, "http://localhost").searchParams.has("sku")) return result;
      const results = result.data.results.map((row) => ((row.product as { id: string }).id === "p-1" ? { ...row, default_cost: cost } : row));
      return ok({ ...result.data, results });
    });
  }

  test("the read after the pick refreshes the default: an untouched field, the help line and the estimate follow the server's number", async () => {
    const user = userEvent.setup();
    freshReadSays(6100);
    render(formTree());
    await pickProduct(user);
    await waitFor(() => expect(costBox().value).toBe("6,100"));
    expect(screen.getByText("이 상품의 기본 매입가는 6,100원입니다. 값을 바꿀 수 있고, 비우면 기본 매입가를 씁니다.")).toBeTruthy();
    await user.type(qtyBox(), "10");
    expect(within(estimate()).getByText("61,000원")).toBeTruthy();
  });

  test("when the read after the pick says the default is gone, the field is emptied and required again", async () => {
    const user = userEvent.setup();
    freshReadSays(null);
    render(formTree());
    await pickProduct(user);
    await waitFor(() => expect(costBox().value).toBe(""));
    expect(screen.getByText("필수 · 원")).toBeTruthy();
    expect(screen.queryByText(helpText)).toBeNull();
  });

  test("a number the person typed is not replaced by the refreshed default", async () => {
    const user = userEvent.setup();
    freshReadSays(6100);
    render(formTree());
    await pickProduct(user);
    await waitFor(() => expect(costBox().value).toBe("6,100"));
    await user.clear(costBox());
    await user.type(costBox(), "7000");
    await act(async () => {});
    expect(costBox().value).toBe("7000");
  });

  test("a 400 on /unit_cost for an empty price switches the field back to required: no 「(선택)」, no help line, the error under 「필수」", async () => {
    const user = userEvent.setup();
    api.apiWrite.mockResolvedValue(problem(400, "INVALID_INPUT", { errors: [{ field: "/unit_cost", message: "매입 단가를 입력하세요." }] }));
    render(formTree());
    await pickProduct(user);
    await user.type(qtyBox(), "10");
    await user.clear(costBox());
    await submit(user);
    expect((await screen.findAllByText("매입 단가를 입력하세요.")).length).toBeGreaterThan(0);
    expect(screen.getByText("필수 · 원")).toBeTruthy();
    expect(screen.queryByText("(선택) · 원")).toBeNull();
    expect(screen.queryByText(helpText)).toBeNull();
    expect(sent()[0].body).toEqual({ product_id: "p-1", quantity: 10 });
    // Required again: a second press with the field still empty stops at the screen's own check.
    await submit(user);
    expect(api.apiWrite).toHaveBeenCalledTimes(1);
  });

  test("an empty price shakes only while it is required: with a default cost an empty quantity shakes alone", async () => {
    const user = userEvent.setup();
    render(formTree());
    await pickProduct(user);
    await user.clear(costBox());
    const costShake = watchShake(costBox().closest("[data-shake]")!);
    const qtyShake = watchShake(qtyBox().closest("[data-shake]")!);
    await submit(user);
    expect(api.apiWrite).not.toHaveBeenCalled();
    expect(qtyShake.count()).toBe(1);
    expect(costShake.count()).toBe(0);
    costShake.stop();
    qtyShake.stop();
  });

  test("the saved note carries the amount the server worked out from the default, not the form's estimate", async () => {
    const user = userEvent.setup();
    api.apiWrite.mockResolvedValue(ok(receiptBody({ unit_cost: 5600, amount: 5600 * 120 + 1 }), 201));
    render(formTree());
    await pickProduct(user);
    await user.type(qtyBox(), "120");
    await user.clear(costBox());
    await submit(user);
    await waitFor(() => expect(assign).toHaveBeenCalled());
    const note = takeReceiptFlash(sessionStorage, { userId, orgId, productId: "p-1", now: Date.now() });
    expect(note).toMatchObject({ quantity: 120, amount: 5600 * 120 + 1 });
  });
});
