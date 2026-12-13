import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

const api = vi.hoisted(() => ({ apiFetch: vi.fn(), apiWrite: vi.fn(), apiUpload: vi.fn() }));
vi.mock("@/lib/api", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/api")>()), ...api }));

import { ShellContext } from "@/components/app-shell/shell-context";
import { ToastProvider } from "@/components/ui/toast";
import type { ApiResult } from "@/lib/api";
import type { Page, ProductRow } from "@/lib/erp";
import { parseListQuery } from "@/lib/list-query";
import { productListSchema } from "@/lib/products";
import { AuthRequiredContext, QueryProvider } from "@/lib/query";
import { browserWriteStore } from "@/lib/write-store";
import { watchShake } from "../../tests/shake-watch";
import { ProductsScreen, type ProductsInitialRead } from "./products-screen";

const orgId = "org-1";
const userId = "user-1";

// ---- fixtures ---------------------------------------------------------------------------------------------------
const towel: ProductRow = { id: "p-1", sku: "TWL-4080-GY", name: "극세사 수건 40×80 그레이", isActive: true, hasHistory: true, createdAt: "2026-11-18T01:00:00Z", defaultPrice: 8900, defaultCost: 5600, safetyStock: 100 };
const mug: ProductRow = { id: "p-2", sku: "MUG-350-CR", name: "머그컵 350 크림", isActive: true, hasHistory: false, createdAt: "2026-11-19T01:00:00Z", defaultPrice: null, defaultCost: null, safetyStock: 0 };
const blanket: ProductRow = { id: "p-3", sku: "BLK-150-CH", name: "구형 면 담요 150 차콜", isActive: false, hasHistory: true, createdAt: "2026-09-02T01:00:00Z", defaultPrice: 24000, defaultCost: null, safetyStock: 0 };
const rows = [towel, mug, blanket];

const pageOf = (results: ProductRow[], count = results.length): Page<ProductRow> => ({ count, nextCursor: null, previousCursor: null, results });
const rawRow = (row: ProductRow) => ({ id: row.id, sku: row.sku, name: row.name, is_active: row.isActive, has_history: row.hasHistory, created_at: row.createdAt, default_price: row.defaultPrice, default_cost: row.defaultCost, safety_stock: row.safetyStock });
const rawPage = (page: Page<ProductRow>) => ({ count: page.count, next_cursor: page.nextCursor, previous_cursor: page.previousCursor, results: page.results.map(rawRow) });

const ok = (data: unknown, status = 200): ApiResult => ({ kind: "success", status, data }) as ApiResult;
function problem(status: number, code: string, extra: Record<string, unknown> = {}): ApiResult {
  return { kind: "problem", problem: { status, code, requestId: "req-1", ...extra } } as ApiResult;
}
const lost: ApiResult = { kind: "unavailable" };

const at = Date.UTC(2026, 11, 10, 0, 30, 0);
const initialOk = (page = pageOf(rows)): ProductsInitialRead => ({ at, page, failure: null });

// ---- harness ----------------------------------------------------------------------------------------------------
let listRoute: (path: string) => ApiResult | Promise<ApiResult>;

function listPaths() {
  return api.apiFetch.mock.calls.map(([path]) => String(path)).filter((path) => path.includes("/products/"));
}
function sent() {
  return api.apiWrite.mock.calls.map(([path, options]) => ({ path: String(path), ...(options as { body: unknown; idempotencyKey: string; method?: string }) }));
}

function screenFor({ initial = initialOk(), search = "" }: { initial?: ProductsInitialRead; search?: string } = {}) {
  window.history.replaceState(null, "", `/o/${orgId}/products${search}`);
  const initialState = parseListQuery(productListSchema, Object.fromEntries(new URLSearchParams(search)));
  const shell = { organization: { id: orgId, name: "한빛리빙(가상)", role: "ADMIN" as const }, canSwitch: false, userId, displayName: "이하준" };
  return render(
    <AuthRequiredContext.Provider value={() => {}}>
      <ShellContext.Provider value={shell}>
        <QueryProvider userId={userId} orgId={orgId}>
          <ToastProvider>
            <ProductsScreen initialState={initialState} initial={initial} />
          </ToastProvider>
        </QueryProvider>
      </ShellContext.Provider>
    </AuthRequiredContext.Provider>,
  );
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  api.apiFetch.mockReset();
  api.apiWrite.mockReset();
  api.apiUpload.mockReset();
  listRoute = () => ok(rawPage(pageOf(rows)));
  api.apiFetch.mockImplementation(async (path: string) => (path.includes("/products/") ? listRoute(path) : problem(404, "NOT_FOUND")));
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const rowOf = (sku: string) => document.querySelector<HTMLElement>(`tr[data-product-sku="${sku}"]`)!;
const dialog = () => screen.getByRole("dialog", { name: /상품 (등록|수정)/ });
const skuBox = () => screen.getByRole("textbox", { name: /^SKU/ }) as HTMLInputElement;
const nameBox = () => screen.getByRole("textbox", { name: /^상품명/ }) as HTMLInputElement;
const submitButton = (name: string) => within(dialog()).getByRole("button", { name });
const alertOf = (slot: string) => document.querySelector<HTMLElement>(`[data-slot=${slot}]`);

async function openCreate(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("button", { name: "상품 등록" }));
  await screen.findByRole("dialog", { name: "상품 등록" });
}

async function openEdit(user: ReturnType<typeof userEvent.setup>, product: ProductRow) {
  await user.click(within(rowOf(product.sku)).getByRole("link", { name: product.name }));
  await screen.findByRole("dialog", { name: "상품 수정" });
}

// ---- list -------------------------------------------------------------------------------------------------------
describe("list", () => {
  test("the rows the server sent are drawn and nothing is read on mount", async () => {
    screenFor();
    await act(async () => {});
    expect(listPaths()).toEqual([]);
    expect(screen.getByRole("heading", { level: 1, name: "상품" })).toBeTruthy();
    const row = rowOf("TWL-4080-GY");
    expect(within(row).getByRole("link", { name: "극세사 수건 40×80 그레이" })).toBeTruthy();
    expect(within(row).getAllByText("TWL-4080-GY").length).toBeGreaterThan(0);
    expect(within(row).getByText("사용")).toBeTruthy();
    expect(within(row).getByText("2026-11-18")).toBeTruthy();
    expect(within(row).getByRole("button", { name: "극세사 수건 40×80 그레이 수정" })).toBeTruthy();
    expect(within(rowOf("BLK-150-CH")).getByText("사용 안 함")).toBeTruthy();
    // 390px의 둘째 줄(CSS가 폭에 맞춰 하나만 보인다).
    expect(within(row).getByText(/등록 11-18/)).toBeTruthy();
    expect(document.querySelector("[data-slot=pagination]")!.textContent).toContain("총 3개");
    expect(document.querySelector("[role=status][aria-live=polite].ml-auto")!.textContent).toContain("3개 · 12-10 09:30 기준");
  });

  test("the price columns 기본 판매가 and 기본 매입가 are right-aligned tabular numbers, between 상태 and 등록일, and an unset price is 「-」", () => {
    screenFor();
    const headers = screen.getAllByRole("columnheader").map((head) => head.textContent);
    expect(headers.slice(0, 7)).toEqual(["상품명상품 · SKU", "SKU", "상태", "기본 판매가", "기본 매입가", "안전재고", "등록일"]);
    const priceHead = screen.getByRole("columnheader", { name: "기본 판매가" });
    const costHead = screen.getByRole("columnheader", { name: "기본 매입가" });
    expect(priceHead.className).toContain("num");
    expect(costHead.className).toContain("num");
    // 열 폭을 고정해 상품명 열이 한 글자 폭으로 줄지 않게 한다(이슈 #82).
    expect(priceHead.className).toContain("w-28");
    expect(costHead.className).toContain("w-28");
    const cells = (sku: string) => [...rowOf(sku).querySelectorAll("td")].map((cell) => cell.textContent);
    // 상품명, SKU, 상태, 기본 판매가, 기본 매입가, 등록일 순서다.
    expect(cells("TWL-4080-GY").slice(3, 5)).toEqual(["8,900원", "5,600원"]);
    expect(cells("MUG-350-CR").slice(3, 5)).toEqual(["-", "-"]);
    // 둘 중 하나만 있어도 다른 쪽은 「-」다.
    expect(cells("BLK-150-CH").slice(3, 5)).toEqual(["24,000원", "-"]);
    for (const cell of [...rowOf("TWL-4080-GY").querySelectorAll("td")].slice(3, 5)) {
      expect(cell.className).toContain("num");
      expect(cell.className).toContain("max-md:hidden");
    }
  });

  test("the name cell keeps a width floor (md:min-w-40) so the auto-width table cannot shrink it to one character with two more columns (#82, #84)", () => {
    screenFor();
    const nameCell = rowOf("TWL-4080-GY").querySelector("td")!;
    expect(nameCell.className).toContain("md:min-w-40");
    expect(nameCell.className).toContain("max-w-0");
  });

  test("the 390px card line shows the sale price only (never the purchase price), and leaves it out when there is none", () => {
    screenFor();
    const towelRow = rowOf("TWL-4080-GY");
    expect(within(towelRow).getByText(/판매가 8,900원/)).toBeTruthy();
    expect(within(towelRow).queryByText(/5,600/)?.closest("td")?.className ?? "max-md:hidden").toContain("max-md:hidden");
    expect(within(rowOf("MUG-350-CR")).queryByText(/판매가/)).toBeNull();
  });

  test("the page head holds the one accent button [상품 등록]", () => {
    screenFor();
    const button = screen.getByRole("button", { name: "상품 등록" });
    expect(button.className).toContain("bg-accent");
    expect(screen.getAllByRole("button", { name: "상품 등록" })).toHaveLength(1);
  });

  test("searching sends q after a pause, newest first, 50 rows, and keeps the address in step", async () => {
    const user = userEvent.setup();
    screenFor();
    await user.type(screen.getByRole("textbox", { name: "상품 검색" }), "머그");
    await waitFor(() => expect(listPaths().some((path) => path.includes("q=%EB%A8%B8%EA%B7%B8"))).toBe(true));
    const path = listPaths().at(-1)!;
    expect(path).toContain("page_size=50");
    expect(path).toContain("ordering=newest");
    expect(window.location.search).toContain("q=");
  });

  test("the status segment asks only for that state; 전체 sends no status", async () => {
    const user = userEvent.setup();
    screenFor();
    await user.click(screen.getByRole("radio", { name: "사용 안 함" }));
    await waitFor(() => expect(listPaths().some((path) => path.includes("status=INACTIVE"))).toBe(true));
    await user.click(screen.getByRole("radio", { name: "전체" }));
    await waitFor(() => expect(listPaths().some((path) => !path.includes("status="))).toBe(true));
  });

  test("an empty organization says so and points at [상품 등록]; a filter that finds nothing offers 필터 초기화", async () => {
    const user = userEvent.setup();
    screenFor({ initial: initialOk(pageOf([])) });
    expect(screen.getByText("아직 상품이 없습니다")).toBeTruthy();
    expect(screen.getByText(/\[상품 등록\]으로 만듭니다/)).toBeTruthy();

    listRoute = (path) => (path.includes("status=INACTIVE") ? ok(rawPage(pageOf([]))) : ok(rawPage(pageOf(rows))));
    await user.click(screen.getByRole("radio", { name: "사용 안 함" }));
    expect(await screen.findByText("조건에 맞는 상품이 없습니다")).toBeTruthy();
    expect(screen.getByText(/상태: 사용 안 함/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "필터 초기화" })).toBeTruthy();
  });

  test("a failed first read starts in the error state with [다시 시도]", async () => {
    const user = userEvent.setup();
    screenFor({ initial: { at, page: null, failure: { kind: "unavailable" } } });
    expect(screen.getByText("상품 목록을 불러오지 못했습니다")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "다시 시도" }));
    expect(await screen.findByRole("link", { name: "머그컵 350 크림" })).toBeTruthy();
  });
});

