import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

const api = vi.hoisted(() => ({ apiFetch: vi.fn(), apiWrite: vi.fn() }));
vi.mock("@/lib/api", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/api")>()), ...api }));

import { ShellContext } from "@/components/app-shell/shell-context";
import { ToastProvider } from "@/components/ui/toast";
import type { ApiResult } from "@/lib/api";
import { supplierListSchema } from "@/lib/purchasing";
import type { SupplierRow, Page } from "@/lib/erp";
import { parseListQuery } from "@/lib/list-query";
import { AuthRequiredContext, QueryProvider } from "@/lib/query";
import { watchShake } from "../../tests/shake-watch";
import { SuppliersScreen, type SuppliersInitialRead } from "./suppliers-screen";

const orgId = "org-1";
const userId = "user-1";

// ---- fixtures ---------------------------------------------------------------------------------------------------
const haeden: SupplierRow = { id: "c-1", name: "해든유통(가상)", contactName: "정민준", contactMemo: "평일 오전 전화, 세금계산서는 월말에 발행", isActive: true, createdAt: "2026-12-09T01:00:00Z" };
const cheongsol: SupplierRow = { id: "c-2", name: "청솔리빙(가상)", contactName: "백지후", contactMemo: "", isActive: true, createdAt: "2026-12-08T01:00:00Z" };
const woorijib: SupplierRow = { id: "c-3", name: "우리집 인테리어(가상)", contactName: "권하윤", contactMemo: "거래 중단 문의 시 대표에게 전달", isActive: false, createdAt: "2026-12-07T01:00:00Z" };
const rows = [haeden, cheongsol, woorijib];

const pageOf = (results: SupplierRow[], count = results.length): Page<SupplierRow> => ({ count, nextCursor: null, previousCursor: null, results });
const rawRow = (row: SupplierRow) => ({
  id: row.id, name: row.name, contact_name: row.contactName, contact_memo: row.contactMemo, is_active: row.isActive, created_at: row.createdAt,
});
const rawPage = (page: Page<SupplierRow>) => ({ count: page.count, next_cursor: page.nextCursor, previous_cursor: page.previousCursor, results: page.results.map(rawRow) });

const ok = (data: unknown, status = 200): ApiResult => ({ kind: "success", status, data }) as ApiResult;
function problem(status: number, code: string, extra: Record<string, unknown> = {}): ApiResult {
  return { kind: "problem", problem: { status, code, requestId: "req-1", ...extra } } as ApiResult;
}
const lost: ApiResult = { kind: "unavailable" };

const at = Date.UTC(2026, 11, 10, 0, 30, 0);
const initialOk = (page = pageOf(rows)): SuppliersInitialRead => ({ at, page, failure: null });

// ---- harness ----------------------------------------------------------------------------------------------------
let listRoute: (path: string) => ApiResult | Promise<ApiResult>;

function listPaths() {
  return api.apiFetch.mock.calls.map(([path]) => String(path)).filter((path) => path.includes("/suppliers/"));
}
function sent() {
  return api.apiWrite.mock.calls.map(([path, options]) => ({ path: String(path), ...(options as { body: unknown; idempotencyKey: string; method?: string }) }));
}

function screenFor({ initial = initialOk(), search = "", role = "WAREHOUSE" }: { initial?: SuppliersInitialRead; search?: string; role?: "ADMIN" | "SALES" | "WAREHOUSE" } = {}) {
  window.history.replaceState(null, "", `/o/${orgId}/suppliers${search}`);
  const initialState = parseListQuery(supplierListSchema, Object.fromEntries(new URLSearchParams(search)));
  const shell = { organization: { id: orgId, name: "한빛리빙(가상)", role }, canSwitch: false, userId, displayName: "김서연" };
  return render(
    <AuthRequiredContext.Provider value={() => {}}>
      <ShellContext.Provider value={shell}>
        <QueryProvider userId={userId} orgId={orgId}>
          <ToastProvider>
            <SuppliersScreen initialState={initialState} initial={initial} />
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
  listRoute = () => ok(rawPage(pageOf(rows)));
  api.apiFetch.mockImplementation(async (path: string) => (path.includes("/suppliers/") ? listRoute(path) : problem(404, "NOT_FOUND")));
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const rowOf = (name: string) => document.querySelector<HTMLElement>(`tr[data-supplier-name="${name}"]`)!;
const dialog = () => screen.getByRole("dialog", { name: /공급처 (등록|수정)/ });
const nameBox = () => screen.getByRole("textbox", { name: /^이름/ }) as HTMLInputElement;
const contactBox = () => screen.getByRole("textbox", { name: /^담당자/ }) as HTMLInputElement;
const memoBox = () => screen.getByRole("textbox", { name: /^연락처 메모/ }) as HTMLInputElement;
const submitButton = (name: string) => within(dialog()).getByRole("button", { name });
const alertOf = (slot: string) => document.querySelector<HTMLElement>(`[data-slot=${slot}]`);

async function openCreate(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("button", { name: "공급처 등록" }));
  await screen.findByRole("dialog", { name: "공급처 등록" });
}

async function openEdit(user: ReturnType<typeof userEvent.setup>, supplier: SupplierRow) {
  await user.click(within(rowOf(supplier.name)).getByRole("link", { name: supplier.name }));
  await screen.findByRole("dialog", { name: "공급처 수정" });
}

// ---- list -------------------------------------------------------------------------------------------------------
describe("list", () => {
  test("the rows the server sent are drawn and nothing is read on mount", async () => {
    screenFor();
    await act(async () => {});
    expect(listPaths()).toEqual([]);
    expect(screen.getByRole("heading", { level: 1, name: "공급처" })).toBeTruthy();
    const row = rowOf("해든유통(가상)");
    expect(within(row).getByRole("link", { name: "해든유통(가상)" })).toBeTruthy();
    expect(within(row).getByText("정민준")).toBeTruthy();
    expect(within(row).getByText("평일 오전 전화, 세금계산서는 월말에 발행")).toBeTruthy();
    expect(within(row).getByText("사용")).toBeTruthy();
    expect(within(row).getByRole("button", { name: "해든유통(가상) 수정" })).toBeTruthy();
    expect(within(rowOf("우리집 인테리어(가상)")).getByText("사용 안 함")).toBeTruthy();
    expect(document.querySelector("[data-slot=pagination]")!.textContent).toContain("총 3곳");
    expect(document.querySelector("[role=status][aria-live=polite].ml-auto")!.textContent).toContain("3곳 · 12-10 09:30 기준");
  });

  test("an empty memo is 「-」 in text-muted with a hidden word, and the 390px second line says 「메모 없음」", () => {
    screenFor();
    const row = within(rowOf("청솔리빙(가상)"));
    const dash = row.getByText("없음");
    expect(dash.className).toContain("sr-only");
    expect(dash.parentElement!.className).toContain("text-muted");
    expect(dash.previousElementSibling!.textContent).toBe("-");
    expect(row.getByText("백지후 · 메모 없음")).toBeTruthy();
    expect(within(rowOf("해든유통(가상)")).getByText("정민준 · 평일 오전 전화, 세금계산서는 월말에 발행")).toBeTruthy();
  });

  test("the page head holds the one accent button [공급처 등록] and there is no status filter", () => {
    screenFor();
    const button = screen.getByRole("button", { name: "공급처 등록" });
    expect(button.className).toContain("bg-accent");
    expect(screen.getAllByRole("button", { name: "공급처 등록" })).toHaveLength(1);
    expect(screen.queryByRole("radio")).toBeNull();
  });

  test("searching sends q after a pause, 50 rows, and keeps the address in step", async () => {
    const user = userEvent.setup();
    screenFor();
    await user.type(screen.getByRole("textbox", { name: "공급처 검색" }), "해든");
    await waitFor(() => expect(listPaths().some((path) => path.includes("q=%ED%95%B4%EB%93%A0"))).toBe(true));
    expect(listPaths().at(-1)).toContain("page_size=50");
    expect(window.location.search).toContain("q=");
  });

  test("an empty organization says so and points at [공급처 등록]; a search that finds nothing offers a reset", async () => {
    const user = userEvent.setup();
    screenFor({ initial: initialOk(pageOf([])) });
    expect(screen.getByText("아직 공급처가 없습니다")).toBeTruthy();
    expect(screen.getByText("발주를 만들려면 먼저 공급처를 등록하세요.")).toBeTruthy();

    listRoute = (path) => (path.includes("q=") ? ok(rawPage(pageOf([]))) : ok(rawPage(pageOf(rows))));
    await user.type(screen.getByRole("textbox", { name: "공급처 검색" }), "없는이름");
    expect(await screen.findByText("조건에 맞는 공급처가 없습니다")).toBeTruthy();
    expect(screen.getByText(/공급처 검색: 없는이름/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "필터 초기화" })).toBeTruthy();
  });

  test("a failed first read starts in the error state with [다시 시도]", async () => {
    const user = userEvent.setup();
    screenFor({ initial: { at, page: null, failure: { kind: "unavailable" } } });
    expect(screen.getByText("공급처 목록을 불러오지 못했습니다")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "다시 시도" }));
    expect(await screen.findByRole("link", { name: "청솔리빙(가상)" })).toBeTruthy();
  });
});

