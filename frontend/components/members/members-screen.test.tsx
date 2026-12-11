import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

const api = vi.hoisted(() => ({ apiFetch: vi.fn(), apiWrite: vi.fn() }));
vi.mock("@/lib/api", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/api")>()), ...api }));

import { ShellContext } from "@/components/app-shell/shell-context";
import { ToastProvider } from "@/components/ui/toast";
import type { ApiResult } from "@/lib/api";
import type { MemberRow, Page } from "@/lib/erp";
import { parseListQuery } from "@/lib/list-query";
import { memberListSchema } from "@/lib/members";
import { AuthRequiredContext, QueryProvider } from "@/lib/query";
import { watchShake } from "../../tests/shake-watch";
import { MembersScreen, type MembersInitialRead } from "./members-screen";

const orgId = "org-1";
const userId = "11";

// ---- fixtures ---------------------------------------------------------------------------------------------------
const junha: MemberRow = { userId: "11", username: "junha.lee", name: "이하준", role: "ADMIN", department: "경영지원", isActive: true, isSelf: true, isProtected: false };
const seoyeon: MemberRow = { userId: "12", username: "seoyeon.kim", name: "김서연", role: "SALES", department: "영업팀", isActive: true, isSelf: false, isProtected: false };
const jiho: MemberRow = { userId: "13", username: "jiho.han", name: "한지호", role: "WAREHOUSE", department: "", isActive: false, isSelf: false, isProtected: false };
const demo: MemberRow = { userId: "15", username: "sales-a", name: "박도윤", role: "SALES", department: "", isActive: true, isSelf: false, isProtected: true };
const rows = [junha, seoyeon, jiho, demo];

const pageOf = (results: MemberRow[], count = results.length): Page<MemberRow> => ({ count, nextCursor: null, previousCursor: null, results });
const rawRow = (row: MemberRow) => ({
  user_id: row.userId, username: row.username, name: row.name, role: row.role, department: row.department, is_active: row.isActive, is_self: row.isSelf, is_protected: row.isProtected,
});
const rawPage = (page: Page<MemberRow>) => ({ count: page.count, next_cursor: page.nextCursor, previous_cursor: page.previousCursor, results: page.results.map(rawRow) });
const minji = rawRow({ userId: "14", username: "minji.yoon", name: "윤민지", role: "SALES", department: "영업팀", isActive: true, isSelf: false, isProtected: false });
const TEMP = "k7Qd-3mXv-9Rtc";

const ok = (data: unknown, status = 200): ApiResult => ({ kind: "success", status, data }) as ApiResult;
function problem(status: number, code: string, extra: Record<string, unknown> = {}): ApiResult {
  return { kind: "problem", problem: { status, code, requestId: "req-1", ...extra } } as ApiResult;
}
const lost: ApiResult = { kind: "unavailable" };

const at = Date.UTC(2026, 11, 10, 0, 30, 0);
const initialOk = (page = pageOf(rows)): MembersInitialRead => ({ at, page, failure: null });

// ---- harness ----------------------------------------------------------------------------------------------------
let listRoute: (path: string) => ApiResult | Promise<ApiResult>;

function listPaths() {
  return api.apiFetch.mock.calls.map(([path]) => String(path)).filter((path) => path.includes("/members/"));
}
function sent() {
  return api.apiWrite.mock.calls.map(([path, options]) => ({ path: String(path), ...(options as { body: unknown; idempotencyKey: string; method?: string }) }));
}

function screenFor({ initial = initialOk() }: { initial?: MembersInitialRead } = {}) {
  window.history.replaceState(null, "", `/o/${orgId}/members`);
  const initialState = parseListQuery(memberListSchema, {});
  const shell = { organization: { id: orgId, name: "한빛리빙(가상)", role: "ADMIN" as const }, canSwitch: false, userId, displayName: "이하준" };
  return render(
    <AuthRequiredContext.Provider value={() => {}}>
      <ShellContext.Provider value={shell}>
        <QueryProvider userId={userId} orgId={orgId}>
          <ToastProvider>
            <MembersScreen initialState={initialState} initial={initial} />
          </ToastProvider>
        </QueryProvider>
      </ShellContext.Provider>
    </AuthRequiredContext.Provider>,
  );
}

function narrowViewport() {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query.includes("max-width"),
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  api.apiFetch.mockReset();
  api.apiWrite.mockReset();
  listRoute = () => ok(rawPage(pageOf(rows)));
  api.apiFetch.mockImplementation(async (path: string) => (path.includes("/members/") ? listRoute(path) : problem(404, "NOT_FOUND")));
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const rowOf = (username: string) => document.querySelector<HTMLElement>(`tr[data-member-username="${username}"]`)!;
const dialogNamed = (name: string | RegExp) => screen.getByRole("dialog", { name });
const alertOf = (slot: string) => document.querySelector<HTMLElement>(`[data-slot=${slot}]`);

async function openAdd(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("button", { name: "구성원 추가" }));
  await screen.findByRole("dialog", { name: "구성원 추가" });
}

async function fillAdd(user: ReturnType<typeof userEvent.setup>, values: { username?: string; name?: string; role?: string; department?: string }) {
  const dialog = dialogNamed("구성원 추가");
  if (values.username) await user.type(within(dialog).getByRole("textbox", { name: /^아이디/ }), values.username);
  if (values.name) await user.type(within(dialog).getByRole("textbox", { name: /^이름/ }), values.name);
  if (values.role) await user.click(within(dialog).getByRole("radio", { name: values.role }));
  if (values.department) await user.type(within(dialog).getByRole("textbox", { name: /^부서/ }), values.department);
}

// ---- list -------------------------------------------------------------------------------------------------------
describe("list", () => {
  test("the rows the server sent are drawn with name, username, role, department and status, and nothing is read on mount", async () => {
    screenFor();
    await act(async () => {});
    expect(listPaths()).toEqual([]);
    expect(screen.getByRole("heading", { level: 1, name: "구성원" })).toBeTruthy();
    const row = within(rowOf("seoyeon.kim"));
    expect(row.getByRole("link", { name: "김서연" })).toBeTruthy();
    expect(row.getByText("seoyeon.kim", { selector: "td" })).toBeTruthy();
    expect(row.getByText("영업 담당", { selector: "td" })).toBeTruthy();
    expect(row.getByText("영업팀", { selector: "td" })).toBeTruthy();
    expect(row.getByText("사용")).toBeTruthy();
    expect(within(rowOf("jiho.han")).getByText("비활성")).toBeTruthy();
    expect(document.querySelector("[data-slot=pagination]")!.textContent).toContain("총 4명");
    expect(document.querySelector("[data-slot=list-status]")!.textContent).toContain("4명 · 12-10 09:30 기준");
  });

  // 이슈 #82: max-w-0만 있으면 자동 너비 표가 이름 열을 한 글자로 줄인다. jsdom은 배치를 계산하지 않아 클래스로 확인하고, 실제 폭은 E2E(a19-table-column-width)가 잰다.
  test("on a wide screen the name and department cells keep a width floor (min-w-32, min-w-24), so the auto-width table cannot shrink them to one character", async () => {
    screenFor();
    await act(async () => {});
    const cell = within(rowOf("seoyeon.kim")).getByRole("link", { name: "김서연" }).closest("td")!;
    expect(cell.className).toContain("md:min-w-32");
    expect(cell.className).toContain("md:max-w-48");
    expect(cell.className).toContain("md:w-48");
    expect(within(rowOf("seoyeon.kim")).getByText("영업팀", { selector: "td" }).className).toContain("min-w-24");
  });

  test("an active row has the three buttons, an inactive row only 「사용으로 바꾸기」, and the own row a sentence instead of buttons", () => {
    screenFor();
    const active = within(rowOf("seoyeon.kim"));
    expect(["김서연 역할 변경", "김서연 비밀번호 재설정", "김서연 비활성"].map((name) => active.getByRole("button", { name }).textContent)).toEqual([
      "역할 변경", "비밀번호 재설정", "비활성",
    ]);
    expect(within(rowOf("jiho.han")).getAllByRole("button").map((button) => button.textContent)).toEqual(["사용으로 바꾸기"]);
    const own = within(rowOf("junha.lee"));
    expect(own.queryAllByRole("button")).toEqual([]);
    expect(own.getByText("본인 계정은 역할과 상태를 바꿀 수 없습니다")).toBeTruthy();
    expect(own.getByText("(나)")).toBeTruthy();
    // 본인 이름은 바꿀 것이 없어 링크가 아니다.
    expect(own.queryByRole("link", { name: "이하준" })).toBeNull();
  });

  test("a public demo account has no buttons, only the reason, and its name is not a link on a wide screen", () => {
    screenFor();
    const row = within(rowOf("sales-a"));
    expect(row.queryAllByRole("button")).toEqual([]);
    expect(row.getByText("공개 데모 계정은 바꿀 수 없습니다")).toBeTruthy();
    expect(row.queryByRole("link", { name: "박도윤" })).toBeNull();
    expect(row.getByText("박도윤")).toBeTruthy();
  });

  test("the page head holds the one accent button [구성원 추가]", () => {
    screenFor();
    const buttons = screen.getAllByRole("button", { name: "구성원 추가" });
    expect(buttons).toHaveLength(1);
    expect(buttons[0].className).toContain("bg-accent");
  });

  test("a failed first read starts in the error state with [다시 시도]", async () => {
    const user = userEvent.setup();
    screenFor({ initial: { at, page: null, failure: { kind: "unavailable" } } });
    expect(screen.getByText("구성원 목록을 불러오지 못했습니다")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "다시 시도" }));
    expect(await screen.findByRole("link", { name: "김서연" })).toBeTruthy();
  });
});

