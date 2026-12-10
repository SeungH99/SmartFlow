import { render } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Problem } from "@/lib/api";
import { apiFetch, setProblemListener } from "@/lib/api";
import { SessionBoundary } from "./session-boundary";

const assign = vi.fn();
const reload = vi.fn();

beforeEach(() => {
  assign.mockReset();
  reload.mockReset();
  vi.stubGlobal("location", { ...window.location, assign, reload });
});

afterEach(() => {
  vi.unstubAllGlobals();
  setProblemListener(null);
});

function answerWith(status: number, code: string) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(JSON.stringify({ code, request_id: "req-1" }), { status, headers: { "content-type": "application/problem+json" } })),
  );
}

test("403 PASSWORD_CHANGE_REQUIRED from any request sends the page to the password screen, once", async () => {
  render(<SessionBoundary userId="1" orgId="org-1"><p>본문</p></SessionBoundary>);
  answerWith(403, "PASSWORD_CHANGE_REQUIRED");
  const result = await apiFetch("/api/v1/organizations/org-1/orders/");
  expect(result.kind === "problem" && (result.problem as Problem).code).toBe("PASSWORD_CHANGE_REQUIRED");
  await apiFetch("/api/v1/organizations/org-1/orders/");
  expect(assign).toHaveBeenCalledTimes(1);
  expect(assign).toHaveBeenCalledWith("/password");
  expect(reload).not.toHaveBeenCalled();
});

test("403 MEMBERSHIP_INACTIVE reopens the same address so the server draws 「이 조직에 접근할 수 없습니다」", async () => {
  render(<SessionBoundary userId="1" orgId="org-1"><p>본문</p></SessionBoundary>);
  answerWith(403, "MEMBERSHIP_INACTIVE");
  await apiFetch("/api/v1/organizations/org-1/products/");
  expect(reload).toHaveBeenCalledTimes(1);
  expect(assign).not.toHaveBeenCalled();
});

test("other problems do nothing, and the listener is removed when the boundary goes away", async () => {
  const { unmount } = render(<SessionBoundary userId="1" orgId="org-1"><p>본문</p></SessionBoundary>);
  answerWith(403, "ROLE_REQUIRED");
  await apiFetch("/api/v1/organizations/org-1/products/");
  expect(assign).not.toHaveBeenCalled();
  expect(reload).not.toHaveBeenCalled();

  unmount();
  answerWith(403, "PASSWORD_CHANGE_REQUIRED");
  await apiFetch("/api/v1/organizations/org-1/products/");
  expect(assign).not.toHaveBeenCalled();
});
