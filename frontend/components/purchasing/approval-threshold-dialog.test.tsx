import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { beforeEach, describe, expect, test, vi } from "vitest";

const api = vi.hoisted(() => ({ apiFetch: vi.fn(), apiWrite: vi.fn() }));
vi.mock("@/lib/api", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/api")>()), ...api }));

import { ShellContext } from "@/components/app-shell/shell-context";
import { ToastProvider } from "@/components/ui/toast";
import type { ApiResult } from "@/lib/api";
import { AuthRequiredContext, QueryProvider } from "@/lib/query";
import { ApprovalThresholdDialog } from "./approval-threshold-dialog";

const orgId = "org-1";
const userId = "user-1";
const ok = (data: unknown): ApiResult => ({ kind: "success", status: 200, data }) as ApiResult;
const settingPath = `/api/v1/organizations/${orgId}/settings/purchase-approval/`;

function Harness() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button onClick={() => setOpen(true)}>승인 기준</button>
      <ApprovalThresholdDialog open={open} onOpenChange={setOpen} onCloseAutoFocus={() => {}} />
    </>
  );
}

function renderDialog() {
  const shell = { organization: { id: orgId, name: "한빛리빙(가상)", role: "ADMIN" as const }, canSwitch: false, userId, displayName: "이하준" };
  return render(
    <AuthRequiredContext.Provider value={() => {}}>
      <ShellContext.Provider value={shell}>
        <QueryProvider userId={userId} orgId={orgId}>
          <ToastProvider>
            <Harness />
          </ToastProvider>
        </QueryProvider>
      </ShellContext.Provider>
    </AuthRequiredContext.Provider>,
  );
}

const sent = () => api.apiWrite.mock.calls.map(([path, options]) => ({ path: String(path), ...(options as { body: unknown; method?: string; idempotencyKey: string }) }));

async function open(value: number | null) {
  api.apiFetch.mockImplementation(async () => ok({ purchase_approval_threshold: value }));
  const user = userEvent.setup();
  renderDialog();
  await user.click(screen.getByRole("button", { name: "승인 기준" }));
  const dialog = await screen.findByRole("dialog", { name: "승인 기준" });
  const field = (await within(dialog).findByLabelText("승인이 필요한 금액")) as HTMLInputElement;
  return { user, dialog, field };
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  api.apiFetch.mockReset();
  api.apiWrite.mockReset();
});

describe("[승인 기준] 대화상자", () => {
  test("열면 서버 값을 쉼표와 함께 채우고 단위 「원 초과」와 도움말, 소급 없음 문장을 보인다. 값이 없으면 칸이 비어 있다", async () => {
    const { dialog, field } = await open(5000000);
    expect(field.value).toBe("5,000,000");
    expect(api.apiFetch.mock.calls[0][0]).toBe(settingPath);
    expect(within(dialog).getByText("원 초과")).toBeTruthy();
    expect(within(dialog).getByText("발주 합계가 이 금액을 넘으면 승인이 필요합니다. 비워 두면 승인 없이 바로 발주됩니다.")).toBeTruthy();
    expect(within(dialog).getByText(/이미 승인을 요청한 발주는 요청할 때의 기준을 따릅니다/)).toBeTruthy();
  });

  test("값을 고쳐 [저장]하면 PATCH로 정수를 보내고 닫는다(토스트)", async () => {
    const { user, dialog, field } = await open(5000000);
    api.apiWrite.mockResolvedValue(ok({ purchase_approval_threshold: 7000000 }));
    await user.clear(field);
    await user.type(field, "7,000,000");
    await user.click(within(dialog).getByRole("button", { name: "저장" }));
    await waitFor(() => expect(sent()).toHaveLength(1));
    expect(sent()[0]).toMatchObject({ path: settingPath, method: "PATCH", body: { purchase_approval_threshold: 7000000 } });
    expect(sent()[0].idempotencyKey).toMatch(/^[0-9a-f-]{36}$/);
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "승인 기준" })).toBeNull());
    expect(await screen.findByText("승인 기준을 바꿨습니다")).toBeTruthy();
  });

  test("칸을 비우고 저장하면 null(승인 없음)을 보낸다. 오류가 아니다", async () => {
    const { user, dialog, field } = await open(5000000);
    api.apiWrite.mockResolvedValue(ok({ purchase_approval_threshold: null }));
    await user.clear(field);
    await user.click(within(dialog).getByRole("button", { name: "저장" }));
    await waitFor(() => expect(sent()).toHaveLength(1));
    expect(sent()[0].body).toEqual({ purchase_approval_threshold: null });
  });

  test("숫자가 아닌 값은 보내지 않고 칸 아래에 문장을 보이며 포커스는 누른 버튼에 남는다", async () => {
    const { user, dialog, field } = await open(5000000);
    await user.clear(field);
    await user.type(field, "5.5");
    const save = within(dialog).getByRole("button", { name: "저장" });
    await user.click(save);
    expect(sent()).toHaveLength(0);
    expect(within(dialog).getAllByText("숫자만 입력하세요(예: 5,000,000)").length).toBeGreaterThan(0);
    expect(field.getAttribute("aria-invalid")).toBe("true");
    expect(document.activeElement).toBe(save);
    // 고치면 문장이 사라진다.
    await user.clear(field);
    await user.type(field, "6000000");
    expect(field.getAttribute("aria-invalid")).toBeNull();
  });

  test("바뀐 것이 없으면 저장은 보내지 않고 닫기만 한다", async () => {
    const { user, dialog } = await open(5000000);
    await user.click(within(dialog).getByRole("button", { name: "저장" }));
    expect(sent()).toHaveLength(0);
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "승인 기준" })).toBeNull());
  });

  test("고친 입력이 있는데 [취소]하면 폐기 확인을 거친다", async () => {
    const { user, dialog, field } = await open(5000000);
    await user.type(field, "0");
    await user.click(within(dialog).getByRole("button", { name: "취소" }));
    expect(await screen.findByRole("alertdialog", { name: "저장하지 않은 입력을 버릴까요?" })).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "입력 버리고 닫기" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "승인 기준" })).toBeNull());
    expect(sent()).toHaveLength(0);
  });
});
