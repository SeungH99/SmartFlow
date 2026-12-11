import { render, screen, waitFor, within } from "@testing-library/react";
import { onlineManager } from "@tanstack/react-query";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

const api = vi.hoisted(() => ({ apiFetch: vi.fn() }));
vi.mock("@/lib/api", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/api")>()), ...api }));

import type { ApiResult } from "@/lib/api";
import type { CustomerRef } from "@/lib/erp";
import { QueryProvider } from "@/lib/query";
import { CustomerPicker } from "./customer-picker";

// 이슈 #88: 거래처 선택의 「다시 불러오기」 포커스 규칙(SKU 선택과 같다, 이슈 #86). 키보드로 눌러 다시 실패하면 같은 버튼에 남고,
// 성공하면 검색 입력으로 가며, 그 사이 다른 곳으로 옮겼으면 건드리지 않고, 오프라인이면 버튼이 영원히 바쁜 채로 남지 않는다.

const orgId = "org-1";

type Row = { id: string; name: string; contact_name: string; contact_memo: string; is_active: boolean; created_at: string };
const makeRows = (count: number): Row[] =>
  Array.from({ length: count }, (_, index) => ({
    id: `c-${index + 1}`,
    name: `거래처 ${index + 1}`,
    contact_name: `담당 ${index + 1}`,
    contact_memo: "",
    is_active: true,
    created_at: "2026-12-01T00:00:00Z",
  }));

let catalog: Row[] = [];
const ok = (data: unknown): ApiResult => ({ kind: "success", status: 200, data }) as ApiResult;
const lost: ApiResult = { kind: "unavailable" };

function serve(path: string): ApiResult {
  const query = new URL(path, "http://localhost").searchParams;
  const q = (query.get("q") ?? "").toLowerCase();
  const size = Number(query.get("page_size") ?? 50);
  const offset = Number(query.get("cursor") ?? 0);
  const matching = catalog.filter((row) => !q || row.name.toLowerCase().includes(q));
  return ok({
    count: matching.length,
    next_cursor: offset + size < matching.length ? String(offset + size) : null,
    previous_cursor: offset > 0 ? String(Math.max(0, offset - size)) : null,
    results: matching.slice(offset, offset + size),
  });
}

const paths = () => api.apiFetch.mock.calls.map(([path]) => String(path)).filter((path) => path.includes("customers/"));

function Harness() {
  const [value, setValue] = useState<CustomerRef | null>(null);
  return (
    <QueryProvider userId="user-1" orgId={orgId}>
      <span id="label">거래처</span>
      <CustomerPicker id="trigger" labelId="label" value={value} onPick={setValue} onClear={() => setValue(null)} />
    </QueryProvider>
  );
}

const trigger = () => document.getElementById("trigger") as HTMLButtonElement;
const dialog = () => screen.getByRole("dialog");
const search = () => within(dialog()).getByRole("combobox", { name: "거래처 이름 검색" }) as HTMLInputElement;
const options = () => within(dialog()).queryAllByRole("option");
const retryName = "다시 불러오기";

function stubMedia(matches: Record<string, boolean>) {
  vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => ({
      matches: matches[query] ?? false,
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    })),
  );
}