// ---- 등록 -------------------------------------------------------------------------------------------------------
describe("create", () => {
  test("opens as a dialog with the focus on the name field, the subtitle and the help; only the name is required", async () => {
    const user = userEvent.setup();
    screenFor();
    await openCreate(user);
    expect(document.activeElement).toBe(nameBox());
    expect(within(dialog()).getByText("발주의 공급처로 고를 수 있게 됩니다.")).toBeTruthy();
    expect(within(dialog()).getByText("발주 화면에는 보이지 않고 이 목록에서만 보입니다.")).toBeTruthy();
    expect(nameBox().getAttribute("placeholder")).toBe("예: 청명주방(가상)");
    expect(within(dialog()).getAllByText("필수")).toHaveLength(1);
    expect(within(dialog()).queryByText("사용 여부")).toBeNull();
  });

  test("an empty name sends nothing, keeps the focus on the pressed button, marks the field and shakes it", async () => {
    const user = userEvent.setup();
    screenFor();
    await openCreate(user);
    const shake = watchShake(nameBox().closest("[data-shake]")!);
    const button = submitButton("등록");
    button.focus();
    await user.click(button);

    expect(sent()).toEqual([]);
    expect(document.activeElement).toBe(button);
    expect(nameBox().getAttribute("aria-invalid")).toBe("true");
    expect(within(dialog()).getByText("공급처 이름을 입력하세요")).toBeTruthy();
    expect(document.querySelector("[data-slot=validation-live]")!.textContent).toContain("공급처 이름: 공급처 이름을 입력하세요");
    expect(shake.count()).toBe(1);
    shake.stop();
  });

  test("a saved supplier closes the dialog, says 「공급처를 등록했습니다」, resets the search and reads the list again", async () => {
    const user = userEvent.setup();
    screenFor({ search: "?q=해든" });
    api.apiWrite.mockResolvedValue(ok(rawRow({ ...haeden, id: "c-9", name: "새 공급처", contactName: "김담당", contactMemo: "" }), 201));
    await openCreate(user);
    await user.type(nameBox(), "새 공급처");
    await user.type(contactBox(), "김담당");
    await user.click(submitButton("등록"));

    await waitFor(() => expect(screen.queryByRole("dialog", { name: "공급처 등록" })).toBeNull());
    expect(sent()).toHaveLength(1);
    expect(sent()[0]).toMatchObject({
      path: `/api/v1/organizations/${orgId}/suppliers/`,
      method: "POST",
      body: { name: "새 공급처", contact_name: "김담당", contact_memo: "" },
    });
    expect(sent()[0].idempotencyKey).toMatch(/^[0-9a-f-]{36}$/);
    expect(await screen.findByText("공급처를 등록했습니다")).toBeTruthy();
    await waitFor(() => expect(listPaths().some((path) => !path.includes("q="))).toBe(true));
    expect(window.location.search).not.toContain("q=");
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "공급처 등록" }));
  });

  test("409 SUPPLIER_NAME_ALREADY_EXISTS: a danger alert and a field error, the input stays and the dialog stays open", async () => {
    const user = userEvent.setup();
    screenFor();
    api.apiWrite.mockResolvedValue(problem(409, "SUPPLIER_NAME_ALREADY_EXISTS", { detail: "이 조직에 같은 이름의 공급처가 있습니다." }));
    await openCreate(user);
    await user.type(nameBox(), "해든유통(가상)");
    await user.type(contactBox(), "중복");
    await user.click(submitButton("등록"));

    const alert = await waitFor(() => {
      const node = alertOf("supplier-name-exists-alert");
      expect(node).not.toBeNull();
      return node!;
    });
    expect(alert.textContent).toContain("이미 사용 중인 공급처 이름입니다");
    expect(alert.textContent).toContain("이름을 바꿔 다시 등록하세요.");
    expect(within(dialog()).getByText("이미 있는 공급처 이름입니다")).toBeTruthy();
    expect(nameBox().value).toBe("해든유통(가상)");
    expect(contactBox().value).toBe("중복");
    expect(document.activeElement).toBe(alert);
    expect(screen.queryByText("공급처를 등록했습니다")).toBeNull();
    await user.type(nameBox(), "2");
    expect(within(dialog()).queryByText("이미 있는 공급처 이름입니다")).toBeNull();
  });

  test("a 400 from the server goes to its field and moves the focus there", async () => {
    const user = userEvent.setup();
    screenFor();
    api.apiWrite.mockResolvedValue(problem(400, "INVALID_INPUT", { errors: [{ field: "/contact_memo", message: "연락처 메모는 500자 이하로 입력하세요." }] }));
    await openCreate(user);
    await user.type(nameBox(), "새 공급처");
    await user.click(submitButton("등록"));

    expect(await within(dialog()).findByText("연락처 메모는 500자 이하로 입력하세요.")).toBeTruthy();
    expect(document.activeElement).toBe(memoBox());
  });

  test("while sending the inputs and [취소] are locked and [등록] says 「등록 중」", async () => {
    const user = userEvent.setup();
    screenFor();
    let release: (value: ApiResult) => void = () => {};
    api.apiWrite.mockReturnValue(new Promise<ApiResult>((resolve) => (release = resolve)));
    await openCreate(user);
    await user.type(nameBox(), "새 공급처");
    await user.click(submitButton("등록"));

    await waitFor(() => expect(nameBox().readOnly).toBe(true));
    expect(contactBox().readOnly).toBe(true);
    expect(within(dialog()).getByRole("button", { name: "취소" }).getAttribute("aria-disabled")).toBe("true");
    expect(within(dialog()).getByRole("button", { name: /등록 중/ }).getAttribute("aria-busy")).toBe("true");
    await user.keyboard("{Escape}");
    expect(screen.getByRole("dialog", { name: "공급처 등록" })).toBeTruthy();
    await act(async () => release(ok(rawRow({ ...haeden, id: "c-9", name: "새 공급처" }), 201)));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "공급처 등록" })).toBeNull());
  });

  test("a request with no answer locks the form and offers the one [결과 확인] with the same key and body", async () => {
    const user = userEvent.setup();
    screenFor();
    api.apiWrite.mockResolvedValueOnce(lost);
    await openCreate(user);
    await user.type(nameBox(), "새 공급처");
    await user.click(submitButton("등록"));

    const pending = await waitFor(() => {
      const node = alertOf("pending-supplier-alert");
      expect(node).not.toBeNull();
      return node!;
    });
    expect(pending.textContent).toContain("공급처 등록 결과를 아직 확인하지 못했습니다");
    expect(nameBox().readOnly).toBe(true);
    expect(within(dialog()).getByRole("button", { name: "등록" }).hasAttribute("disabled")).toBe(true);

    api.apiWrite.mockResolvedValueOnce(ok(rawRow({ ...haeden, id: "c-9", name: "새 공급처" }), 201));
    await user.click(within(pending).getByRole("button", { name: "결과 확인" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "공급처 등록" })).toBeNull());
    const [first, second] = sent();
    expect(second.idempotencyKey).toBe(first.idempotencyKey);
    expect(second.body).toEqual(first.body);
    expect(await screen.findByText("공급처를 등록했습니다")).toBeTruthy();
  });

  test("closing with input asks before discarding; [계속 편집] keeps it and 입력 버리고 닫기 closes", async () => {
    const user = userEvent.setup();
    screenFor();
    await openCreate(user);
    await user.type(nameBox(), "새 공급처");
    await user.click(within(dialog()).getByRole("button", { name: "취소" }));

    const ask = await screen.findByRole("alertdialog", { name: "저장하지 않은 입력을 버릴까요?" });
    expect(ask.textContent).toContain("이 창을 닫으면 입력 중인 공급처(새 공급처)가 사라집니다.");
    await user.click(within(ask).getByRole("button", { name: "계속 편집" }));
    expect(nameBox().value).toBe("새 공급처");

    await user.keyboard("{Escape}");
    const again = await screen.findByRole("alertdialog");
    await user.click(within(again).getByRole("button", { name: "입력 버리고 닫기" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "공급처 등록" })).toBeNull());
    expect(sent()).toEqual([]);
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "공급처 등록" }));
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
  test("the name link and the row's [수정] open the same edit dialog with the name as subtitle and the 사용 여부 check", async () => {
    const user = userEvent.setup();
    screenFor();
    await openEdit(user, haeden);
    expect(within(dialog()).getByText("해든유통(가상)", { selector: "p, div" })).toBeTruthy();
    expect(nameBox().value).toBe("해든유통(가상)");
    expect(contactBox().value).toBe("정민준");
    expect(memoBox().value).toBe("평일 오전 전화, 세금계산서는 월말에 발행");
    const check = within(dialog()).getByRole("checkbox", { name: "사용 중" }) as HTMLInputElement;
    expect(check.checked).toBe(true);
    expect(within(dialog()).getByText("끄면 발주의 공급처 선택에서 빠집니다. 이미 발주에 붙은 공급처는 그대로 남습니다.")).toBeTruthy();
    expect(document.activeElement).toBe(nameBox());
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(document.activeElement).toBe(within(rowOf("해든유통(가상)")).getByRole("link", { name: "해든유통(가상)" }));

    await user.click(within(rowOf("청솔리빙(가상)")).getByRole("button", { name: "청솔리빙(가상) 수정" }));
    await screen.findByRole("dialog", { name: "공급처 수정" });
    expect(nameBox().value).toBe("청솔리빙(가상)");
  });

  test("saving with nothing changed sends nothing and closes", async () => {
    const user = userEvent.setup();
    screenFor();
    await openEdit(user, haeden);
    await user.click(submitButton("저장"));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(sent()).toEqual([]);
  });

  test("only the changed fields are sent, the toast says 「공급처를 수정했습니다」 and the list is read again", async () => {
    const user = userEvent.setup();
    screenFor();
    api.apiWrite.mockResolvedValue(ok(rawRow({ ...haeden, name: "해든유통 본점" })));
    await openEdit(user, haeden);
    await user.clear(nameBox());
    await user.type(nameBox(), "해든유통 본점");
    await user.click(submitButton("저장"));

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(sent()[0]).toMatchObject({ path: `/api/v1/organizations/${orgId}/suppliers/c-1/`, method: "PATCH", body: { name: "해든유통 본점" } });
    expect(await screen.findByText("공급처를 수정했습니다")).toBeTruthy();
    await waitFor(() => expect(listPaths().length).toBeGreaterThan(0));
  });

  test("the 사용 여부 check is sent together with the save, as is_active", async () => {
    const user = userEvent.setup();
    screenFor();
    api.apiWrite.mockResolvedValue(ok(rawRow({ ...haeden, isActive: false })));
    await openEdit(user, haeden);
    await user.click(within(dialog()).getByRole("checkbox", { name: "사용 중" }));
    await user.type(memoBox(), "!");
    await user.click(submitButton("저장"));

    await waitFor(() => expect(sent()).toHaveLength(1));
    expect(sent()[0].body).toEqual({ contact_memo: "평일 오전 전화, 세금계산서는 월말에 발행!", is_active: false });
  });

  test("an inactive supplier is switched back on with the same check", async () => {
    const user = userEvent.setup();
    screenFor();
    api.apiWrite.mockResolvedValue(ok(rawRow({ ...woorijib, isActive: true })));
    await openEdit(user, woorijib);
    const check = within(dialog()).getByRole("checkbox", { name: "사용 중" }) as HTMLInputElement;
    expect(check.checked).toBe(false);
    await user.click(check);
    await user.click(submitButton("저장"));
    await waitFor(() => expect(sent()).toHaveLength(1));
    expect(sent()[0].body).toEqual({ is_active: true });
  });

  test("409 on rename keeps the dialog open with the field error", async () => {
    const user = userEvent.setup();
    screenFor();
    api.apiWrite.mockResolvedValue(problem(409, "SUPPLIER_NAME_ALREADY_EXISTS"));
    await openEdit(user, haeden);
    await user.clear(nameBox());
    await user.type(nameBox(), "청솔리빙(가상)");
    await user.click(submitButton("저장"));
    expect(await within(dialog()).findByText("이미 있는 공급처 이름입니다")).toBeTruthy();
    expect(alertOf("supplier-name-exists-alert")!.textContent).toContain("다시 저장하세요");
  });

  test("a 404 says the supplier is gone, locks the save and reads the list again", async () => {
    const user = userEvent.setup();
    screenFor();
    api.apiWrite.mockResolvedValue(problem(404, "NOT_FOUND"));
    await openEdit(user, haeden);
    await user.type(memoBox(), "!");
    await user.click(submitButton("저장"));
    expect(await screen.findByText("이 공급처를 찾을 수 없습니다.")).toBeTruthy();
    expect(submitButton("저장").hasAttribute("disabled")).toBe(true);
    await waitFor(() => expect(listPaths().length).toBeGreaterThan(0));
  });

  test("a 403 (a role the server refuses) is an alert in the dialog", async () => {
    const user = userEvent.setup();
    screenFor();
    api.apiWrite.mockResolvedValue(problem(403, "ROLE_REQUIRED"));
    await openEdit(user, haeden);
    await user.type(memoBox(), "!");
    await user.click(submitButton("저장"));
    expect(await within(dialog()).findByText(/공급처 등록과 수정은 관리자와 창고 담당만 할 수 있습니다/)).toBeTruthy();
  });

  test("closing a changed edit asks before discarding", async () => {
    const user = userEvent.setup();
    screenFor();
    await openEdit(user, haeden);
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

  test("[공급처 등록] is a full-width button under the head and the create form is a full-screen sheet", async () => {
    const user = userEvent.setup();
    screenFor();
    const button = screen.getByRole("button", { name: "공급처 등록" });
    expect(button.className).toContain("w-full");
    await user.click(button);
    const sheet = await screen.findByRole("dialog", { name: "공급처 등록" });
    expect(sheet.getAttribute("data-side")).toBe("bottom");
    expect(document.activeElement).toBe(nameBox());
    expect(within(sheet).getByRole("button", { name: "닫기" })).toBeTruthy();
    expect(within(sheet).getByRole("button", { name: "취소" })).toBeTruthy();
    expect(within(sheet).getByRole("button", { name: "등록" })).toBeTruthy();
  });

  test("a row opens the edit sheet with the 사용 여부 check at the bottom", async () => {
    const user = userEvent.setup();
    screenFor();
    await user.click(within(rowOf("청솔리빙(가상)")).getByRole("link", { name: "청솔리빙(가상)" }));
    const sheet = await screen.findByRole("dialog", { name: "공급처 수정" });
    expect(document.activeElement).toBe(nameBox());
    expect(within(sheet).getByRole("checkbox", { name: "사용 중" })).toBeTruthy();
  });
});

