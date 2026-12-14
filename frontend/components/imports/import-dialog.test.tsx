import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

const api = vi.hoisted(() => ({ apiUpload: vi.fn() }));
vi.mock("@/lib/api", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/api")>()), ...api }));

import { ShellContext } from "@/components/app-shell/shell-context";
import type { ApiResult } from "@/lib/api";
import type { ImportKind } from "@/lib/erp";
import { AuthRequiredContext } from "@/lib/query";
import { ImportDialog } from "./import-dialog";

// ERP-S18 일괄 등록 대화상자 (SB-ERP-S18-1440, -validation, -result, -390). 서버 통신(apiUpload)은 가짜다.

const orgId = "org-1";
const ok = (data: unknown, status = 200): ApiResult => ({ kind: "success", status, data }) as ApiResult;
function problem(status: number, code: string, extra: Record<string, unknown> = {}): ApiResult {
  return { kind: "problem", problem: { status, code, requestId: "req-1", ...extra } } as ApiResult;
}
const lost: ApiResult = { kind: "unavailable" };

const previewBody = (kind: ImportKind, overrides: Record<string, unknown> = {}) => ({
  kind, dry_run: true, row_count: 120, create_count: 120, error_count: 0, errors: [], ...overrides,
});
const errorRows = (count: number) =>
  Array.from({ length: count }, (_, index) => ({ row: index + 2, column: "SKU", field: `${index + 2}행 SKU`, message: `이미 등록된 SKU입니다(SKU-${index})` }));

let route: (path: string, options: { file: File; idempotencyKey?: string }) => ApiResult | Promise<ApiResult>;
const onImported = vi.fn();
const onOpenChange = vi.fn();
const onAuthRequired = vi.fn();

function calls() {
  return api.apiUpload.mock.calls.map(([path, options]) => ({ path: String(path), ...(options as { file: File; idempotencyKey?: string }) }));
}

function mount(kind: ImportKind = "products") {
  const shell = { organization: { id: orgId, name: "한빛리빙(가상)", role: "ADMIN" as const }, canSwitch: false, userId: "user-1", displayName: "이하준" };
  return render(
    <AuthRequiredContext.Provider value={onAuthRequired}>
      <ShellContext.Provider value={shell}>
        <ImportDialog kind={kind} open onOpenChange={onOpenChange} onCloseAutoFocus={() => {}} onImported={onImported} />
      </ShellContext.Provider>
    </AuthRequiredContext.Provider>,
  );
}

beforeEach(() => {
  api.apiUpload.mockReset();
  onImported.mockReset();
  onOpenChange.mockReset();
  onAuthRequired.mockReset();
  route = (path) => (path.includes("dry_run=1") ? ok(previewBody("products")) : ok({ kind: "products", created_count: 120 }, 201));
  api.apiUpload.mockImplementation(async (path: string, options: { file: File; idempotencyKey?: string }) => route(path, options));
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const dialog = () => screen.getByRole("dialog");
const fileBox = () => document.querySelector<HTMLInputElement>("input[type=file]")!;
const file = (name = "상품_일괄등록.xlsx", size = 1.4 * 1024 * 1024) => {
  const made = new File(["x"], name);
  Object.defineProperty(made, "size", { value: size });
  return made;
};
const button = (name: string | RegExp) => within(dialog()).getByRole("button", { name });
const alertOf = (slot: string) => document.querySelector<HTMLElement>(`[data-slot=${slot}]`);

async function pick(user: ReturnType<typeof userEvent.setup>, picked = file()) {
  await user.upload(fileBox(), picked);
}

describe("1 / 3 파일 선택", () => {
  test("제목, 부제, 단계, 안내, 한도, [양식 받기]와 열 안내, 꺼진 [등록]", () => {
    mount();
    expect(screen.getByRole("dialog", { name: "상품 일괄 등록" })).toBeTruthy();
    expect(within(dialog()).getByText("엑셀(xlsx) 또는 CSV 파일로 한 번에 등록합니다")).toBeTruthy();
    expect(within(dialog()).getByText("1 / 3 · 파일 선택")).toBeTruthy();
    expect(within(dialog()).getByText(/양식에 맞춰 채운 파일을 고르세요\. 파일을 고르면 저장하지 않고 먼저 검사합니다\. 오류가 하나라도 있으면 아무것도 등록하지 않습니다\./)).toBeTruthy();
    expect(within(dialog()).getByText("xlsx 또는 CSV · 2MB 이하 · 데이터 1,000행까지")).toBeTruthy();
    const link = within(dialog()).getByRole("link", { name: "양식 받기" }) as HTMLAnchorElement;
    expect(link.getAttribute("href")).toBe("/api/v1/organizations/org-1/products/import/template/");
    expect(within(dialog()).getByText("(xlsx · 열: SKU, 상품명, 기본 판매가, 기본 매입가, 안전재고)")).toBeTruthy();
    expect((button("등록") as HTMLButtonElement).disabled).toBe(true);
    expect(fileBox().accept).toContain(".xlsx");
    // 이름은 「파일」 라벨이 주고 한도는 설명으로 읽힌다.
    expect(screen.getByLabelText("파일")).toBe(fileBox());
    expect(fileBox().getAttribute("aria-describedby")).toBeTruthy();
    expect(api.apiUpload).not.toHaveBeenCalled();
  });

  test("거래처는 같은 대화상자의 제목과 열 안내만 다르다", () => {
    mount("customers");
    expect(screen.getByRole("dialog", { name: "거래처 일괄 등록" })).toBeTruthy();
    expect(within(dialog()).getByRole("link", { name: "양식 받기" }).getAttribute("href")).toBe("/api/v1/organizations/org-1/customers/import/template/");
    expect(within(dialog()).getByText("(xlsx · 열: 이름, 담당자, 연락처 메모)")).toBeTruthy();
  });

  test("파일을 고르면 곧바로 저장 없이 검사한다: 읽는 동안 버튼이 busy이고 이름이 보인다", async () => {
    const user = userEvent.setup();
    let release: (result: ApiResult) => void = () => {};
    route = () => new Promise<ApiResult>((resolve) => (release = resolve));
    mount();
    await pick(user);
    await waitFor(() => expect(fileBox().getAttribute("aria-busy")).toBe("true"));
    expect(within(dialog()).getByText("1 / 3 · 파일 읽는 중")).toBeTruthy();
    expect(document.querySelector("[data-slot=file-input-face]")!.textContent).toBe("파일 읽는 중");
    expect(within(dialog()).getByText("상품_일괄등록.xlsx")).toBeTruthy();
    expect(screen.getByRole("status", { name: "" }).textContent).toBe("상품_일괄등록.xlsx 파일을 읽는 중입니다");
    expect(calls()).toHaveLength(1);
    expect(calls()[0].path).toBe("/api/v1/organizations/org-1/products/import/?dry_run=1");
    expect(calls()[0].idempotencyKey).toBeUndefined();
    expect((button("등록") as HTMLButtonElement).disabled).toBe(true);
    await act(async () => release(ok(previewBody("products"))));
    await waitFor(() => expect(within(dialog()).getByText("2 / 3 · 검증 결과")).toBeTruthy());
  });

  test("2MB를 넘는 파일은 보내지 않고 같은 문구의 알림을 보인다", async () => {
    const user = userEvent.setup();
    mount();
    await pick(user, file("큰파일.xlsx", 2 * 1024 * 1024 + 1));
    const alert = alertOf("import-file-alert")!;
    expect(within(alert).getByText("파일이 너무 큽니다")).toBeTruthy();
    expect(alert.textContent).toContain("2MB 이하의 파일만 올릴 수 있습니다. 데이터는 1,000행까지입니다. 파일을 나누어 올려 주세요.");
    expect(api.apiUpload).not.toHaveBeenCalled();
    expect(within(dialog()).getByText("1 / 3 · 파일 선택")).toBeTruthy();
    // 포커스는 [다른 파일 선택]에 남는다(알림은 role=alert가 읽는다).
    expect(document.activeElement).toBe(fileBox());
  });

  test("서버의 파일 오류(code)가 알림 제목이 되고 본문은 서버 문장이다. 오류 표는 없다", async () => {
    const user = userEvent.setup();
    route = () => problem(400, "INVALID_INPUT", { errors: [{ field: "/file", message: "머리글이 양식과 다릅니다. 첫 줄은 정확히 다음 순서여야 합니다: SKU, 상품명", code: "FILE_HEADER" }] });
    mount();
    await pick(user, file("재고목록_옛양식.xlsx"));
    const alert = await waitFor(() => alertOf("import-file-alert")!);
    expect(alert).toBeTruthy();
    expect(within(alert).getByText("파일 머리글이 양식과 다릅니다")).toBeTruthy();
    expect(alert.textContent).toContain("머리글이 양식과 다릅니다. 첫 줄은 정확히 다음 순서여야 합니다");
    expect(alert.textContent).toContain("req-1");
    expect(within(dialog()).queryByRole("region", { name: "검증 오류" })).toBeNull();
    expect(within(dialog()).getByText("1 / 3 · 파일 선택")).toBeTruthy();
    // 파일 이름은 남고 버튼은 「다른 파일 선택」이다.
    expect(within(dialog()).getByText("재고목록_옛양식.xlsx")).toBeTruthy();
    expect(document.querySelector("[data-slot=file-input-face]")!.textContent).toBe("다른 파일 선택");
  });

  test("검사 요청이 가지 못하면 읽기이므로 [다시 검사]가 같은 파일을 다시 보낸다", async () => {
    const user = userEvent.setup();
    route = () => lost;
    mount();
    await pick(user);
    const alert = await waitFor(() => alertOf("import-check-lost")!);
    expect(alert.textContent).toContain("검사는 아무것도 저장하지 않습니다");
    route = () => ok(previewBody("products"));
    await user.click(within(alert).getByRole("button", { name: "다시 검사" }));
    await waitFor(() => expect(within(dialog()).getByText("2 / 3 · 검증 결과")).toBeTruthy());
    expect(calls()).toHaveLength(2);
    expect(calls()[1].file).toBe(calls()[0].file);
  });
});

describe("2 / 3 검증 결과", () => {
  test("오류가 없으면 건수를 말하고 [등록]이 켜진다", async () => {
    const user = userEvent.setup();
    mount();
    await pick(user, file("상품_일괄등록_수정.xlsx", 1.3 * 1024 * 1024));
    await waitFor(() => expect(within(dialog()).getByText("2 / 3 · 검증 결과")).toBeTruthy());
    const summary = document.querySelector("[data-slot=import-summary]")!;
    expect(summary.textContent).toBe("오류 없음 · 상품 120개를 등록할 수 있습니다.");
    expect(within(dialog()).getByText(/1\.3MB/)).toBeTruthy();
    expect(document.querySelector("[data-slot=file-input-face]")!.textContent).toBe("다른 파일 선택");
    expect((button("등록") as HTMLButtonElement).disabled).toBe(false);
    expect(within(dialog()).queryByRole("region", { name: "검증 오류" })).toBeNull();
    // 안내와 [양식 받기]는 이 단계에서 접힌다.
    expect(within(dialog()).queryByRole("link", { name: "양식 받기" })).toBeNull();
  });

  test("오류가 있으면 행 · 열 · 내용 표(50개까지)와 「외 n개」, 꺼진 [등록]", async () => {
    const user = userEvent.setup();
    route = () => ok(previewBody("products", { create_count: 0, error_count: 62, errors: errorRows(50) }));
    mount();
    await pick(user);
    await waitFor(() => expect(document.querySelector("[data-slot=import-summary]")).toBeTruthy());
    expect(document.querySelector("[data-slot=import-summary]")!.textContent).toBe("오류 62개 · 데이터 120행 · 아무것도 등록하지 않았습니다. 고친 파일을 다시 올려 주세요.");
    const table = within(dialog()).getByRole("region", { name: "검증 오류" });
    expect(within(table).getAllByRole("columnheader").map((head) => head.textContent)).toEqual(["행", "열", "내용"]);
    const rows = within(table).getAllByRole("row");
    expect(rows).toHaveLength(51);
    expect([...rows[1].querySelectorAll("td")].map((cell) => cell.textContent)).toEqual(["2", "SKU", "이미 등록된 SKU입니다(SKU-0)"]);
    expect(table.getAttribute("tabindex")).toBe("0");
    expect(document.querySelector("[data-slot=import-overflow]")!.textContent).toBe("오류 62개 중 50개까지 표시합니다 · 외 12개");
    expect((button("등록") as HTMLButtonElement).disabled).toBe(true);
  });

  test("[다른 파일 선택]으로 고친 파일을 다시 고르면 같은 단계에서 새 결과로 바뀐다", async () => {
    const user = userEvent.setup();
    route = () => ok(previewBody("products", { create_count: 0, error_count: 1, errors: errorRows(1) }));
    mount();
    await pick(user);
    await waitFor(() => expect(document.querySelector("[data-slot=import-errors]")).toBeTruthy());
    route = () => ok(previewBody("products"));
    await pick(user, file("고친파일.xlsx"));
    await waitFor(() => expect(document.querySelector("[data-slot=import-summary]")!.textContent).toContain("오류 없음"));
    expect(document.querySelector("[data-slot=import-errors]")).toBeNull();
    expect(within(dialog()).getByText(/고친파일\.xlsx/)).toBeTruthy();
    expect(calls()).toHaveLength(2);
  });

  test("거래처의 요약은 곳을 쓴다", async () => {
    const user = userEvent.setup();
    route = () => ok(previewBody("customers", { row_count: 23, create_count: 23 }));
    mount("customers");
    await pick(user);
    await waitFor(() => expect(document.querySelector("[data-slot=import-summary]")!.textContent).toBe("오류 없음 · 거래처 23곳을 등록할 수 있습니다."));
  });
});

async function toChecked(user: ReturnType<typeof userEvent.setup>) {
  await pick(user);
  await waitFor(() => expect(within(dialog()).getByText("2 / 3 · 검증 결과")).toBeTruthy());
}

describe("3 / 3 등록", () => {
  test("[등록]은 같은 파일에 Idempotency-Key(UUID)를 붙여 보내고, 보내는 동안 잠기며 Esc도 닫지 않는다", async () => {
    const user = userEvent.setup();
    mount();
    await toChecked(user);
    let release: (result: ApiResult) => void = () => {};
    route = () => new Promise<ApiResult>((resolve) => (release = resolve));
    await user.click(button("등록"));
    await waitFor(() => expect(within(dialog()).getByText("3 / 3 · 등록 중")).toBeTruthy());
    const apply = calls()[1];
    expect(apply.path).toBe("/api/v1/organizations/org-1/products/import/");
    expect(apply.idempotencyKey).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(apply.file).toBe(calls()[0].file);
    expect(button("등록 중").getAttribute("aria-busy")).toBe("true");
    expect(fileBox().disabled).toBe(true);
    expect(button("취소").getAttribute("aria-disabled")).toBe("true");
    await user.keyboard("{Escape}");
    await user.click(button("취소"));
    expect(onOpenChange).not.toHaveBeenCalled();
    await act(async () => release(ok({ kind: "products", created_count: 120 }, 201)));
    await waitFor(() => expect(alertOf("import-done")).toBeTruthy());
  });

  test("성공은 요약 알림과 [닫기]이고 닫으면 목록을 다시 읽도록 알린다", async () => {
    const user = userEvent.setup();
    mount();
    await toChecked(user);
    await user.click(button("등록"));
    const done = await waitFor(() => alertOf("import-done")!);
    expect(within(done).getByText("상품 120개를 등록했습니다")).toBeTruthy();
    expect(done.textContent).toContain("상품 목록에서 확인할 수 있습니다. 재고는 입고 · 재고 조정으로 채웁니다.");
    expect(done.getAttribute("role")).toBe("status");
    expect(within(dialog()).getByText("3 / 3 · 등록 결과")).toBeTruthy();
    expect(within(dialog()).queryByRole("button", { name: "등록" })).toBeNull();
    const close = button("닫기");
    expect(document.activeElement).toBe(close);
    // [닫기]가 이 단계의 accent 버튼이다(SB-ERP-S18-1440-result 2번).
    expect(close.className).toContain("bg-accent");
    expect(onImported).not.toHaveBeenCalled();
    await user.click(close);
    expect(onImported).toHaveBeenCalledWith({ kind: "products", createdCount: 120 });
  });

  test("409 IMPORT_CONFLICT는 알림과 [처음으로]이고, 처음으로는 1단계로 돌려 파일을 다시 고르게 한다", async () => {
    const user = userEvent.setup();
    mount();
    await toChecked(user);
    route = () => problem(409, "IMPORT_CONFLICT");
    await user.click(button("등록"));
    const alert = await waitFor(() => alertOf("import-conflict")!);
    expect(within(alert).getByText("다른 곳에서 같은 SKU가 먼저 등록됐습니다")).toBeTruthy();
    expect(alert.textContent).toContain("파일의 SKU 중 일부를 방금 다른 사람이 등록했습니다. 아무것도 등록하지 않았습니다. 처음부터 다시 올려 주세요.");
    expect(alert.textContent).toContain("req-1");
    // 요청 ID 뒤에 알림이 쓰인 시각(초까지)이 붙는다.
    expect(alert.textContent).toMatch(/요청 ID req-1 · \d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/);
    // 같은 일을 알리는 알림은 하나뿐이다(일반 거절 알림이 겹쳐 나오지 않는다).
    expect(document.querySelectorAll("[data-tone]")).toHaveLength(1);
    expect(document.activeElement).toBe(alert);
    expect(within(dialog()).getByText("3 / 3 · 등록 결과")).toBeTruthy();
    expect((button("등록") as HTMLButtonElement).disabled).toBe(true);
    await user.click(within(alert).getByRole("button", { name: "처음으로" }));
    expect(within(dialog()).getByText("1 / 3 · 파일 선택")).toBeTruthy();
    expect(alertOf("import-conflict")).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(fileBox()));
  });

  test("응답이 없으면 결과 미확정이다: [결과 확인]은 같은 키와 같은 파일로 한 번만 다시 보낸다", async () => {
    const user = userEvent.setup();
    mount();
    await toChecked(user);
    route = () => lost;
    await user.click(button("등록"));
    const pending = await waitFor(() => alertOf("import-pending")!);
    expect(within(pending).getByText("결과를 아직 확인하지 못했습니다")).toBeTruthy();
    expect(pending.textContent).toContain("응답이 오지 않아 등록됐는지 알 수 없습니다. 같은 파일로 다시 확인합니다. 확인되기 전에는 새로 등록하지 마세요.");
    expect(within(dialog()).getByText("3 / 3 · 결과 미확정")).toBeTruthy();
    expect((button("등록") as HTMLButtonElement).disabled).toBe(true);

    route = () => ok({ kind: "products", created_count: 120 }, 201);
    await user.click(within(pending).getByRole("button", { name: "결과 확인" }));
    await waitFor(() => expect(alertOf("import-done")).toBeTruthy());
    const [, first, second] = calls();
    expect(second.idempotencyKey).toBe(first.idempotencyKey);
    expect(second.file).toBe(first.file);
  });

  test("[결과 확인]도 답이 없으면 한 번으로 끝나고 목록을 직접 확인하라고 한다", async () => {
    const user = userEvent.setup();
    mount();
    await toChecked(user);
    route = () => lost;
    await user.click(button("등록"));
    const pending = await waitFor(() => alertOf("import-pending")!);
    await user.click(within(pending).getByRole("button", { name: "결과 확인" }));
    await waitFor(() => expect(alertOf("import-pending")!.textContent).toContain("상품 목록을 직접 열어 등록됐는지 확인하세요"));
    expect(within(alertOf("import-pending")!).queryByRole("button", { name: "결과 확인" })).toBeNull();
    expect(calls()).toHaveLength(3);
  });

  test("재생된 409는 결과 확인에서도 같은 처음으로 알림이다(classifyWrite의 recheck 표)", async () => {
    const user = userEvent.setup();
    mount();
    await toChecked(user);
    route = () => lost;
    await user.click(button("등록"));
    const pending = await waitFor(() => alertOf("import-pending")!);
    route = () => problem(409, "IMPORT_CONFLICT");
    await user.click(within(pending).getByRole("button", { name: "결과 확인" }));
    await waitFor(() => expect(alertOf("import-conflict")).toBeTruthy());
  });

  test("적용의 400 행 오류(검증 뒤에 같은 SKU가 등록됨)는 오류 표 단계로 돌아가 [등록]이 꺼진다", async () => {
    const user = userEvent.setup();
    mount();
    await toChecked(user);
    route = () => problem(400, "INVALID_INPUT", { errors: [{ field: "4행 SKU", message: "이미 등록된 SKU입니다(MUG-350-CR)" }], errorCount: 1, rowCount: 120 });
    await user.click(button("등록"));
    await waitFor(() => expect(document.querySelector("[data-slot=import-errors]")).toBeTruthy());
    expect(within(dialog()).getByText("2 / 3 · 검증 결과")).toBeTruthy();
    const row = within(dialog()).getAllByRole("row")[1];
    expect([...row.querySelectorAll("td")].map((cell) => cell.textContent)).toEqual(["4", "SKU", "이미 등록된 SKU입니다(MUG-350-CR)"]);
    expect((button("등록") as HTMLButtonElement).disabled).toBe(true);
  });

  test("보내지 못했거나 503이면 같은 파일과 같은 키로 다시 누를 수 있다", async () => {
    const user = userEvent.setup();
    mount();
    await toChecked(user);
    route = () => ({ kind: "not-sent" });
    await user.click(button("등록"));
    await waitFor(() => expect(alertOf("not-sent-alert")).toBeTruthy());
    route = () => problem(503, "STORAGE_BUSY");
    await user.click(button("등록"));
    await waitFor(() => expect(alertOf("storage-busy-alert")).toBeTruthy());
    route = () => ok({ kind: "products", created_count: 120 }, 201);
    await user.click(button("등록"));
    await waitFor(() => expect(alertOf("import-done")).toBeTruthy());
    const [, first, second, third] = calls();
    expect(new Set([first.idempotencyKey, second.idempotencyKey, third.idempotencyKey]).size).toBe(1);
  });

  test("세션이 끝났으면 로그인으로 보내고, 권한이 없으면 역할 안내를 보인다", async () => {
    const user = userEvent.setup();
    mount();
    await toChecked(user);
    route = () => problem(403, "AUTH_REQUIRED");
    await user.click(button("등록"));
    await waitFor(() => expect(onAuthRequired).toHaveBeenCalledTimes(1));
    route = () => problem(403, "ROLE_REQUIRED");
    await user.click(button("등록"));
    const alert = await waitFor(() => alertOf("rejected-alert")!);
    expect(alert.textContent).toContain("상품 일괄 등록은 관리자만 할 수 있습니다.");
  });

  test("새 파일을 고르면 새 키다", async () => {
    const user = userEvent.setup();
    mount();
    await toChecked(user);
    route = () => problem(503, "STORAGE_BUSY");
    await user.click(button("등록"));
    await waitFor(() => expect(alertOf("storage-busy-alert")).toBeTruthy());
    route = () => ok(previewBody("products"));
    await pick(user, file("다른.xlsx"));
    await waitFor(() => expect(calls()).toHaveLength(3));
    route = () => ok({ kind: "products", created_count: 120 }, 201);
    await waitFor(() => expect((button("등록") as HTMLButtonElement).disabled).toBe(false));
    await user.click(button("등록"));
    await waitFor(() => expect(alertOf("import-done")).toBeTruthy());
    expect(calls()[3].idempotencyKey).not.toBe(calls()[1].idempotencyKey);
  });
});

describe("닫기와 390px", () => {
  test("[취소]는 닫는다(검증만 한 상태는 잃을 것이 없다)", async () => {
    const user = userEvent.setup();
    mount();
    await toChecked(user);
    await user.click(button("취소"));
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(onImported).not.toHaveBeenCalled();
  });

  test("390px는 전체 화면 시트이고 [닫기] 아이콘 버튼과 하단 바를 갖는다", async () => {
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query.includes("max-width"), media: query, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, dispatchEvent: () => false, onchange: null,
    }));
    const user = userEvent.setup();
    mount();
    const sheet = document.querySelector("[data-slot=import-dialog]")!;
    expect(sheet).toBeTruthy();
    expect(within(sheet as HTMLElement).getByRole("button", { name: "닫기" })).toBeTruthy();
    expect(sheet.querySelector(".bottom-bar")).toBeTruthy();
    expect(within(sheet as HTMLElement).getByText("엑셀(xlsx) 또는 CSV 파일")).toBeTruthy();
    expect(document.querySelector("[data-slot=file-input-face]")!.className).toContain("max-md:min-h-11");
    await pick(user);
    await waitFor(() => expect(within(sheet as HTMLElement).getByText("2 / 3 · 검증 결과")).toBeTruthy());
    // 390px는 파일 선택 버튼이 전폭이고 [취소]와 [등록]이 같은 폭이다.
    expect(document.querySelector("[data-slot=file-input]")!.className).toContain("max-md:w-full");
    expect(within(sheet as HTMLElement).getByRole("button", { name: "취소" }).className).toContain("flex-1");
    await user.click(within(sheet as HTMLElement).getByRole("button", { name: "등록" }));
    const done = await waitFor(() => alertOf("import-done")!);
    // 390px의 성공 알림은 한 문장이다(SB-ERP-S18-390).
    expect(done.textContent).toContain("상품 목록에서 확인할 수 있습니다.");
    expect(done.textContent).not.toContain("재고는 입고");
    // 하단 바에는 [닫기]만 남는다(머리의 X 아이콘 버튼과 따로).
    const footerClose = within(sheet.querySelector(".bottom-bar") as HTMLElement).getByRole("button", { name: "닫기" });
    expect(footerClose.className).toContain("bg-accent");
  });

  test("390px의 오류 요약은 한 줄을 줄여 「고친 파일을 다시 올려 주세요」를 뺀다", async () => {
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query.includes("max-width"), media: query, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, dispatchEvent: () => false, onchange: null,
    }));
    const user = userEvent.setup();
    route = () => ok(previewBody("products", { create_count: 0, error_count: 62, errors: errorRows(2) }));
    mount();
    await pick(user);
    await waitFor(() => expect(document.querySelector("[data-slot=import-summary]")).toBeTruthy());
    expect(document.querySelector("[data-slot=import-summary]")!.textContent).toBe("오류 62개 · 데이터 120행 · 아무것도 등록하지 않았습니다.");
  });
});