beforeEach(() => {
  catalog = makeRows(20);
  api.apiFetch.mockReset();
  api.apiFetch.mockImplementation(async (path: string) => serve(path));
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

async function failedAlert(user: ReturnType<typeof userEvent.setup>) {
  api.apiFetch.mockImplementation(async () => lost);
  render(<Harness />);
  await user.click(trigger());
  const alert = await within(await screen.findByRole("dialog")).findByRole("alert", {}, { timeout: 3000 });
  return { alert, button: within(alert).getByRole("button", { name: retryName }) as HTMLButtonElement };
}

describe("거래처 선택의 다시 불러오기", () => {
  test("실패한 읽기는 알림과 버튼이고, 마우스로 누르면 다시 읽어 행이 나오고 포커스는 검색 입력에 있다", async () => {
    const user = userEvent.setup();
    const { alert } = await failedAlert(user);
    expect(alert.getAttribute("data-slot")).toBe("inline-alert");
    expect(alert.textContent).toContain("거래처 목록을 불러오지 못했습니다");
    expect(options()).toHaveLength(0);
    api.apiFetch.mockImplementation(async (path: string) => serve(path));
    await user.click(within(alert).getByRole("button", { name: retryName }));
    await waitFor(() => expect(options()).toHaveLength(8));
    expect(within(dialog()).queryByRole("alert")).toBeNull();
    expect(document.activeElement).toBe(search());
  }, 10_000);

  test("키보드 재시도가 다시 실패하면 같은 버튼에 포커스가 남고, 읽는 동안에도 알림과 버튼이 그대로이며, 실패 문구를 한 번 더 읽어 준다", async () => {
    const user = userEvent.setup();
    const { alert, button } = await failedAlert(user);
    button.focus();
    const reads = paths().length;
    await user.keyboard("{Enter}");
    await waitFor(() => expect(paths().length).toBeGreaterThan(reads));
    const afterFirstPress = paths().length;
    // 읽는 동안: 같은 알림과 같은 버튼이 바쁜 상태로 남고 포커스도 거기 있다.
    expect(within(dialog()).getByRole("alert")).toBe(alert);
    expect(within(alert).getByRole("button", { name: retryName })).toBe(button);
    expect(button.getAttribute("aria-disabled")).toBe("true");
    expect(alert.getAttribute("aria-busy")).toBe("true");
    expect(document.activeElement).toBe(button);
    // 읽는 동안 다시 눌러도 더 보내지 않는다.
    await user.keyboard("{Enter}");
    expect(paths().length).toBe(afterFirstPress);
    await waitFor(() => expect(button.getAttribute("aria-disabled")).toBeNull(), { timeout: 5000 });
    expect(within(dialog()).getByRole("alert")).toBe(alert);
    expect(document.activeElement).toBe(button);
    expect(options()).toHaveLength(0);
    // 실패는 상태 줄(화면에 보이지 않는 role="status")로 한 번 더 읽어 준다.
    expect(within(dialog()).getByText("거래처 목록을 불러오지 못했습니다", { selector: "span" })).toBeTruthy();
  }, 15_000);

  test("키보드 재시도가 성공하면 포커스가 검색 입력으로 간다", async () => {
    const user = userEvent.setup();
    const { button } = await failedAlert(user);
    button.focus();
    api.apiFetch.mockImplementation(async (path: string) => serve(path));
    await user.keyboard("{Enter}");
    await waitFor(() => expect(options()).toHaveLength(8));
    expect(within(dialog()).queryByRole("alert")).toBeNull();
    expect(document.activeElement).toBe(search());
  }, 10_000);

  test("키보드 재시도가 성공해도 그 사이 사용자가 다른 곳으로 옮겼으면 포커스를 가져오지 않는다", async () => {
    const user = userEvent.setup();
    const { button } = await failedAlert(user);
    button.focus();
    api.apiFetch.mockImplementation(async (path: string) => {
      await new Promise((resolve) => setTimeout(resolve, 150));
      return serve(path);
    });
    await user.keyboard("{Enter}");
    const close = within(dialog()).getByRole("button", { name: "닫기" });
    close.focus();
    await waitFor(() => expect(options().length).toBeGreaterThan(0));
    expect(document.activeElement).toBe(close);
  }, 10_000);

  test("키보드 재시도가 다른 보기(검색어)에서 끝나면 나중에 터치로 닫은 알림이 포커스를 가져가지 않는다", async () => {
    stubMedia({ "(pointer: coarse)": true });
    const user = userEvent.setup();
    const { button } = await failedAlert(user);
    // 처음 보기의 재시도는 늦게 성공하고, 「거래처」를 검색한 보기는 실패한다.
    api.apiFetch.mockImplementation(async (path: string) => {
      if (path.includes("q=")) return lost;
      await new Promise((resolve) => setTimeout(resolve, 150));
      return serve(path);
    });
    button.focus();
    await user.keyboard("{Enter}");
    await user.click(search());
    await user.type(search(), "거래");
    await new Promise((resolve) => setTimeout(resolve, 600));
    const alert = await within(dialog()).findByRole("alert", {}, { timeout: 5000 });
    api.apiFetch.mockImplementation(async (path: string) => serve(path));
    // 터치(detail > 0, coarse pointer)는 포커스를 옮기지 않는다. 먼저 키보드로 누른 재시도가 남긴 이동도 없어야 한다.
    const close = within(dialog()).getByRole("button", { name: "닫기" });
    close.focus();
    await user.click(within(alert).getByRole("button", { name: retryName }));
    await waitFor(() => expect(options().length).toBeGreaterThan(0));
    expect(document.activeElement).not.toBe(search());
  }, 15_000);

  test("오프라인이면 재시도 버튼이 영원히 바쁜 채로 남지 않고, 실패 알림과 포커스는 그대로이며, 네트워크가 돌아오면 이어서 읽는다", async () => {
    const user = userEvent.setup();
    const { alert, button } = await failedAlert(user);
    button.focus();
    onlineManager.setOnline(false);
    try {
      api.apiFetch.mockImplementation(async (path: string) => serve(path));
      await user.keyboard("{Enter}");
      // 멈춘 상태: 아무것도 읽지 않지만 다시 누를 수 있고 실패 알림과 포커스는 그대로다.
      await waitFor(() => expect(button.getAttribute("aria-disabled")).toBeNull());
      expect(within(dialog()).getByRole("alert")).toBe(alert);
      expect(within(alert).getByRole("button", { name: retryName })).toBe(button);
      expect(alert.textContent).toContain("거래처 목록을 불러오지 못했습니다");
      expect(options()).toHaveLength(0);
      expect(document.activeElement).toBe(button);
      await user.keyboard("{Enter}");
      await waitFor(() => expect(button.getAttribute("aria-disabled")).toBeNull());
      expect(within(dialog()).getByRole("alert")).toBe(alert);
    } finally {
      onlineManager.setOnline(true);
    }
    await waitFor(() => expect(options()).toHaveLength(8));
    expect(within(dialog()).queryByRole("alert")).toBeNull();
  }, 15_000);

  // 첫 쪽을 읽은 뒤 검색어를 바꾸면 `keepPreviousData` 때문에 다시 읽는 동안 앞 검색어의 쪽이 자리표시 데이터로 남는다.
  test("검색어를 바꾼 읽기가 실패한 뒤 오프라인에서 키보드로 다시 눌러도 알림과 버튼과 포커스가 남고 앞 검색어의 행이 결과로 나오지 않는다", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(trigger());
    await within(await screen.findByRole("dialog")).findAllByRole("option");
    api.apiFetch.mockImplementation(async (path: string) => (path.includes("q=") ? lost : serve(path)));
    await user.type(search(), "거래");
    const alert = await within(dialog()).findByRole("alert", {}, { timeout: 8000 });
    const button = within(alert).getByRole("button", { name: retryName }) as HTMLButtonElement;
    expect(options()).toHaveLength(0);
    button.focus();
    onlineManager.setOnline(false);
    try {
      await user.keyboard("{Enter}");
      // 멈춘 상태: 버튼은 다시 누를 수 있고, 같은 알림과 같은 버튼에 포커스가 남으며, 앞 검색어의 행은 결과로 보이지 않는다.
      await waitFor(() => expect(button.getAttribute("aria-disabled")).toBeNull());
      expect(within(dialog()).getByRole("alert")).toBe(alert);
      expect(within(alert).getByRole("button", { name: retryName })).toBe(button);
      expect(document.activeElement).toBe(button);
      expect(options()).toHaveLength(0);
    } finally {
      onlineManager.setOnline(true);
    }
  }, 25_000);
});