describe("읽기 전용(영업 담당)", () => {
  test("등록 버튼, 이름 링크, [수정] 열이 없고 읽기는 그대로 된다 (SB-ERP-S14-1440 8번)", () => {
    screenFor({ role: "SALES" });
    expect(screen.queryByRole("button", { name: "공급처 등록" })).toBeNull();
    expect(screen.queryByRole("link", { name: "해든유통(가상)" })).toBeNull();
    expect(screen.queryByRole("button", { name: /수정$/ })).toBeNull();
    expect(screen.getByText("해든유통(가상)")).toBeTruthy();
    expect(screen.queryByRole("columnheader", { name: "수정" })).toBeNull();
  });

  test("공급처가 없으면 버튼 없이 문장만 보인다 (SB-ERP-S14-1440-states 2번)", () => {
    screenFor({ role: "SALES", initial: initialOk(pageOf([])) });
    expect(screen.getByText("아직 공급처가 없습니다")).toBeTruthy();
    expect(screen.getByText("공급처는 관리자나 창고 담당이 등록합니다.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "공급처 등록" })).toBeNull();
  });

  test("쓰기 역할의 빈 목록은 머리의 버튼을 숨기고 빈 상태의 [공급처 등록] 하나만 둔다 (accent 버튼은 한 화면에 하나)", () => {
    screenFor({ initial: initialOk(pageOf([])) });
    expect(screen.getAllByRole("button", { name: "공급처 등록" })).toHaveLength(1);
  });
});