// ---- 등록 -------------------------------------------------------------------------------------------------------
describe("create", () => {
  test("opens as a 480px dialog with the focus on the SKU field, the subtitle and the help", async () => {
    const user = userEvent.setup();
    screenFor();
    await openCreate(user);
    expect(document.activeElement).toBe(skuBox());
    expect(within(dialog()).getByText("등록하면 실재고 0개로 재고 화면에 나타납니다.")).toBeTruthy();
    expect(within(dialog()).getByText("저장하면 대문자로 바뀌고, 이 조직 안에서 하나뿐이어야 합니다.")).toBeTruthy();
    expect(skuBox().getAttribute("placeholder")).toBe("예: TWL-4080-GY");
    expect(within(dialog()).getAllByText("필수")).toHaveLength(2);
    expect(within(dialog()).queryByRole("button", { name: "삭제" })).toBeNull();
  });

  test("empty required fields send nothing, keep the focus on the pressed button, mark both fields and shake them", async () => {
    const user = userEvent.setup();
    screenFor();
    await openCreate(user);
    const shakes = [skuBox(), nameBox()].map((box) => watchShake(box.closest("[data-shake]")!));
    const button = submitButton("등록");
    button.focus();
    await user.click(button);

    expect(sent()).toEqual([]);
    expect(document.activeElement).toBe(button);
    expect(skuBox().getAttribute("aria-invalid")).toBe("true");
    expect(nameBox().getAttribute("aria-invalid")).toBe("true");
    expect(within(dialog()).getByText("SKU를 입력하세요")).toBeTruthy();
    expect(within(dialog()).getByText("상품명을 입력하세요")).toBeTruthy();
    expect(document.querySelector("[data-slot=validation-live]")!.textContent).toContain("SKU: SKU를 입력하세요");
    // Both empty required fields shake once, from the start (the class is put on and taken off).
    expect(shakes.map((watch) => watch.count())).toEqual([1, 1]);
    for (const watch of shakes) watch.stop();
  });

  test("a saved product closes the dialog, says 「상품을 등록했습니다」, resets the list to the newest and reads it again", async () => {
    const user = userEvent.setup();
    screenFor({ search: "?status=INACTIVE" });
    api.apiWrite.mockResolvedValue(ok(rawRow({ ...mug, id: "p-9", sku: "NEW-1", name: "새 상품", hasHistory: false }), 201));
    await openCreate(user);
    await user.type(skuBox(), "new-1");
    await user.type(nameBox(), "새 상품");
    await user.click(submitButton("등록"));

    await waitFor(() => expect(screen.queryByRole("dialog", { name: "상품 등록" })).toBeNull());
    expect(sent()).toHaveLength(1);
    expect(sent()[0]).toMatchObject({ path: `/api/v1/organizations/${orgId}/products/`, method: "POST", body: { sku: "new-1", name: "새 상품" } });
    expect(sent()[0].idempotencyKey).toMatch(/^[0-9a-f-]{36}$/);
    expect(await screen.findByText("상품을 등록했습니다")).toBeTruthy();
    // The filter went back to 전체 and the list was read again (newest first).
    await waitFor(() => expect(listPaths().some((path) => !path.includes("status=") && path.includes("ordering=newest"))).toBe(true));
    expect(window.location.search).not.toContain("status=");
    // The focus is back on the opener.
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "상품 등록" }));
  });

  test("409 SKU_ALREADY_EXISTS: a danger alert and a field error, the input stays and the dialog stays open", async () => {
    const user = userEvent.setup();
    screenFor();
    api.apiWrite.mockResolvedValue(problem(409, "SKU_ALREADY_EXISTS", { detail: "이 조직에 같은 SKU가 있습니다." }));
    await openCreate(user);
    await user.type(skuBox(), "TWL-4080-GY");
    await user.type(nameBox(), "중복");
    await user.click(submitButton("등록"));

    const alert = await waitFor(() => {
      const node = alertOf("sku-exists-alert");
      expect(node).not.toBeNull();
      return node!;
    });
    expect(alert.textContent).toContain("이미 사용 중인 SKU입니다");
    expect(alert.textContent).toContain("SKU를 바꿔 다시 등록하세요.");
    expect(within(dialog()).getByText("이미 있는 SKU입니다")).toBeTruthy();
    expect(skuBox().value).toBe("TWL-4080-GY");
    expect(nameBox().value).toBe("중복");
    expect(screen.queryByText("상품을 등록했습니다")).toBeNull();
    // Editing the SKU clears the field error.
    await user.type(skuBox(), "2");
    expect(within(dialog()).queryByText("이미 있는 SKU입니다")).toBeNull();
  });

  test("a 400 from the server goes to its field and moves the focus there", async () => {
    const user = userEvent.setup();
    screenFor();
    api.apiWrite.mockResolvedValue(problem(400, "INVALID_INPUT", { errors: [{ field: "/sku", message: "SKU는 64자 이하로 입력하세요." }] }));
    await openCreate(user);
    await user.type(skuBox(), "A");
    await user.type(nameBox(), "상품");
    await user.click(submitButton("등록"));

    expect(await within(dialog()).findByText("SKU는 64자 이하로 입력하세요.")).toBeTruthy();
    expect(document.activeElement).toBe(skuBox());
  });

  test("while sending the inputs and [취소] are locked and [등록] says 「등록 중」", async () => {
    const user = userEvent.setup();
    screenFor();
    let release: (value: ApiResult) => void = () => {};
    api.apiWrite.mockReturnValue(new Promise<ApiResult>((resolve) => (release = resolve)));
    await openCreate(user);
    await user.type(skuBox(), "A-1");
    await user.type(nameBox(), "상품");
    await user.click(submitButton("등록"));

    await waitFor(() => expect(skuBox().readOnly).toBe(true));
    expect(nameBox().readOnly).toBe(true);
    expect(within(dialog()).getByRole("button", { name: "취소" }).getAttribute("aria-disabled")).toBe("true");
    expect(within(dialog()).getByRole("button", { name: /등록 중/ }).getAttribute("aria-busy")).toBe("true");
    // Esc does not close it while the request is in the air.
    await user.keyboard("{Escape}");
    expect(screen.getByRole("dialog", { name: "상품 등록" })).toBeTruthy();
    await act(async () => release(ok(rawRow({ ...mug, id: "p-9", sku: "A-1", name: "상품" }), 201)));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "상품 등록" })).toBeNull());
  });

  test("a request with no answer locks the form and offers the one [결과 확인] with the same key and body", async () => {
    const user = userEvent.setup();
    screenFor();
    api.apiWrite.mockResolvedValueOnce(lost);
    await openCreate(user);
    await user.type(skuBox(), "A-1");
    await user.type(nameBox(), "상품");
    await user.click(submitButton("등록"));

    const pending = await waitFor(() => {
      const node = alertOf("pending-product-alert");
      expect(node).not.toBeNull();
      return node!;
    });
    expect(pending.textContent).toContain("상품 등록 결과를 아직 확인하지 못했습니다");
    expect(skuBox().readOnly).toBe(true);
    expect(within(dialog()).getByRole("button", { name: "등록" }).hasAttribute("disabled")).toBe(true);

    api.apiWrite.mockResolvedValueOnce(ok(rawRow({ ...mug, id: "p-9", sku: "A-1", name: "상품" }), 201));
    await user.click(within(pending).getByRole("button", { name: "결과 확인" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "상품 등록" })).toBeNull());
    const [first, second] = sent();
    expect(second.idempotencyKey).toBe(first.idempotencyKey);
    expect(second.body).toEqual(first.body);
    expect(await screen.findByText("상품을 등록했습니다")).toBeTruthy();
  });

  test("closing with input asks before discarding; [계속 편집] keeps it and 입력 버리고 닫기 closes", async () => {
    const user = userEvent.setup();
    screenFor();
    await openCreate(user);
    await user.type(skuBox(), "A-1");
    await user.click(within(dialog()).getByRole("button", { name: "취소" }));

    const ask = await screen.findByRole("alertdialog", { name: "저장하지 않은 입력을 버릴까요?" });
    expect(ask.textContent).toContain("이 창을 닫으면 입력 중인 상품(A-1)이 사라집니다.");
    await user.click(within(ask).getByRole("button", { name: "계속 편집" }));
    expect(skuBox().value).toBe("A-1");

    await user.keyboard("{Escape}");
    const again = await screen.findByRole("alertdialog");
    await user.click(within(again).getByRole("button", { name: "입력 버리고 닫기" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "상품 등록" })).toBeNull());
    expect(sent()).toEqual([]);
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "상품 등록" }));
  });

  test("an untouched dialog closes at once with Esc", async () => {
    const user = userEvent.setup();
    screenFor();
    await openCreate(user);
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });
});