// ---- 추가 -------------------------------------------------------------------------------------------------------
describe("add", () => {
  test("opens with the focus on the username, the subtitle and the department help; username, name and role are required", async () => {
    const user = userEvent.setup();
    screenFor();
    await openAdd(user);
    const dialog = dialogNamed("구성원 추가");
    expect(document.activeElement).toBe(within(dialog).getByRole("textbox", { name: /^아이디/ }));
    expect(within(dialog).getByText("추가하면 임시 비밀번호를 한 번 보여 줍니다.")).toBeTruthy();
    expect(within(dialog).getByText("목록에 보이는 표시용입니다. 권한은 역할이 정합니다.")).toBeTruthy();
    expect(within(dialog).getAllByText("필수")).toHaveLength(3);
    expect(within(dialog).getAllByRole("radio").map((radio) => (radio as HTMLInputElement).checked)).toEqual([false, false, false]);
    expect(within(dialog).getAllByRole("radio").map((radio) => radio.parentElement!.textContent)).toEqual(["관리자", "영업 담당", "창고 담당"]);
  });

  test("empty required fields send nothing, keep the focus on the pressed button and shake only the empty ones", async () => {
    const user = userEvent.setup();
    screenFor();
    await openAdd(user);
    const dialog = dialogNamed("구성원 추가");
    await user.type(within(dialog).getByRole("textbox", { name: /^이름/ }), "윤민지");
    const username = within(dialog).getByRole("textbox", { name: /^아이디/ });
    const shakeUsername = watchShake(username.closest("[data-shake]")!);
    const shakeName = watchShake(within(dialog).getByRole("textbox", { name: /^이름/ }).closest("[data-shake]")!);
    const button = within(dialog).getByRole("button", { name: "추가" });
    button.focus();
    await user.click(button);

    expect(sent()).toEqual([]);
    expect(document.activeElement).toBe(button);
    expect(username.getAttribute("aria-invalid")).toBe("true");
    expect(within(dialog).getByText("아이디를 입력하세요")).toBeTruthy();
    expect(within(dialog).getByText("역할을 고르세요")).toBeTruthy();
    expect(shakeUsername.count()).toBe(1);
    expect(shakeName.count()).toBe(0);
    shakeUsername.stop();
    shakeName.stop();
  });

  test("a username with characters the server refuses is stopped before sending", async () => {
    const user = userEvent.setup();
    screenFor();
    await openAdd(user);
    await fillAdd(user, { username: "민지 윤", name: "윤민지", role: "영업 담당" });
    await user.click(within(dialogNamed("구성원 추가")).getByRole("button", { name: "추가" }));
    expect(sent()).toEqual([]);
    expect(within(dialogNamed("구성원 추가")).getByText("아이디는 영문, 숫자, @ . + - _ 만 쓸 수 있습니다")).toBeTruthy();
  });

  test("a saved member sends the four fields with a key, reads the list again and shows the temporary password once", async () => {
    const user = userEvent.setup();
    screenFor();
    api.apiWrite.mockResolvedValue(ok({ ...minji, temporary_password: TEMP }, 201));
    await openAdd(user);
    await fillAdd(user, { username: " minji.yoon ", name: "윤민지", role: "영업 담당", department: "영업팀" });
    await user.click(within(dialogNamed("구성원 추가")).getByRole("button", { name: "추가" }));

    const secret = await screen.findByRole("dialog", { name: "임시 비밀번호가 만들어졌습니다" });
    expect(sent()).toHaveLength(1);
    expect(sent()[0]).toMatchObject({
      path: `/api/v1/organizations/${orgId}/members/`,
      method: "POST",
      body: { username: "minji.yoon", name: "윤민지", role: "SALES", department: "영업팀" },
    });
    expect(sent()[0].idempotencyKey).toMatch(/^[0-9a-f-]{36}$/);
    // 요청 본문과 쓰기 보관 어디에도 비밀번호가 없다.
    expect(JSON.stringify(sent()[0].body)).not.toContain(TEMP);
    expect(JSON.stringify({ ...localStorage })).not.toContain(TEMP);
    expect(within(secret).getByText("구성원을 추가했습니다")).toBeTruthy();
    expect(within(secret).getByText(/「윤민지」\(minji\.yoon\)님의 임시 비밀번호입니다\. 안전한 방법으로 직접 전달하세요\./)).toBeTruthy();
    expect(within(secret).getByText(TEMP).className).toContain("font-mono");
    expect(within(secret).getByText("이 비밀번호는 지금 한 번만 볼 수 있습니다")).toBeTruthy();
    expect(within(secret).getByText(/잃어버리면 목록에서 \[비밀번호 재설정\]으로 새로 만드세요\. 처음 로그인하면 비밀번호를 바꿔야 합니다\./)).toBeTruthy();
    // 열리면 포커스는 [복사]다. 버튼은 [복사]와 [닫기]뿐이다(X도 없다).
    expect(document.activeElement).toBe(within(secret).getByRole("button", { name: "복사" }));
    expect(within(secret).getAllByRole("button").map((button) => button.textContent)).toEqual(["복사", "닫기"]);
    await waitFor(() => expect(listPaths().length).toBeGreaterThan(0));
  });

  test("the temporary-password dialog does not close with Esc or a click outside, and 닫기 removes the password and returns the focus to [구성원 추가]", async () => {
    const user = userEvent.setup();
    screenFor();
    api.apiWrite.mockResolvedValue(ok({ ...minji, temporary_password: TEMP }, 201));
    await openAdd(user);
    await fillAdd(user, { username: "minji.yoon", name: "윤민지", role: "영업 담당" });
    await user.click(within(dialogNamed("구성원 추가")).getByRole("button", { name: "추가" }));
    await screen.findByRole("dialog", { name: "임시 비밀번호가 만들어졌습니다" });

    await user.keyboard("{Escape}");
    expect(screen.getByRole("dialog", { name: "임시 비밀번호가 만들어졌습니다" })).toBeTruthy();
    const overlay = document.querySelector("[data-slot=dialog-overlay]")!;
    await user.click(overlay);
    expect(screen.getByRole("dialog", { name: "임시 비밀번호가 만들어졌습니다" })).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "닫기" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(document.body.textContent).not.toContain(TEMP);
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "구성원 추가" })));
  });

  test("[복사] puts the password on the clipboard and says 「복사했습니다」", async () => {
    const user = userEvent.setup();
    screenFor();
    api.apiWrite.mockResolvedValue(ok({ ...minji, temporary_password: TEMP }, 201));
    await openAdd(user);
    await fillAdd(user, { username: "minji.yoon", name: "윤민지", role: "영업 담당" });
    await user.click(within(dialogNamed("구성원 추가")).getByRole("button", { name: "추가" }));
    await screen.findByRole("dialog", { name: "임시 비밀번호가 만들어졌습니다" });

    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    await user.click(screen.getByRole("button", { name: "복사" }));
    expect(writeText).toHaveBeenCalledWith(TEMP);
    expect(await screen.findByRole("button", { name: "복사했습니다" })).toBeTruthy();
  });

  test("409 USERNAME_ALREADY_EXISTS is a field error on the username, the input stays and the focus returns to the field", async () => {
    const user = userEvent.setup();
    screenFor();
    api.apiWrite.mockResolvedValue(problem(409, "USERNAME_ALREADY_EXISTS", { detail: "같은 아이디의 사용자가 이미 있습니다." }));
    await openAdd(user);
    await fillAdd(user, { username: "seoyeon.kim", name: "윤민지", role: "영업 담당" });
    await user.click(within(dialogNamed("구성원 추가")).getByRole("button", { name: "추가" }));

    const dialog = dialogNamed("구성원 추가");
    expect(await within(dialog).findByText("이미 쓰고 있는 아이디입니다")).toBeTruthy();
    const username = within(dialog).getByRole("textbox", { name: /^아이디/ }) as HTMLInputElement;
    expect(username.value).toBe("seoyeon.kim");
    expect(username.getAttribute("aria-invalid")).toBe("true");
    expect(document.activeElement).toBe(username);
    expect(alertOf("rejected-alert")).toBeNull();
    await user.type(username, "2");
    expect(within(dialog).queryByText("이미 쓰고 있는 아이디입니다")).toBeNull();
  });

  test("a retry whose answer was a replay has no password: the dialog says so and points at [비밀번호 재설정]", async () => {
    const user = userEvent.setup();
    screenFor();
    api.apiWrite.mockResolvedValueOnce(lost);
    await openAdd(user);
    await fillAdd(user, { username: "minji.yoon", name: "윤민지", role: "영업 담당" });
    await user.click(within(dialogNamed("구성원 추가")).getByRole("button", { name: "추가" }));
    const pending = await waitFor(() => {
      const node = alertOf("pending-member-alert");
      expect(node).not.toBeNull();
      return node!;
    });
    expect(pending.textContent).toContain("구성원 추가 결과를 아직 확인하지 못했습니다");

    api.apiWrite.mockResolvedValueOnce(ok({ ...minji, temporary_password: null }, 201));
    await user.click(within(pending).getByRole("button", { name: "결과 확인" }));

    const lostDialog = await screen.findByRole("dialog", { name: "구성원을 추가했습니다" });
    expect(alertOf("temporary-password-lost")!.textContent).toContain("임시 비밀번호가 남아 있지 않습니다");
    expect(alertOf("temporary-password-lost")!.textContent).toContain("[비밀번호 재설정]으로 새로 만드세요");
    expect(within(lostDialog).queryByRole("button", { name: "복사" })).toBeNull();
    const [first, second] = sent();
    expect(second.idempotencyKey).toBe(first.idempotencyKey);
  });

  test("a 201 whose body cannot be read says the result is unknown, reads the list again and keeps [추가] off", async () => {
    const user = userEvent.setup();
    screenFor();
    api.apiWrite.mockResolvedValue(ok({ oops: true }, 201));
    await openAdd(user);
    await fillAdd(user, { username: "minji.yoon", name: "윤민지", role: "영업 담당" });
    await user.click(within(dialogNamed("구성원 추가")).getByRole("button", { name: "추가" }));

    const alert = await waitFor(() => {
      const node = alertOf("member-unreadable-alert");
      expect(node).not.toBeNull();
      return node!;
    });
    expect(alert.textContent).toContain("서버의 응답을 읽지 못했습니다");
    expect(alert.textContent).toContain("[비밀번호 재설정]");
    expect(within(dialogNamed("구성원 추가")).getByRole("button", { name: "추가" }).hasAttribute("disabled")).toBe(true);
    expect(screen.queryByRole("dialog", { name: "임시 비밀번호가 만들어졌습니다" })).toBeNull();
    await waitFor(() => expect(listPaths().length).toBeGreaterThan(0));
    expect(sent()).toHaveLength(1);
  });

  test("closing with input asks before discarding", async () => {
    const user = userEvent.setup();
    screenFor();
    await openAdd(user);
    await fillAdd(user, { username: "minji.yoon", name: "윤민지" });
    await user.click(within(dialogNamed("구성원 추가")).getByRole("button", { name: "취소" }));
    const ask = await screen.findByRole("alertdialog", { name: "저장하지 않은 입력을 버릴까요?" });
    expect(ask.textContent).toContain("이 창을 닫으면 입력 중인 구성원(윤민지 · minji.yoon)이 사라집니다.");
    await user.click(within(ask).getByRole("button", { name: "입력 버리고 닫기" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "구성원 추가" })).toBeNull());
    expect(sent()).toEqual([]);
  });
});

