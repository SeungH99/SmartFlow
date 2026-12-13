import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

const api = vi.hoisted(() => ({ apiFetch: vi.fn(), apiWrite: vi.fn(), apiUpload: vi.fn() }));
vi.mock("@/lib/api", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/api")>()), ...api }));

import { ShellContext } from "@/components/app-shell/shell-context";
import { ToastProvider } from "@/components/ui/toast";
import type { ApiResult } from "@/lib/api";
import { customerListSchema } from "@/lib/customers";
import type { CustomerRow, Page } from "@/lib/erp";
import { parseListQuery } from "@/lib/list-query";
import { AuthRequiredContext, QueryProvider } from "@/lib/query";
import { watchShake } from "../../tests/shake-watch";
import { CustomersScreen, type CustomersInitialRead } from "./customers-screen";

const orgId = "org-1";
const userId = "user-1";

// ---- fixtures ---------------------------------------------------------------------------------------------------
const haeden: CustomerRow = { id: "c-1", name: "해든유통(가상)", contactName: "정민준", contactMemo: "평일 오전 전화, 세금계산서는 월말에 발행", isActive: true, createdAt: "2026-12-09T01:00:00Z" };
const cheongsol: CustomerRow = { id: "c-2", name: "청솔리빙(가상)", contactName: "백지후", contactMemo: "", isActive: true, createdAt: "2026-12-08T01:00:00Z" };
const woorijib: CustomerRow = { id: "c-3", name: "우리집 인테리어(가상)", contactName: "권하윤", contactMemo: "거래 중단 문의 시 대표에게 전달", isActive: false, createdAt: "2026-12-07T01:00:00Z" };
const rows = [haeden, cheongsol, woorijib];

const pageOf = (results: CustomerRow[], count = results.length): Page<CustomerRow> => ({ count, nextCursor: null, previousCursor: null, results });
const rawRow = (row: CustomerRow) => ({
  id: row.id, name: row.name, contact_name: row.contactName, contact_memo: row.contactMemo, is_active: row.isActive, created_at: row.createdAt,
});
const rawPage = (page: Page<CustomerRow>) => ({ count: page.count, next_cursor: page.nextCursor, previous_cursor: page.previousCursor, results: page.results.map(rawRow) });

const ok = (data: unknown, status = 200): ApiResult => ({ kind: "success", status, data }) as ApiResult;
function problem(status: number, code: string, extra: Record<string, unknown> = {}): ApiResult {
  return { kind: "problem", problem: { status, code, requestId: "req-1", ...extra } } as ApiResult;
}
const lost: ApiResult = { kind: "unavailable" };

const at = Date.UTC(2026, 11, 10, 0, 30, 0);
const initialOk = (page = pageOf(rows)): CustomersInitialRead => ({ at, page, failure: null });

// ---- harness ----------------------------------------------------------------------------------------------------
let listRoute: (path: string) => ApiResult | Promise<ApiResult>;

function listPaths() {
  return api.apiFetch.mock.calls.map(([path]) => String(path)).filter((path) => path.includes("/customers/"));
}
function sent() {
  return api.apiWrite.mock.calls.map(([path, options]) => ({ path: String(path), ...(options as { body: unknown; idempotencyKey: string; method?: string }) }));
}

function screenFor({ initial = initialOk(), search = "" }: { initial?: CustomersInitialRead; search?: string } = {}) {
  window.history.replaceState(null, "", `/o/${orgId}/customers${search}`);
  const initialState = parseListQuery(customerListSchema, Object.fromEntries(new URLSearchParams(search)));
  const shell = { organization: { id: orgId, name: "한빛리빙(가상)", role: "SALES" as const }, canSwitch: false, userId, displayName: "김서연" };
  return render(
    <AuthRequiredContext.Provider value={() => {}}>
      <ShellContext.Provider value={shell}>
        <QueryProvider userId={userId} orgId={orgId}>
          <ToastProvider>
            <CustomersScreen initialState={initialState} initial={initial} />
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
  api.apiFetch.mockImplementation(async (path: string) => (path.includes("/customers/") ? listRoute(path) : problem(404, "NOT_FOUND")));
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const rowOf = (name: string) => document.querySelector<HTMLElement>(`tr[data-customer-name="${name}"]`)!;
const dialog = () => screen.getByRole("dialog", { name: /거래처 (등록|수정)/ });
const nameBox = () => screen.getByRole("textbox", { name: /^이름/ }) as HTMLInputElement;
const contactBox = () => screen.getByRole("textbox", { name: /^담당자/ }) as HTMLInputElement;
const memoBox = () => screen.getByRole("textbox", { name: /^연락처 메모/ }) as HTMLInputElement;
const submitButton = (name: string) => within(dialog()).getByRole("button", { name });
const alertOf = (slot: string) => document.querySelector<HTMLElement>(`[data-slot=${slot}]`);

async function openCreate(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("button", { name: "거래처 등록" }));
  await screen.findByRole("dialog", { name: "거래처 등록" });
}

async function openEdit(user: ReturnType<typeof userEvent.setup>, customer: CustomerRow) {
  await user.click(within(rowOf(customer.name)).getByRole("link", { name: customer.name }));
  await screen.findByRole("dialog", { name: "거래처 수정" });
}

// ---- list -------------------------------------------------------------------------------------------------------
describe("list", () => {
  test("the rows the server sent are drawn and nothing is read on mount", async () => {
    screenFor();
    await act(async () => {});
    expect(listPaths()).toEqual([]);
    expect(screen.getByRole("heading", { level: 1, name: "거래처" })).toBeTruthy();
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

  test("the page head holds the one accent button [거래처 등록] and there is no status filter", () => {
    screenFor();
    const button = screen.getByRole("button", { name: "거래처 등록" });
    expect(button.className).toContain("bg-accent");
    expect(screen.getAllByRole("button", { name: "거래처 등록" })).toHaveLength(1);
    expect(screen.queryByRole("radio")).toBeNull();
  });

  test("searching sends q after a pause, 50 rows, and keeps the address in step", async () => {
    const user = userEvent.setup();
    screenFor();
    await user.type(screen.getByRole("textbox", { name: "거래처 검색" }), "해든");
    await waitFor(() => expect(listPaths().some((path) => path.includes("q=%ED%95%B4%EB%93%A0"))).toBe(true));
    expect(listPaths().at(-1)).toContain("page_size=50");
    expect(window.location.search).toContain("q=");
  });

  test("an empty organization says so and points at [거래처 등록]; a search that finds nothing offers a reset", async () => {
    const user = userEvent.setup();
    screenFor({ initial: initialOk(pageOf([])) });
    expect(screen.getByText("아직 거래처가 없습니다")).toBeTruthy();
    expect(screen.getByText(/\[거래처 등록\]으로 만듭니다/)).toBeTruthy();

    listRoute = (path) => (path.includes("q=") ? ok(rawPage(pageOf([]))) : ok(rawPage(pageOf(rows))));
    await user.type(screen.getByRole("textbox", { name: "거래처 검색" }), "없는이름");
    expect(await screen.findByText("조건에 맞는 거래처가 없습니다")).toBeTruthy();
    expect(screen.getByText(/거래처 검색: 없는이름/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "필터 초기화" })).toBeTruthy();
  });

  test("a failed first read starts in the error state with [다시 시도]", async () => {
    const user = userEvent.setup();
    screenFor({ initial: { at, page: null, failure: { kind: "unavailable" } } });
    expect(screen.getByText("거래처 목록을 불러오지 못했습니다")).toBeTruthy();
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
    expect(within(dialog()).getByText("주문의 거래처로 고를 수 있게 됩니다.")).toBeTruthy();
    expect(within(dialog()).getByText("주문 화면에는 보이지 않고 이 목록에서만 보입니다.")).toBeTruthy();
    expect(nameBox().getAttribute("placeholder")).toBe("예: 해든유통(가상)");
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
    expect(within(dialog()).getByText("거래처 이름을 입력하세요")).toBeTruthy();
    expect(document.querySelector("[data-slot=validation-live]")!.textContent).toContain("거래처 이름: 거래처 이름을 입력하세요");
    expect(shake.count()).toBe(1);
    shake.stop();
  });

  test("a saved customer closes the dialog, says 「거래처를 등록했습니다」, resets the search and reads the list again", async () => {
    const user = userEvent.setup();
    screenFor({ search: "?q=해든" });
    api.apiWrite.mockResolvedValue(ok(rawRow({ ...haeden, id: "c-9", name: "새 거래처", contactName: "김담당", contactMemo: "" }), 201));
    await openCreate(user);
    await user.type(nameBox(), "새 거래처");
    await user.type(contactBox(), "김담당");
    await user.click(submitButton("등록"));

    await waitFor(() => expect(screen.queryByRole("dialog", { name: "거래처 등록" })).toBeNull());
    expect(sent()).toHaveLength(1);
    expect(sent()[0]).toMatchObject({
      path: `/api/v1/organizations/${orgId}/customers/`,
      method: "POST",
      body: { name: "새 거래처", contact_name: "김담당", contact_memo: "" },
    });
    expect(sent()[0].idempotencyKey).toMatch(/^[0-9a-f-]{36}$/);
    expect(await screen.findByText("거래처를 등록했습니다")).toBeTruthy();
    await waitFor(() => expect(listPaths().some((path) => !path.includes("q="))).toBe(true));
    expect(window.location.search).not.toContain("q=");
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "거래처 등록" }));
  });

  test("409 CUSTOMER_NAME_ALREADY_EXISTS: a danger alert and a field error, the input stays and the dialog stays open", async () => {
    const user = userEvent.setup();
    screenFor();
    api.apiWrite.mockResolvedValue(problem(409, "CUSTOMER_NAME_ALREADY_EXISTS", { detail: "이 조직에 같은 이름의 거래처가 있습니다." }));
    await openCreate(user);
    await user.type(nameBox(), "해든유통(가상)");
    await user.type(contactBox(), "중복");
    await user.click(submitButton("등록"));

    const alert = await waitFor(() => {
      const node = alertOf("customer-name-exists-alert");
      expect(node).not.toBeNull();
      return node!;
    });
    expect(alert.textContent).toContain("이미 사용 중인 거래처 이름입니다");
    expect(alert.textContent).toContain("이름을 바꿔 다시 등록하세요.");
    expect(within(dialog()).getByText("이미 있는 거래처 이름입니다")).toBeTruthy();
    expect(nameBox().value).toBe("해든유통(가상)");
    expect(contactBox().value).toBe("중복");
    expect(document.activeElement).toBe(alert);
    expect(screen.queryByText("거래처를 등록했습니다")).toBeNull();
    await user.type(nameBox(), "2");
    expect(within(dialog()).queryByText("이미 있는 거래처 이름입니다")).toBeNull();
  });

  test("a 400 from the server goes to its field and moves the focus there", async () => {
    const user = userEvent.setup();
    screenFor();
    api.apiWrite.mockResolvedValue(problem(400, "INVALID_INPUT", { errors: [{ field: "/contact_memo", message: "연락처 메모는 500자 이하로 입력하세요." }] }));
    await openCreate(user);
    await user.type(nameBox(), "새 거래처");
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
    await user.type(nameBox(), "새 거래처");
    await user.click(submitButton("등록"));

    await waitFor(() => expect(nameBox().readOnly).toBe(true));
    expect(contactBox().readOnly).toBe(true);
    expect(within(dialog()).getByRole("button", { name: "취소" }).getAttribute("aria-disabled")).toBe("true");
    expect(within(dialog()).getByRole("button", { name: /등록 중/ }).getAttribute("aria-busy")).toBe("true");
    await user.keyboard("{Escape}");
    expect(screen.getByRole("dialog", { name: "거래처 등록" })).toBeTruthy();
    await act(async () => release(ok(rawRow({ ...haeden, id: "c-9", name: "새 거래처" }), 201)));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "거래처 등록" })).toBeNull());
  });

  test("a request with no answer locks the form and offers the one [결과 확인] with the same key and body", async () => {
    const user = userEvent.setup();
    screenFor();
    api.apiWrite.mockResolvedValueOnce(lost);
    await openCreate(user);
    await user.type(nameBox(), "새 거래처");
    await user.click(submitButton("등록"));

    const pending = await waitFor(() => {
      const node = alertOf("pending-customer-alert");
      expect(node).not.toBeNull();
      return node!;
    });
    expect(pending.textContent).toContain("거래처 등록 결과를 아직 확인하지 못했습니다");
    expect(nameBox().readOnly).toBe(true);
    expect(within(dialog()).getByRole("button", { name: "등록" }).hasAttribute("disabled")).toBe(true);

    api.apiWrite.mockResolvedValueOnce(ok(rawRow({ ...haeden, id: "c-9", name: "새 거래처" }), 201));
    await user.click(within(pending).getByRole("button", { name: "결과 확인" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "거래처 등록" })).toBeNull());
    const [first, second] = sent();
    expect(second.idempotencyKey).toBe(first.idempotencyKey);
    expect(second.body).toEqual(first.body);
    expect(await screen.findByText("거래처를 등록했습니다")).toBeTruthy();
  });

  test("closing with input asks before discarding; [계속 편집] keeps it and 입력 버리고 닫기 closes", async () => {
    const user = userEvent.setup();
    screenFor();
    await openCreate(user);
    await user.type(nameBox(), "새 거래처");
    await user.click(within(dialog()).getByRole("button", { name: "취소" }));

    const ask = await screen.findByRole("alertdialog", { name: "저장하지 않은 입력을 버릴까요?" });
    expect(ask.textContent).toContain("이 창을 닫으면 입력 중인 거래처(새 거래처)가 사라집니다.");
    await user.click(within(ask).getByRole("button", { name: "계속 편집" }));
    expect(nameBox().value).toBe("새 거래처");

    await user.keyboard("{Escape}");
    const again = await screen.findByRole("alertdialog");
    await user.click(within(again).getByRole("button", { name: "입력 버리고 닫기" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "거래처 등록" })).toBeNull());
    expect(sent()).toEqual([]);
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "거래처 등록" }));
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
    expect(within(dialog()).getByText("끄면 주문의 거래처 선택에서 빠집니다. 이미 주문에 붙은 거래처는 그대로 남습니다.")).toBeTruthy();
    expect(document.activeElement).toBe(nameBox());
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(document.activeElement).toBe(within(rowOf("해든유통(가상)")).getByRole("link", { name: "해든유통(가상)" }));

    await user.click(within(rowOf("청솔리빙(가상)")).getByRole("button", { name: "청솔리빙(가상) 수정" }));
    await screen.findByRole("dialog", { name: "거래처 수정" });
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

  test("only the changed fields are sent, the toast says 「거래처를 수정했습니다」 and the list is read again", async () => {
    const user = userEvent.setup();
    screenFor();
    api.apiWrite.mockResolvedValue(ok(rawRow({ ...haeden, name: "해든유통 본점" })));
    await openEdit(user, haeden);
    await user.clear(nameBox());
    await user.type(nameBox(), "해든유통 본점");
    await user.click(submitButton("저장"));

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(sent()[0]).toMatchObject({ path: `/api/v1/organizations/${orgId}/customers/c-1/`, method: "PATCH", body: { name: "해든유통 본점" } });
    expect(await screen.findByText("거래처를 수정했습니다")).toBeTruthy();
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

  test("an inactive customer is switched back on with the same check", async () => {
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
    api.apiWrite.mockResolvedValue(problem(409, "CUSTOMER_NAME_ALREADY_EXISTS"));
    await openEdit(user, haeden);
    await user.clear(nameBox());
    await user.type(nameBox(), "청솔리빙(가상)");
    await user.click(submitButton("저장"));
    expect(await within(dialog()).findByText("이미 있는 거래처 이름입니다")).toBeTruthy();
    expect(alertOf("customer-name-exists-alert")!.textContent).toContain("다시 저장하세요");
  });

  test("a 404 says the customer is gone, locks the save and reads the list again", async () => {
    const user = userEvent.setup();
    screenFor();
    api.apiWrite.mockResolvedValue(problem(404, "NOT_FOUND"));
    await openEdit(user, haeden);
    await user.type(memoBox(), "!");
    await user.click(submitButton("저장"));
    expect(await screen.findByText("이 거래처를 찾을 수 없습니다.")).toBeTruthy();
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
    expect(await within(dialog()).findByText(/거래처 등록과 수정은 관리자와 영업 담당만 할 수 있습니다/)).toBeTruthy();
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

  test("[거래처 등록] is a full-width button under the head and the create form is a full-screen sheet", async () => {
    const user = userEvent.setup();
    screenFor();
    const button = screen.getByRole("button", { name: "거래처 등록" });
    expect(button.className).toContain("w-full");
    await user.click(button);
    const sheet = await screen.findByRole("dialog", { name: "거래처 등록" });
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
    const sheet = await screen.findByRole("dialog", { name: "거래처 수정" });
    expect(document.activeElement).toBe(nameBox());
    expect(within(sheet).getByRole("checkbox", { name: "사용 중" })).toBeTruthy();
  });
});

// ---- excel import (ERP-S18, 2.0 I-9) ----------------------------------------------------------------------------
describe("excel import", () => {
  const importDialog = () => screen.getByRole("dialog", { name: "거래처 일괄 등록" });

  test("[엑셀로 등록] sits before the create button in the page head and opens the import dialog", async () => {
    const user = userEvent.setup();
    screenFor();
    const head = document.querySelector("[data-slot=page-head]")!;
    const names = [...head.querySelectorAll("button")].map((node) => node.textContent);
    expect(names.slice(0, 2)).toEqual(["엑셀로 등록", "거래처 등록"]);
    // 같은 이름의 버튼이 390px용으로 하나 더 있어도(CSS가 폭에 맞춰 하나만 보인다) 눌러서 연다.
    await user.click(screen.getAllByRole("button", { name: "엑셀로 등록" })[0]);
    await screen.findByRole("dialog", { name: "거래처 일괄 등록" });
    expect(within(importDialog()).getByText("1 / 3 · 파일 선택")).toBeTruthy();
  });

  test("after an import, closing reads the list again from the first page and the focus returns to the opener", async () => {
    const user = userEvent.setup();
    screenFor();
    api.apiUpload.mockImplementation(async (path: string) =>
      path.includes("dry_run=1")
        ? ok({ kind: "customers", dry_run: true, row_count: 3, create_count: 3, error_count: 0, errors: [] })
        : ok({ kind: "customers", created_count: 3 }, 201),
    );
    const opener = screen.getAllByRole("button", { name: "엑셀로 등록" })[0];
    await user.click(opener);
    await screen.findByRole("dialog", { name: "거래처 일괄 등록" });
    await user.upload(document.querySelector<HTMLInputElement>("input[type=file]")!, new File(["x"], "목록.xlsx"));
    await waitFor(() => expect(within(importDialog()).getByText("2 / 3 · 검증 결과")).toBeTruthy());
    await user.click(within(importDialog()).getByRole("button", { name: "등록" }));
    expect(await within(importDialog()).findByText("거래처 3곳을 등록했습니다")).toBeTruthy();
    const before = listPaths().length;

    await user.click(within(importDialog()).getByRole("button", { name: "닫기" }));

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(listPaths().length).toBeGreaterThan(before));
    expect(api.apiWrite).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(opener);
  });
});