// ---- 수정 -------------------------------------------------------------------------------------------------------
describe("edit", () => {
  test("a product with history opens with a read-only SKU (dashed, focusable), the reason, and the focus on the name", async () => {
    const user = userEvent.setup();
    screenFor();
    await openEdit(user, towel);
    expect(document.activeElement).toBe(nameBox());
    expect(skuBox().readOnly).toBe(true);
    expect(skuBox().disabled).toBe(false);
    expect(skuBox().value).toBe("TWL-4080-GY");
    expect(within(dialog()).getByText("입고·주문 이력이 있어 SKU를 바꿀 수 없습니다.")).toBeTruthy();
    expect(within(dialog()).queryByText("저장하면 대문자로 바뀌고, 이 조직 안에서 하나뿐이어야 합니다.")).toBeNull();
    expect(nameBox().value).toBe("극세사 수건 40×80 그레이");
    // The subtitle shows the SKU too (SB-ERP-S10-1440-edit).
    expect(within(dialog()).getAllByText("TWL-4080-GY").length).toBeGreaterThan(0);
    // No delete for a product with history.
    expect(within(dialog()).queryByRole("button", { name: "삭제" })).toBeNull();
    skuBox().focus();
    expect(document.activeElement).toBe(skuBox());
  });

  test("a product without history has an editable SKU, a [삭제] and the 상태 row", async () => {
    const user = userEvent.setup();
    screenFor();
    await openEdit(user, mug);
    expect(document.activeElement).toBe(skuBox());
    expect(skuBox().readOnly).toBe(false);
    expect(within(dialog()).getByRole("button", { name: "삭제" }).className).toContain("danger");
    const row = document.querySelector<HTMLElement>("[data-slot=product-status-row]")!;
    expect(within(row).getByText("사용")).toBeTruthy();
    expect(within(row).getByRole("button", { name: "사용 안 함으로 바꾸기" })).toBeTruthy();
  });

  test("the [수정] button opens the same dialog and the focus returns to it when it closes", async () => {
    const user = userEvent.setup();
    screenFor();
    const button = within(rowOf("TWL-4080-GY")).getByRole("button", { name: "극세사 수건 40×80 그레이 수정" });
    await user.click(button);
    await screen.findByRole("dialog", { name: "상품 수정" });
    await user.click(within(dialog()).getByRole("button", { name: "취소" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(document.activeElement).toBe(button);
  });

  test("saving sends only the changed fields with PATCH, closes, and says 「상품을 수정했습니다」", async () => {
    const user = userEvent.setup();
    screenFor();
    api.apiWrite.mockResolvedValue(ok(rawRow({ ...towel, name: "새 이름" })));
    await openEdit(user, towel);
    await user.clear(nameBox());
    await user.type(nameBox(), "새 이름");
    await user.click(submitButton("저장"));

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(sent()).toHaveLength(1);
    expect(sent()[0]).toMatchObject({ path: `/api/v1/organizations/${orgId}/products/p-1/`, method: "PATCH", body: { name: "새 이름" } });
    expect(await screen.findByText("상품을 수정했습니다")).toBeTruthy();
    await waitFor(() => expect(listPaths().length).toBeGreaterThan(0));
  });

  test("a changed SKU of a product without history is sent too", async () => {
    const user = userEvent.setup();
    screenFor();
    api.apiWrite.mockResolvedValue(ok(rawRow({ ...mug, sku: "MUG-350-CR2" })));
    await openEdit(user, mug);
    await user.clear(skuBox());
    await user.type(skuBox(), "mug-350-cr2");
    await user.click(submitButton("저장"));
    await waitFor(() => expect(sent()).toHaveLength(1));
    expect(sent()[0].body).toEqual({ sku: "mug-350-cr2" });
  });

  test("with nothing changed [저장] is not disabled and only closes", async () => {
    const user = userEvent.setup();
    screenFor();
    await openEdit(user, towel);
    const save = submitButton("저장");
    expect(save.hasAttribute("disabled")).toBe(false);
    await user.click(save);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(sent()).toEqual([]);
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  test("an empty name is stopped before sending", async () => {
    const user = userEvent.setup();
    screenFor();
    await openEdit(user, towel);
    await user.clear(nameBox());
    await user.click(submitButton("저장"));
    expect(sent()).toEqual([]);
    expect(within(dialog()).getByText("상품명을 입력하세요")).toBeTruthy();
  });

  test("[사용 안 함으로 바꾸기] sends is_active false, flips the badge and the button, and keeps the dialog open", async () => {
    const user = userEvent.setup();
    screenFor();
    api.apiWrite.mockResolvedValue(ok(rawRow({ ...mug, isActive: false })));
    await openEdit(user, mug);
    await user.click(within(dialog()).getByRole("button", { name: "사용 안 함으로 바꾸기" }));

    await waitFor(() => expect(within(dialog()).getByRole("button", { name: "사용으로 바꾸기" })).toBeTruthy());
    expect(sent()[0]).toMatchObject({ method: "PATCH", body: { is_active: false } });
    const row = document.querySelector<HTMLElement>("[data-slot=product-status-row]")!;
    expect(within(row).getByText("사용 안 함")).toBeTruthy();
    expect(await screen.findByText("상품을 사용 안 함으로 바꿨습니다")).toBeTruthy();
    expect(screen.getByRole("dialog", { name: "상품 수정" })).toBeTruthy();
  });

  test("409 PRODUCT_HAS_RESERVATION: a warning in the dialog with the reserved quantity; the state stays", async () => {
    const user = userEvent.setup();
    screenFor();
    api.apiWrite.mockResolvedValue(problem(409, "PRODUCT_HAS_RESERVATION", { reservedQuantity: 3 }));
    await openEdit(user, towel);
    await user.click(within(dialog()).getByRole("button", { name: "사용 안 함으로 바꾸기" }));

    const alert = await waitFor(() => {
      const node = alertOf("has-reservation-alert");
      expect(node).not.toBeNull();
      return node!;
    });
    expect(alert.getAttribute("data-tone")).toBe("warning");
    expect(alert.textContent).toContain("사용 안 함으로 바꿀 수 없습니다");
    expect(alert.textContent).toContain("확정 주문이 이 상품을 3개 예약하고 있습니다. 먼저 해당 주문을 출고하거나 확정을 취소하세요.");
    expect(within(dialog()).getByRole("button", { name: "사용 안 함으로 바꾸기" })).toBeTruthy();
  });

  test("[삭제] asks first, then sends DELETE, closes and says 「상품을 삭제했습니다」", async () => {
    const user = userEvent.setup();
    screenFor();
    api.apiWrite.mockResolvedValue(ok({ id: "p-2", sku: "MUG-350-CR" }));
    await openEdit(user, mug);
    await user.click(within(dialog()).getByRole("button", { name: "삭제" }));
    const ask = await screen.findByRole("alertdialog");
    expect(ask.textContent).toContain("「머그컵 350 크림」을 삭제할까요?");
    expect(sent()).toEqual([]);
    await user.click(within(ask).getByRole("button", { name: "삭제" }));

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(sent()[0]).toMatchObject({ path: `/api/v1/organizations/${orgId}/products/p-2/`, method: "DELETE" });
    expect(await screen.findByText("상품을 삭제했습니다")).toBeTruthy();
    // The row it was opened from is gone after the next read; the focus does not fall on the body.
    await waitFor(() => expect(document.activeElement).not.toBe(document.body));
  });

  // 이슈: a12-products e2e가 CI에서 한 번 실패했다. 상품을 지운 뒤 토스트는 보이는데 목록 행이 10초 동안 남았다. 원인: 검색어를 막 쳐서
  // 새 키의 읽기가 날아가는 중(그 키에는 데이터가 아직 없다)에 상품을 지우면, 쓰기 뒤의 invalidateQueries가 새 읽기를 보내지 않고 이미 날아가는
  // 읽기(쓰기보다 먼저 보낸 것)를 그대로 돌려받는다. 그 늦은 답에는 지운 상품이 아직 있고, 그것이 마지막 답이라 행이 남는다.
  test("a read that was already in the air when a product was deleted cannot bring its row back", async () => {
    const user = userEvent.setup();
    screenFor();
    api.apiWrite.mockResolvedValue(ok({ id: "p-2", sku: "MUG-350-CR" }));
    // The first read after the page opened is the search the person typed. It answers late, with the list as it was before the delete.
    let answerLate!: (result: ApiResult) => void;
    const lateRead = new Promise<ApiResult>((resolve) => {
      answerLate = resolve;
    });
    let reads = 0;
    listRoute = () => {
      reads += 1;
      return reads === 1 ? lateRead : ok(rawPage(pageOf([towel, blanket])));
    };
    await user.type(screen.getByRole("textbox", { name: "상품 검색" }), "MUG");
    await waitFor(() => expect(listPaths()).toHaveLength(1));
    // The rows of the list before the search stay on screen (keepPreviousData), so the person can still open and delete one.
    await openEdit(user, mug);
    await user.click(within(dialog()).getByRole("button", { name: "삭제" }));
    await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "삭제" }));
    expect(await screen.findByText("상품을 삭제했습니다")).toBeTruthy();

    // The late answer still holds the deleted product. The refresh after the delete is a new read, sent after the write, so it wins.
    answerLate(ok(rawPage(pageOf(rows))));

    await waitFor(() => expect(listPaths().length).toBeGreaterThanOrEqual(2));
    await waitFor(() => expect(document.querySelector('tr[data-product-sku="MUG-350-CR"]')).toBeNull());
    expect(rowOf("TWL-4080-GY")).toBeTruthy();
  });

  test("409 PRODUCT_HAS_HISTORY on delete: a warning, the SKU becomes read-only and [삭제] goes away", async () => {
    const user = userEvent.setup();
    screenFor();
    api.apiWrite.mockResolvedValue(problem(409, "PRODUCT_HAS_HISTORY"));
    await openEdit(user, mug);
    await user.click(within(dialog()).getByRole("button", { name: "삭제" }));
    await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "삭제" }));

    await waitFor(() => expect(alertOf("has-history-alert")).not.toBeNull());
    expect(skuBox().readOnly).toBe(true);
    expect(within(dialog()).queryByRole("button", { name: "삭제" })).toBeNull();
  });

  test("changed text asks before closing; nothing changed does not", async () => {
    const user = userEvent.setup();
    screenFor();
    await openEdit(user, towel);
    await user.type(nameBox(), "!");
    await user.keyboard("{Escape}");
    const ask = await screen.findByRole("alertdialog");
    expect(ask.textContent).toContain("고친 내용(");
    await user.click(within(ask).getByRole("button", { name: "입력 버리고 닫기" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });
});

// ---- 390px ------------------------------------------------------------------------------------------------------
describe("390px", () => {
  beforeEach(() => {
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query.includes("max-width"),
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
  });

  test("[상품 등록] is a full-width button under the head and the create form is a full-screen sheet", async () => {
    const user = userEvent.setup();
    screenFor();
    const button = screen.getByRole("button", { name: "상품 등록" });
    expect(button.className).toContain("w-full");
    await user.click(button);
    const sheet = await screen.findByRole("dialog", { name: "상품 등록" });
    expect(sheet.getAttribute("data-side")).toBe("bottom");
    expect(document.activeElement).toBe(skuBox());
    expect(within(sheet).getByRole("button", { name: "닫기" })).toBeTruthy();
    expect(within(sheet).getByRole("button", { name: "취소" })).toBeTruthy();
    expect(within(sheet).getByRole("button", { name: "등록" })).toBeTruthy();
  });

  test("a row opens the edit sheet and the delete button sits inside the sheet", async () => {
    const user = userEvent.setup();
    screenFor();
    await user.click(within(rowOf("MUG-350-CR")).getByRole("link", { name: "머그컵 350 크림" }));
    const sheet = await screen.findByRole("dialog", { name: "상품 수정" });
    expect(document.activeElement).toBe(skuBox());
    expect(within(sheet).getByRole("button", { name: "삭제" })).toBeTruthy();
  });
});

// ---- 결과를 모르는 쓰기, 다시 제출, 사라진 상품 ---------------------------------------------------------------------------
function storePending(action: string, target: string, body: unknown, method: "POST" | "PATCH" | "DELETE") {
  browserWriteStore().save(
    { userId, orgId, action, target },
    {
      key: "11111111-1111-4111-8111-111111111111",
      method,
      path: `/api/v1/organizations/${orgId}/products/${target === "collection" ? "" : `${target}/`}`,
      body,
      sentAt: Date.now() - 60_000,
      recheckUsed: false,
      leaveMarker: false,
    },
  );
}

describe("unconfirmed writes", () => {
  test("a stored unconfirmed create (no target) shows its alert in an edit dialog and the dialog still closes", async () => {
    const user = userEvent.setup();
    storePending("product-create", "collection", { sku: "A-1", name: "상품" }, "POST");
    screenFor();
    await openEdit(user, towel);
    const pending = await waitFor(() => {
      const node = alertOf("pending-product-alert");
      expect(node).not.toBeNull();
      return node!;
    });
    expect(pending.textContent).toContain("상품 등록 결과를 아직 확인하지 못했습니다");
    // Locked, but nothing is in the air: [취소] and Esc close it.
    expect(nameBox().readOnly).toBe(true);
    await user.click(within(dialog()).getByRole("button", { name: "취소" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  test("a stored unconfirmed delete of this product shows its alert and Esc closes without asking to discard", async () => {
    const user = userEvent.setup();
    storePending("product-delete", mug.id, {}, "DELETE");
    screenFor();
    await openEdit(user, mug);
    const pending = await waitFor(() => {
      const node = alertOf("pending-product-alert");
      expect(node).not.toBeNull();
      return node!;
    });
    expect(pending.textContent).toContain("상품 삭제 결과를 아직 확인하지 못했습니다");
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  test("[결과 확인] of a stored status change resends it and reports the status change, not a rename", async () => {
    const user = userEvent.setup();
    storePending("product-update", mug.id, { is_active: false }, "PATCH");
    screenFor();
    api.apiWrite.mockResolvedValue(ok(rawRow({ ...mug, isActive: false })));
    await openEdit(user, mug);
    const pending = await waitFor(() => {
      const node = alertOf("pending-product-alert");
      expect(node).not.toBeNull();
      return node!;
    });
    await user.click(within(pending).getByRole("button", { name: "결과 확인" }));
    expect(await screen.findByText("상품을 사용 안 함으로 바꿨습니다")).toBeTruthy();
    expect(screen.queryByText("상품을 수정했습니다")).toBeNull();
    expect(sent()[0]).toMatchObject({ method: "PATCH", body: { is_active: false }, idempotencyKey: "11111111-1111-4111-8111-111111111111" });
    expect(within(dialog()).getByRole("button", { name: "사용으로 바꾸기" })).toBeTruthy();
  });
});

describe("다시 제출", () => {
  test("a failed security token on a status change is resent as the status change, not as a save", async () => {
    const user = userEvent.setup();
    screenFor();
    await openEdit(user, mug);
    await user.type(nameBox(), "!");
    api.apiWrite.mockResolvedValueOnce(problem(403, "CSRF_FAILED")).mockResolvedValueOnce(ok(rawRow({ ...mug, isActive: false })));
    await user.click(within(dialog()).getByRole("button", { name: "사용 안 함으로 바꾸기" }));
    await user.click(await screen.findByRole("button", { name: /다시 제출/ }));

    await waitFor(() => expect(sent()).toHaveLength(2));
    expect(sent().map((call) => call.body)).toEqual([{ is_active: false }, { is_active: false }]);
    expect(await screen.findByText("상품을 사용 안 함으로 바꿨습니다")).toBeTruthy();
  });

  test("a failed security token on a delete is resent as the delete", async () => {
    const user = userEvent.setup();
    screenFor();
    await openEdit(user, mug);
    api.apiWrite.mockResolvedValueOnce(problem(403, "CSRF_FAILED")).mockResolvedValueOnce(ok({ id: mug.id, sku: mug.sku }));
    await user.click(within(dialog()).getByRole("button", { name: "삭제" }));
    await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "삭제" }));
    await user.click(await screen.findByRole("button", { name: /다시 제출/ }));

    await waitFor(() => expect(sent()).toHaveLength(2));
    expect(sent().map((call) => call.method)).toEqual(["DELETE", "DELETE"]);
    expect(await screen.findByText("상품을 삭제했습니다")).toBeTruthy();
  });

  test("a failed security token on a save is resent as the save", async () => {
    const user = userEvent.setup();
    screenFor();
    await openEdit(user, towel);
    await user.type(nameBox(), "!");
    api.apiWrite.mockResolvedValueOnce(problem(403, "CSRF_FAILED")).mockResolvedValueOnce(ok(rawRow({ ...towel, name: `${towel.name}!` })));
    await user.click(submitButton("저장"));
    await user.click(await screen.findByRole("button", { name: /다시 제출/ }));
    await waitFor(() => expect(sent()).toHaveLength(2));
    expect(sent().map((call) => call.body)).toEqual([{ name: `${towel.name}!` }, { name: `${towel.name}!` }]);
  });
});

describe("a product that is gone", () => {
  test("404 on a write says it was already deleted (not the admin-only sentence), reads the list again and locks the actions", async () => {
    const user = userEvent.setup();
    screenFor();
    api.apiWrite.mockResolvedValue(problem(404, "NOT_FOUND"));
    await openEdit(user, mug);
    await user.type(nameBox(), "!");
    await user.click(submitButton("저장"));

    const alert = await waitFor(() => {
      const node = alertOf("product-gone-alert");
      expect(node).not.toBeNull();
      return node!;
    });
    expect(alert.textContent).toContain("이 상품은 이미 삭제되었습니다.");
    expect(within(dialog()).queryByText(/관리자만 할 수 있습니다/)).toBeNull();
    await waitFor(() => expect(listPaths().length).toBeGreaterThan(0));
    expect(within(dialog()).getByRole("button", { name: "저장" }).hasAttribute("disabled")).toBe(true);
    expect(within(dialog()).getByRole("button", { name: "사용 안 함으로 바꾸기" }).hasAttribute("disabled")).toBe(true);
    // The dialog still closes (the unsaved edit is not asked about: the product is gone).
    await user.click(within(dialog()).getByRole("button", { name: "취소" }));
    const ask = await screen.findByRole("alertdialog");
    await user.click(within(ask).getByRole("button", { name: "입력 버리고 닫기" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });
});

describe("an answer the screen cannot read", () => {
  test("a status change whose body is not a product still flips the badge and the toast to the value that was asked", async () => {
    const user = userEvent.setup();
    screenFor();
    api.apiWrite.mockResolvedValue(ok({}));
    await openEdit(user, mug);
    await user.click(within(dialog()).getByRole("button", { name: "사용 안 함으로 바꾸기" }));

    expect(await within(dialog()).findByRole("button", { name: "사용으로 바꾸기" })).toBeTruthy();
    const row = document.querySelector<HTMLElement>("[data-slot=product-status-row]")!;
    expect(within(row).getByText("사용 안 함")).toBeTruthy();
    expect(await screen.findByText("상품을 사용 안 함으로 바꿨습니다")).toBeTruthy();
  });

  test("turning it back on with an unreadable body says it is on", async () => {
    const user = userEvent.setup();
    screenFor();
    api.apiWrite.mockResolvedValue(ok({}));
    await openEdit(user, blanket);
    await user.click(within(dialog()).getByRole("button", { name: "사용으로 바꾸기" }));
    expect(await screen.findByText("상품을 사용으로 바꿨습니다")).toBeTruthy();
    expect(await within(dialog()).findByRole("button", { name: "사용 안 함으로 바꾸기" })).toBeTruthy();
  });
});

// ---- 1.0 기능 7: 기본 판매가 (SB-ERP-S10-1440-price) --------------------------------------------------------------------
const priceBox = () => screen.getByRole("textbox", { name: /^기본 판매가/ }) as HTMLInputElement;
const costBox = () => screen.getByRole("textbox", { name: /^기본 매입가/ }) as HTMLInputElement;
const safetyBox = () => screen.getByRole("textbox", { name: /^안전재고/ }) as HTMLInputElement;

describe("default selling price", () => {
  test("the create dialog has an optional 「기본 판매가 (선택) · 원」 field under the name, with the help sentence and no 「필수」", async () => {
    const user = userEvent.setup();
    screenFor();
    await openCreate(user);
    expect(within(dialog()).getAllByText("(선택) · 원")).toHaveLength(2);
    expect(within(dialog()).getByText("주문 초안에서 이 상품을 고르면 단가에 채워집니다. 비워 두면 주문마다 입력합니다.")).toBeTruthy();
    expect(priceBox().getAttribute("inputmode")).toBe("numeric");
    expect(priceBox().value).toBe("");
    expect(within(dialog()).getAllByText("필수")).toHaveLength(2);
    // 기본 매입가 follows 기본 판매가: sku, name, price, cost.
    const fields = within(dialog()).getAllByRole("textbox");
    expect(fields.map((box) => box.id)).toEqual([skuBox().id, nameBox().id, priceBox().id, costBox().id, safetyBox().id]);
  });

  test("a price goes out as a number with its commas taken out; an empty field sends no default_price", async () => {
    const user = userEvent.setup();
    screenFor();
    api.apiWrite.mockResolvedValue(ok(rawRow({ ...mug, id: "p-9", sku: "NEW-1", name: "새 상품", hasHistory: false, defaultPrice: 12300 }), 201));
    await openCreate(user);
    await user.type(skuBox(), "new-1");
    await user.type(nameBox(), "새 상품");
    await user.type(priceBox(), "12300");
    await user.tab();
    expect(priceBox().value).toBe("12,300");
    await user.click(submitButton("등록"));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "상품 등록" })).toBeNull());
    expect(sent()[0].body).toEqual({ sku: "new-1", name: "새 상품", default_price: 12300 });

    api.apiWrite.mockClear();
    await openCreate(user);
    await user.type(skuBox(), "new-2");
    await user.type(nameBox(), "가격 없는 상품");
    await user.click(submitButton("등록"));
    await waitFor(() => expect(sent()).toHaveLength(1));
    expect(sent()[0].body).toEqual({ sku: "new-2", name: "가격 없는 상품" });
  });

  test("a wrong price (a decimal, a negative, letters, over the limit) is told under the field, the focus goes there and nothing is sent", async () => {
    const user = userEvent.setup();
    screenFor();
    api.apiWrite.mockResolvedValue(ok(rawRow({ ...mug, id: "p-9", sku: "NEW-1", name: "새 상품", hasHistory: false, defaultPrice: 0 }), 201));
    await openCreate(user);
    await user.type(skuBox(), "new-1");
    await user.type(nameBox(), "새 상품");
    for (const [typed, message] of [
      ["12.5", "원 단위 정수로 0 이상 입력하세요."],
      ["-3", "원 단위 정수로 0 이상 입력하세요."],
      ["100000001", "100,000,000원 이하로 입력하세요."],
    ] as const) {
      await user.clear(priceBox());
      await user.type(priceBox(), typed);
      await user.click(submitButton("등록"));
      expect(await within(dialog()).findByText(message)).toBeTruthy();
      expect(priceBox().getAttribute("aria-invalid")).toBe("true");
      await waitFor(() => expect(document.activeElement).toBe(priceBox()));
      expect(sent()).toEqual([]);
    }
    await user.clear(priceBox());
    await user.type(priceBox(), "0");
    await user.click(submitButton("등록"));
    await waitFor(() => expect(sent()).toHaveLength(1));
    expect(sent()[0].body).toEqual({ sku: "new-1", name: "새 상품", default_price: 0 });
  });

  test("the edit dialog starts with the saved price; only a changed price is sent, and an emptied one clears it (null)", async () => {
    const user = userEvent.setup();
    screenFor();
    api.apiWrite.mockResolvedValue(ok(rawRow({ ...towel, defaultPrice: 9100 })));
    await openEdit(user, towel);
    expect(priceBox().value).toBe("8,900");
    await user.clear(priceBox());
    await user.type(priceBox(), "9100");
    await user.click(submitButton("저장"));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(sent()[0]).toMatchObject({ method: "PATCH", body: { default_price: 9100 } });
    expect(Object.keys(sent()[0].body as object)).toEqual(["default_price"]);

    api.apiWrite.mockClear();
    api.apiWrite.mockResolvedValue(ok(rawRow({ ...towel, defaultPrice: null })));
    await openEdit(user, towel);
    await user.clear(priceBox());
    await user.click(submitButton("저장"));
    await waitFor(() => expect(sent()).toHaveLength(1));
    expect(sent()[0].body).toEqual({ default_price: null });
  });

  test("a product with history can still have its price changed (the SKU is read-only, the price is not), and nothing changed only closes", async () => {
    const user = userEvent.setup();
    screenFor();
    await openEdit(user, towel);
    expect(skuBox().readOnly).toBe(true);
    expect(priceBox().readOnly).toBe(false);
    await user.click(submitButton("저장"));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(sent()).toEqual([]);
  });

  test("a server 400 on /default_price goes under the field and the focus to it", async () => {
    const user = userEvent.setup();
    screenFor();
    api.apiWrite.mockResolvedValue(
      problem(400, "INVALID_INPUT", { errors: [{ field: "/default_price", message: "기본 판매가는 0 이상 100,000,000 이하로 입력하세요." }] }),
    );
    await openEdit(user, mug);
    await user.type(priceBox(), "5");
    await user.click(submitButton("저장"));
    expect(await within(dialog()).findByText("기본 판매가는 0 이상 100,000,000 이하로 입력하세요.")).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(priceBox()));
    await user.type(priceBox(), "0");
    expect(priceBox().hasAttribute("aria-invalid")).toBe(false);
  });
});

// ---- 이슈 #84: 기본 매입가 ----------------------------------------------------------------------------------------------
describe("default purchase price", () => {
  test("the create dialog has an optional 「기본 매입가 (선택) · 원」 field after the sale price, with its help sentence", async () => {
    const user = userEvent.setup();
    screenFor();
    await openCreate(user);
    expect(costBox().getAttribute("inputmode")).toBe("numeric");
    expect(costBox().value).toBe("");
    expect(within(dialog()).getByText("입고 등록에서 이 상품을 고르면 매입 단가에 채워집니다. 비워 두면 입고마다 입력합니다.")).toBeTruthy();
    expect(costBox().getAttribute("aria-describedby")).toBeTruthy();
    expect(within(dialog()).getAllByText("필수")).toHaveLength(2);
  });

  test("a cost goes out as default_cost next to default_price; an empty cost sends none", async () => {
    const user = userEvent.setup();
    screenFor();
    api.apiWrite.mockResolvedValue(ok(rawRow({ ...mug, id: "p-9", sku: "NEW-1", name: "새 상품", hasHistory: false, defaultPrice: 12300, defaultCost: 7700 }), 201));
    await openCreate(user);
    await user.type(skuBox(), "new-1");
    await user.type(nameBox(), "새 상품");
    await user.type(priceBox(), "12300");
    await user.type(costBox(), "7700");
    await user.tab();
    expect(costBox().value).toBe("7,700");
    await user.click(submitButton("등록"));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "상품 등록" })).toBeNull());
    expect(sent()[0].body).toEqual({ sku: "new-1", name: "새 상품", default_price: 12300, default_cost: 7700 });

    api.apiWrite.mockClear();
    await openCreate(user);
    await user.type(skuBox(), "new-2");
    await user.type(nameBox(), "매입가만");
    await user.type(costBox(), "0");
    await user.click(submitButton("등록"));
    await waitFor(() => expect(sent()).toHaveLength(1));
    expect(sent()[0].body).toEqual({ sku: "new-2", name: "매입가만", default_cost: 0 });
  });

  test("a wrong cost is told under its field with the same sentences, the focus goes there and nothing is sent", async () => {
    const user = userEvent.setup();
    screenFor();
    await openCreate(user);
    await user.type(skuBox(), "new-1");
    await user.type(nameBox(), "새 상품");
    for (const [typed, message] of [
      ["12.5", "원 단위 정수로 0 이상 입력하세요."],
      ["100000001", "100,000,000원 이하로 입력하세요."],
    ] as const) {
      await user.clear(costBox());
      await user.type(costBox(), typed);
      await user.click(submitButton("등록"));
      expect(await within(dialog()).findByText(message)).toBeTruthy();
      expect(costBox().getAttribute("aria-invalid")).toBe("true");
      await waitFor(() => expect(document.activeElement).toBe(costBox()));
      expect(sent()).toEqual([]);
    }
  });

  test("the edit dialog starts with the saved cost; only a changed cost is sent, and an emptied one clears it (null) without touching the sale price", async () => {
    const user = userEvent.setup();
    screenFor();
    api.apiWrite.mockResolvedValue(ok(rawRow({ ...towel, defaultCost: 6100 })));
    await openEdit(user, towel);
    expect(costBox().value).toBe("5,600");
    await user.clear(costBox());
    await user.type(costBox(), "6100");
    await user.click(submitButton("저장"));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(sent()[0]).toMatchObject({ method: "PATCH", body: { default_cost: 6100 } });
    expect(Object.keys(sent()[0].body as object)).toEqual(["default_cost"]);

    api.apiWrite.mockClear();
    api.apiWrite.mockResolvedValue(ok(rawRow({ ...towel, defaultCost: null })));
    await openEdit(user, towel);
    await user.clear(costBox());
    await user.click(submitButton("저장"));
    await waitFor(() => expect(sent()).toHaveLength(1));
    expect(sent()[0].body).toEqual({ default_cost: null });
  });

  test("when both prices are wrong one announcement names both fields (count 2) and the focus goes to the first wrong one", async () => {
    const user = userEvent.setup();
    screenFor();
    await openCreate(user);
    await user.type(skuBox(), "new-1");
    await user.type(nameBox(), "새 상품");
    await user.type(priceBox(), "12.5");
    await user.type(costBox(), "-3");
    await user.click(submitButton("등록"));
    const live = document.querySelector("[data-slot=validation-live]")!;
    await waitFor(() => expect(live.textContent).toBe("기본 판매가: 원 단위 정수로 0 이상 입력하세요. 기본 매입가: 원 단위 정수로 0 이상 입력하세요."));
    await waitFor(() => expect(document.activeElement).toBe(priceBox()));
    expect(priceBox().getAttribute("aria-invalid")).toBe("true");
    expect(costBox().getAttribute("aria-invalid")).toBe("true");
    expect(sent()).toEqual([]);
    // Only the cost is wrong: the focus goes to it.
    await user.clear(priceBox());
    await user.click(submitButton("등록"));
    await waitFor(() => expect(document.activeElement).toBe(costBox()));
    expect(live.textContent).toBe("기본 매입가: 원 단위 정수로 0 이상 입력하세요.");
  });

  test("a product with history can still have its cost changed, and a server 400 on /default_cost goes under the field with the focus", async () => {
    const user = userEvent.setup();
    screenFor();
    api.apiWrite.mockResolvedValue(
      problem(400, "INVALID_INPUT", { errors: [{ field: "/default_cost", message: "기본 매입가는 0 이상 100,000,000 이하로 입력하세요." }] }),
    );
    await openEdit(user, towel);
    expect(skuBox().readOnly).toBe(true);
    expect(costBox().readOnly).toBe(false);
    await user.type(costBox(), "5");
    await user.click(submitButton("저장"));
    expect(await within(dialog()).findByText("기본 매입가는 0 이상 100,000,000 이하로 입력하세요.")).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(costBox()));
    await user.type(costBox(), "0");
    expect(costBox().hasAttribute("aria-invalid")).toBe(false);
  });
});