// ---- 역할 변경 ---------------------------------------------------------------------------------------------------
describe("role change", () => {
  test("the name link opens the role dialog with the current role selected and the effect sentence", async () => {
    const user = userEvent.setup();
    screenFor();
    await user.click(within(rowOf("seoyeon.kim")).getByRole("link", { name: "김서연" }));
    const dialog = await screen.findByRole("dialog", { name: "김서연 님의 역할을 바꿉니다" });
    expect(within(dialog).getByRole("radio", { name: "영업 담당" })).toHaveProperty("checked", true);
    expect(within(dialog).getByText("다음 요청부터 바로 반영됩니다. 지금 로그인해 있는 화면에도 바로 적용됩니다.")).toBeTruthy();
    expect(document.activeElement).toBe(within(dialog).getByRole("radio", { name: "영업 담당" }));
  });

  test("saving sends only the role, closes, reads the list again and says so", async () => {
    const user = userEvent.setup();
    screenFor();
    api.apiWrite.mockResolvedValue(ok(rawRow({ ...seoyeon, role: "WAREHOUSE" })));
    await user.click(within(rowOf("seoyeon.kim")).getByRole("button", { name: "김서연 역할 변경" }));
    const dialog = await screen.findByRole("dialog", { name: "김서연 님의 역할을 바꿉니다" });
    await user.click(within(dialog).getByRole("radio", { name: "창고 담당" }));
    await user.click(within(dialog).getByRole("button", { name: "역할 바꾸기" }));

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(sent()).toHaveLength(1);
    expect(sent()[0]).toMatchObject({ path: `/api/v1/organizations/${orgId}/members/12/`, method: "PATCH", body: { role: "WAREHOUSE" } });
    expect(await screen.findByText("김서연 님의 역할을 바꿨습니다")).toBeTruthy();
    await waitFor(() => expect(listPaths().length).toBeGreaterThan(0));
    await waitFor(() => expect(document.activeElement).toBe(within(rowOf("seoyeon.kim")).getByRole("button", { name: "김서연 역할 변경" })));
  });

  test("saving the same role sends nothing and closes", async () => {
    const user = userEvent.setup();
    screenFor();
    await user.click(within(rowOf("seoyeon.kim")).getByRole("link", { name: "김서연" }));
    const dialog = await screen.findByRole("dialog", { name: "김서연 님의 역할을 바꿉니다" });
    await user.click(within(dialog).getByRole("button", { name: "역할 바꾸기" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(sent()).toEqual([]);
  });

  test("403 CANNOT_CHANGE_SELF shows the server's words and leaves only [취소]", async () => {
    const user = userEvent.setup();
    screenFor();
    api.apiWrite.mockResolvedValue(
      problem(403, "CANNOT_CHANGE_SELF", {
        title: "본인 계정은 바꿀 수 없습니다",
        detail: "조직에 관리자가 없어지지 않도록 자기 자신의 역할, 상태, 비밀번호는 이 화면에서 바꿀 수 없습니다.",
      }),
    );
    await user.click(within(rowOf("seoyeon.kim")).getByRole("link", { name: "김서연" }));
    const dialog = await screen.findByRole("dialog", { name: "김서연 님의 역할을 바꿉니다" });
    await user.click(within(dialog).getByRole("radio", { name: "관리자" }));
    await user.click(within(dialog).getByRole("button", { name: "역할 바꾸기" }));

    const alert = await waitFor(() => {
      const node = alertOf("member-blocked-alert");
      expect(node).not.toBeNull();
      return node!;
    });
    expect(alert.textContent).toContain("본인 계정은 바꿀 수 없습니다");
    expect(alert.textContent).toContain("CANNOT_CHANGE_SELF");
    expect(within(dialog).queryByRole("button", { name: "역할 바꾸기" })).toBeNull();
    expect(within(dialog).getByRole("button", { name: "취소" })).toBeTruthy();
  });

  test("403 ROLE_REQUIRED (demoted while the screen was open) says only admins manage members", async () => {
    const user = userEvent.setup();
    screenFor();
    api.apiWrite.mockResolvedValue(problem(403, "ROLE_REQUIRED"));
    await user.click(within(rowOf("seoyeon.kim")).getByRole("link", { name: "김서연" }));
    const dialog = await screen.findByRole("dialog", { name: "김서연 님의 역할을 바꿉니다" });
    await user.click(within(dialog).getByRole("radio", { name: "관리자" }));
    await user.click(within(dialog).getByRole("button", { name: "역할 바꾸기" }));
    expect(await within(dialog).findByText("구성원 관리는 관리자만 할 수 있습니다.")).toBeTruthy();
  });

  test("404 says the member is gone, locks the save and reads the list again", async () => {
    const user = userEvent.setup();
    screenFor();
    api.apiWrite.mockResolvedValue(problem(404, "NOT_FOUND"));
    await user.click(within(rowOf("seoyeon.kim")).getByRole("link", { name: "김서연" }));
    const dialog = await screen.findByRole("dialog", { name: "김서연 님의 역할을 바꿉니다" });
    await user.click(within(dialog).getByRole("radio", { name: "관리자" }));
    await user.click(within(dialog).getByRole("button", { name: "역할 바꾸기" }));
    expect(await within(dialog).findByText("이 구성원을 찾을 수 없습니다.")).toBeTruthy();
    expect(within(dialog).getByRole("button", { name: "역할 바꾸기" }).hasAttribute("disabled")).toBe(true);
    await waitFor(() => expect(listPaths().length).toBeGreaterThan(0));
  });
});

// ---- 비활성, 사용으로 바꾸기, 비밀번호 재설정 ----------------------------------------------------------------------
describe("confirmations", () => {
  test("[비활성] asks first: alertdialog, the focus on [돌아가기], the effect sentences, a danger confirm", async () => {
    const user = userEvent.setup();
    screenFor();
    await user.click(within(rowOf("seoyeon.kim")).getByRole("button", { name: "김서연 비활성" }));
    const ask = await screen.findByRole("alertdialog", { name: "김서연(seoyeon.kim) 님을 비활성으로 바꿀까요?" });
    expect(within(ask).getByText(/이 조직의 로그인만 막습니다\. 이력은 그대로 남고 다른 조직의 접근은 바뀌지 않습니다\. 지금 로그인해 있는 화면에도 바로 적용됩니다\./)).toBeTruthy();
    expect(document.activeElement).toBe(within(ask).getByRole("button", { name: "돌아가기" }));
    expect(within(ask).getByRole("button", { name: "비활성으로 바꾸기" }).className).toContain("bg-danger-solid");
    await user.click(within(ask).getByRole("button", { name: "돌아가기" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(sent()).toEqual([]);
    await waitFor(() => expect(document.activeElement).toBe(within(rowOf("seoyeon.kim")).getByRole("button", { name: "김서연 비활성" })));
  });

  test("confirming sends is_active false, closes and says so", async () => {
    const user = userEvent.setup();
    screenFor();
    api.apiWrite.mockResolvedValue(ok(rawRow({ ...seoyeon, isActive: false })));
    await user.click(within(rowOf("seoyeon.kim")).getByRole("button", { name: "김서연 비활성" }));
    await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "비활성으로 바꾸기" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(sent()[0]).toMatchObject({ path: `/api/v1/organizations/${orgId}/members/12/`, method: "PATCH", body: { is_active: false } });
    expect(await screen.findByText("김서연 님을 비활성으로 바꿨습니다")).toBeTruthy();
  });

  test("403 CANNOT_CHANGE_SELF on a stale screen shows the alert and only [돌아가기]", async () => {
    const user = userEvent.setup();
    screenFor();
    api.apiWrite.mockResolvedValue(
      problem(403, "CANNOT_CHANGE_SELF", { title: "본인 계정은 바꿀 수 없습니다", detail: "자기 자신의 역할과 상태는 바꿀 수 없습니다." }),
    );
    await user.click(within(rowOf("seoyeon.kim")).getByRole("button", { name: "김서연 비활성" }));
    const ask = await screen.findByRole("alertdialog");
    await user.click(within(ask).getByRole("button", { name: "비활성으로 바꾸기" }));
    await waitFor(() => expect(alertOf("member-blocked-alert")).not.toBeNull());
    expect(within(ask).queryByRole("button", { name: "비활성으로 바꾸기" })).toBeNull();
    expect(within(ask).getByRole("button", { name: "돌아가기" })).toBeTruthy();
  });

  test("[사용으로 바꾸기] asks, then sends is_active true", async () => {
    const user = userEvent.setup();
    screenFor();
    api.apiWrite.mockResolvedValue(ok(rawRow({ ...jiho, isActive: true })));
    await user.click(within(rowOf("jiho.han")).getByRole("button", { name: "한지호 사용으로 바꾸기" }));
    const ask = await screen.findByRole("alertdialog", { name: "한지호(jiho.han) 님을 사용으로 바꿀까요?" });
    await user.click(within(ask).getByRole("button", { name: "사용으로 바꾸기" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(sent()[0]).toMatchObject({ path: `/api/v1/organizations/${orgId}/members/13/`, method: "PATCH", body: { is_active: true } });
    expect(await screen.findByText("한지호 님을 사용으로 바꿨습니다")).toBeTruthy();
  });

  test("[비밀번호 재설정] asks, posts to reset-password and shows the new password in the same dialog with its own subtitle", async () => {
    const user = userEvent.setup();
    screenFor();
    api.apiWrite.mockResolvedValue(ok({ ...rawRow(seoyeon), temporary_password: TEMP }));
    await user.click(within(rowOf("seoyeon.kim")).getByRole("button", { name: "김서연 비밀번호 재설정" }));
    const ask = await screen.findByRole("alertdialog", { name: "김서연(seoyeon.kim) 님의 비밀번호를 다시 만들까요?" });
    await user.click(within(ask).getByRole("button", { name: "다시 만들기" }));

    const secret = await screen.findByRole("dialog", { name: "임시 비밀번호가 만들어졌습니다" });
    expect(sent()[0]).toMatchObject({ path: `/api/v1/organizations/${orgId}/members/12/reset-password/`, method: "POST" });
    expect(within(secret).getByText("비밀번호를 다시 만들었습니다")).toBeTruthy();
    expect(within(secret).getByText(TEMP)).toBeTruthy();
    await user.click(within(secret).getByRole("button", { name: "닫기" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(document.body.textContent).not.toContain(TEMP);
  });

  test("403 MEMBER_SHARED_ACCOUNT on a reset shows the server's explanation and only [돌아가기]; nothing is shown as a password", async () => {
    const user = userEvent.setup();
    screenFor();
    api.apiWrite.mockResolvedValue(
      problem(403, "MEMBER_SHARED_ACCOUNT", {
        title: "다른 조직에도 속한 계정입니다",
        detail: "이 계정은 다른 조직에도 속해 있어 비밀번호를 한 조직의 관리자가 바꿀 수 없습니다.",
      }),
    );
    await user.click(within(rowOf("seoyeon.kim")).getByRole("button", { name: "김서연 비밀번호 재설정" }));
    const ask = await screen.findByRole("alertdialog");
    await user.click(within(ask).getByRole("button", { name: "다시 만들기" }));
    const alert = await waitFor(() => {
      const node = alertOf("member-blocked-alert");
      expect(node).not.toBeNull();
      return node!;
    });
    expect(alert.textContent).toContain("다른 조직에도 속한 계정입니다");
    expect(alert.textContent).toContain("한 조직의 관리자가 바꿀 수 없습니다");
    expect(alert.textContent).toContain("MEMBER_SHARED_ACCOUNT");
    expect(within(ask).queryByRole("button", { name: "다시 만들기" })).toBeNull();
    expect(within(ask).getByRole("button", { name: "돌아가기" })).toBeTruthy();
    expect(screen.queryByRole("dialog", { name: "임시 비밀번호가 만들어졌습니다" })).toBeNull();
  });

  test("403 DEMO_ACCOUNT_PROTECTED from a stale screen shows the same explanation", async () => {
    const user = userEvent.setup();
    screenFor();
    api.apiWrite.mockResolvedValue(
      problem(403, "DEMO_ACCOUNT_PROTECTED", { title: "공개 데모 계정은 바꿀 수 없습니다", detail: "새 구성원을 추가해서 해 보세요." }),
    );
    await user.click(within(rowOf("seoyeon.kim")).getByRole("button", { name: "김서연 비활성" }));
    await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "비활성으로 바꾸기" }));
    const alert = await waitFor(() => {
      const node = alertOf("member-blocked-alert");
      expect(node).not.toBeNull();
      return node!;
    });
    expect(alert.textContent).toContain("DEMO_ACCOUNT_PROTECTED");
  });

  test("a reset whose 200 body cannot be read says so and reads the list again", async () => {
    const user = userEvent.setup();
    screenFor();
    api.apiWrite.mockResolvedValue(ok({ nothing: "useful" }));
    await user.click(within(rowOf("seoyeon.kim")).getByRole("button", { name: "김서연 비밀번호 재설정" }));
    const ask = await screen.findByRole("alertdialog");
    await user.click(within(ask).getByRole("button", { name: "다시 만들기" }));
    await waitFor(() => expect(alertOf("member-unreadable-alert")).not.toBeNull());
    expect(within(ask).getByRole("button", { name: "다시 만들기" }).hasAttribute("disabled")).toBe(true);
    await waitFor(() => expect(listPaths().length).toBeGreaterThan(0));
  });

  test("a request with no answer on a confirmation locks it and offers [결과 확인] once with the same key", async () => {
    const user = userEvent.setup();
    screenFor();
    api.apiWrite.mockResolvedValueOnce(lost);
    await user.click(within(rowOf("seoyeon.kim")).getByRole("button", { name: "김서연 비활성" }));
    await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "비활성으로 바꾸기" }));
    const pending = await waitFor(() => {
      const node = alertOf("pending-member-alert");
      expect(node).not.toBeNull();
      return node!;
    });
    api.apiWrite.mockResolvedValueOnce(ok(rawRow({ ...seoyeon, isActive: false })));
    await user.click(within(pending).getByRole("button", { name: "결과 확인" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    const [first, second] = sent();
    expect(second.idempotencyKey).toBe(first.idempotencyKey);
    expect(second.body).toEqual(first.body);
  });
});

// ---- 390px ------------------------------------------------------------------------------------------------------
describe("390px", () => {
  test("a row opens the management sheet with the three actions, and the confirmation is a full-screen sheet too", async () => {
    narrowViewport();
    const user = userEvent.setup();
    screenFor();
    await user.click(within(rowOf("seoyeon.kim")).getByRole("link", { name: "김서연" }));
    const sheet = await screen.findByRole("dialog", { name: "김서연(seoyeon.kim)" });
    expect(within(sheet).getAllByRole("button").map((button) => button.getAttribute("aria-label") ?? button.textContent)).toEqual(["닫기", "역할 변경", "비밀번호 재설정", "비활성"]);
    await user.click(within(sheet).getByRole("button", { name: "비활성" }));
    const ask = await screen.findByRole("dialog", { name: "김서연(seoyeon.kim) 님을 비활성으로 바꿀까요?" });
    expect(ask.getAttribute("data-slot")).toBe("member-confirm-dialog");
    expect(ask.getAttribute("data-side")).toBe("bottom");
  });

  test("a public demo account's sheet explains it and offers no action", async () => {
    narrowViewport();
    const user = userEvent.setup();
    screenFor();
    await user.click(within(rowOf("sales-a")).getByRole("link", { name: "박도윤" }));
    const sheet = await screen.findByRole("dialog", { name: "박도윤(sales-a)" });
    expect(within(sheet).getByText("공개 데모 계정은 바꿀 수 없습니다. 새 구성원을 추가해서 해 보세요.")).toBeTruthy();
    expect(within(sheet).getAllByRole("button").map((button) => button.getAttribute("aria-label") ?? button.textContent)).toEqual(["닫기"]);
  });

  test("the own row's sheet says the account cannot be changed and offers no action", async () => {
    narrowViewport();
    const user = userEvent.setup();
    screenFor();
    await user.click(within(rowOf("junha.lee")).getByRole("link", { name: "이하준" }));
    const sheet = await screen.findByRole("dialog", { name: "이하준(junha.lee)" });
    expect(within(sheet).getByText("본인 계정은 역할과 상태를 바꿀 수 없습니다")).toBeTruthy();
    expect(within(sheet).getAllByRole("button").map((button) => button.getAttribute("aria-label") ?? button.textContent)).toEqual(["닫기"]);
  });

  test("the add sheet is full screen and the temporary-password sheet has no X, only 복사 and 닫기", async () => {
    narrowViewport();
    const user = userEvent.setup();
    screenFor();
    api.apiWrite.mockResolvedValue(ok({ ...minji, temporary_password: TEMP }, 201));
    await user.click(screen.getByRole("button", { name: "구성원 추가" }));
    const sheet = await screen.findByRole("dialog", { name: "구성원 추가" });
    expect(sheet.getAttribute("data-side")).toBe("bottom");
    await fillAdd(user, { username: "minji.yoon", name: "윤민지", role: "영업 담당" });
    await user.click(within(sheet).getByRole("button", { name: "추가" }));
    const secret = await screen.findByRole("dialog", { name: "임시 비밀번호가 만들어졌습니다" });
    expect(within(secret).getAllByRole("button").map((button) => button.textContent)).toEqual(["복사", "닫기"]);
    expect(within(secret).queryByRole("button", { name: "닫기" })?.getAttribute("aria-label")).toBeNull();
  });
});