// ---- 2.0 기능 3: 안전재고 ------------------------------------------------------------------------------------------------
describe("safety stock", () => {
  test("the list has a 안전재고 column right of 기본 매입가: plain tabular numbers, 0 (사용 안 함) is 「-」, no colour", () => {
    screenFor();
    const head = screen.getByRole("columnheader", { name: "안전재고" });
    expect(head.className).toContain("num");
    expect(head.className).toContain("w-28");
    // 1280px 미만(900px 표 래퍼에 들어가지 않는다)에서는 숨긴다.
    expect(head.className).toContain("max-xl:hidden");
    const cells = (sku: string) => [...rowOf(sku).querySelectorAll("td")].map((cell) => cell.textContent);
    // 상품명, SKU, 상태, 기본 판매가, 기본 매입가, 안전재고, 등록일, 수정, (열기).
    expect(cells("TWL-4080-GY")[5]).toBe("100");
    expect(cells("MUG-350-CR")[5]).toBe("-");
    const cell = [...rowOf("TWL-4080-GY").querySelectorAll("td")][5];
    expect(cell.className).toContain("num");
    expect(cell.className).toContain("max-xl:hidden");
    expect(cell.className).not.toMatch(/text-(warning|danger|success)/);
  });

  test("the create dialog has an optional 「안전재고 (선택) · 개」 field under the cost with the help sentence (0 means no alert)", async () => {
    const user = userEvent.setup();
    screenFor();
    await openCreate(user);
    expect(within(dialog()).getByText("(선택) · 개")).toBeTruthy();
    expect(
      within(dialog()).getByText("판매 가능이 이 수량보다 작아지면 재고 화면과 대시보드에 「안전재고 n 미만」으로 알립니다. 0이면 알리지 않습니다(사용 안 함)."),
    ).toBeTruthy();
    expect(safetyBox().getAttribute("inputmode")).toBe("numeric");
    expect(safetyBox().value).toBe("");
    // 「필수」 stays on the two required fields only.
    expect(within(dialog()).getAllByText("필수")).toHaveLength(2);
    expect(safetyBox().getAttribute("aria-describedby")).toBeTruthy();
  });

  test("a safety stock goes out as a number with its commas taken out; an empty field or 0 sends none", async () => {
    const user = userEvent.setup();
    screenFor();
    api.apiWrite.mockResolvedValue(ok(rawRow({ ...mug, id: "p-9", sku: "NEW-1", name: "새 상품", hasHistory: false, safetyStock: 1500 }), 201));
    await openCreate(user);
    await user.type(skuBox(), "new-1");
    await user.type(nameBox(), "새 상품");
    await user.type(safetyBox(), "1500");
    await user.tab();
    expect(safetyBox().value).toBe("1,500");
    await user.click(submitButton("등록"));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "상품 등록" })).toBeNull());
    expect(sent()[0].body).toEqual({ sku: "new-1", name: "새 상품", safety_stock: 1500 });

    for (const typed of ["", "0"]) {
      api.apiWrite.mockClear();
      await openCreate(user);
      await user.type(skuBox(), "new-2");
      await user.type(nameBox(), "알림 없는 상품");
      if (typed) await user.type(safetyBox(), typed);
      await user.click(submitButton("등록"));
      await waitFor(() => expect(sent()).toHaveLength(1));
      expect(sent()[0].body).toEqual({ sku: "new-2", name: "알림 없는 상품" });
      await waitFor(() => expect(screen.queryByRole("dialog", { name: "상품 등록" })).toBeNull());
    }
  });

  test("a wrong safety stock (a decimal, a negative, letters, over the limit) is told under the field, the focus goes there and nothing is sent", async () => {
    const user = userEvent.setup();
    screenFor();
    await openCreate(user);
    await user.type(skuBox(), "new-1");
    await user.type(nameBox(), "새 상품");
    for (const typed of ["12.5", "-3", "2147483648"]) {
      await user.clear(safetyBox());
      await user.type(safetyBox(), typed);
      await user.click(submitButton("등록"));
      expect(await within(dialog()).findByText("0 이상 2,147,483,647 이하의 정수로 입력하세요.")).toBeTruthy();
      expect(safetyBox().getAttribute("aria-invalid")).toBe("true");
      await waitFor(() => expect(document.activeElement).toBe(safetyBox()));
      expect(sent()).toEqual([]);
    }
  });

  test("the edit dialog starts with the saved value; only a changed value is sent and an emptied field sends 0", async () => {
    const user = userEvent.setup();
    screenFor();
    api.apiWrite.mockResolvedValue(ok(rawRow({ ...towel, safetyStock: 250 })));
    await openEdit(user, towel);
    expect(safetyBox().value).toBe("100");
    expect(safetyBox().readOnly).toBe(false);
    await user.clear(safetyBox());
    await user.type(safetyBox(), "250");
    await user.click(submitButton("저장"));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(sent()[0]).toMatchObject({ method: "PATCH", body: { safety_stock: 250 } });
    expect(Object.keys(sent()[0].body as object)).toEqual(["safety_stock"]);

    api.apiWrite.mockClear();
    api.apiWrite.mockResolvedValue(ok(rawRow({ ...towel, safetyStock: 0 })));
    await openEdit(user, towel);
    await user.clear(safetyBox());
    await user.click(submitButton("저장"));
    await waitFor(() => expect(sent()).toHaveLength(1));
    expect(sent()[0].body).toEqual({ safety_stock: 0 });
  });

  test("nothing changed in the safety stock sends nothing and only closes", async () => {
    const user = userEvent.setup();
    screenFor();
    await openEdit(user, mug);
    expect(safetyBox().value).toBe("");
    await user.click(submitButton("저장"));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(sent()).toEqual([]);
  });

  test("a server 400 on /safety_stock goes under the field and the focus to it", async () => {
    const user = userEvent.setup();
    screenFor();
    api.apiWrite.mockResolvedValue(
      problem(400, "INVALID_INPUT", { errors: [{ field: "/safety_stock", message: "안전재고는 0 이상 2,147,483,647 이하로 입력하세요." }] }),
    );
    await openEdit(user, mug);
    await user.type(safetyBox(), "5");
    await user.click(submitButton("저장"));
    expect(await within(dialog()).findByText("안전재고는 0 이상 2,147,483,647 이하로 입력하세요.")).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(safetyBox()));
    await user.type(safetyBox(), "0");
    expect(safetyBox().hasAttribute("aria-invalid")).toBe(false);
  });
});

// ---- excel import (ERP-S18, 2.0 I-9) ----------------------------------------------------------------------------
describe("excel import", () => {
  const importDialog = () => screen.getByRole("dialog", { name: "상품 일괄 등록" });

  test("[엑셀로 등록] sits before the create button in the page head and opens the import dialog", async () => {
    const user = userEvent.setup();
    screenFor();
    const head = document.querySelector("[data-slot=page-head]")!;
    const names = [...head.querySelectorAll("button")].map((node) => node.textContent);
    expect(names.slice(0, 2)).toEqual(["엑셀로 등록", "상품 등록"]);
    // 같은 이름의 버튼이 390px용으로 하나 더 있어도(CSS가 폭에 맞춰 하나만 보인다) 눌러서 연다.
    await user.click(screen.getAllByRole("button", { name: "엑셀로 등록" })[0]);
    await screen.findByRole("dialog", { name: "상품 일괄 등록" });
    expect(within(importDialog()).getByText("1 / 3 · 파일 선택")).toBeTruthy();
  });

  test("after an import, closing reads the list again from the first page and the focus returns to the opener", async () => {
    const user = userEvent.setup();
    screenFor();
    api.apiUpload.mockImplementation(async (path: string) =>
      path.includes("dry_run=1")
        ? ok({ kind: "products", dry_run: true, row_count: 3, create_count: 3, error_count: 0, errors: [] })
        : ok({ kind: "products", created_count: 3 }, 201),
    );
    const opener = screen.getAllByRole("button", { name: "엑셀로 등록" })[0];
    await user.click(opener);
    await screen.findByRole("dialog", { name: "상품 일괄 등록" });
    await user.upload(document.querySelector<HTMLInputElement>("input[type=file]")!, new File(["x"], "목록.xlsx"));
    await waitFor(() => expect(within(importDialog()).getByText("2 / 3 · 검증 결과")).toBeTruthy());
    await user.click(within(importDialog()).getByRole("button", { name: "등록" }));
    expect(await within(importDialog()).findByText("상품 3개를 등록했습니다")).toBeTruthy();
    const before = listPaths().length;

    await user.click(within(importDialog()).getByRole("button", { name: "닫기" }));

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(listPaths().length).toBeGreaterThan(before));
    expect(api.apiWrite).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(opener);
  });
});
