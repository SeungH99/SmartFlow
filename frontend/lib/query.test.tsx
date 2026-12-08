import { QueryClient, useQuery, useQueryClient } from "@tanstack/react-query";
import { act, render, renderHook, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ApiResult } from "./api.ts";
import {
  AuthRequiredContext,
  QueryProvider,
  ReadError,
  createQueryClient,
  isAuthRequiredError,
  queryKey,
  shouldRetryRead,
  unwrapRead,
  useLogoutCleanup,
  useOrganizationSwitchCleanup,
  useQueryScope,
} from "./query.tsx";
import { browserWriteStore } from "./write-store.ts";

const problemResult = (status: number, code: string): ApiResult => ({ kind: "problem", problem: { status, code } }) as ApiResult;
const readError = (status: number, code: string) => new ReadError("problem", { status, code } as never);
const scope = { userId: "user-a", orgId: "org-1" };

afterEach(() => {
  vi.useRealTimers();
  localStorage.clear();
});

describe("read results", () => {
  it("keys every query by user and organization first", () => {
    expect(queryKey(scope, "stock-balances", { page: 2 })).toEqual(["user-a", "org-1", "stock-balances", { page: 2 }]);
    expect(queryKey(scope)).toEqual(["user-a", "org-1"]);
    expect(queryKey({ userId: "user-b", orgId: "org-1" }, "x")).not.toEqual(queryKey(scope, "x"));
  });

  it("returns checked data and throws a typed error otherwise", () => {
    const parse = (data: unknown) => (typeof data === "number" ? data : null);
    expect(unwrapRead({ kind: "success", status: 200, data: 4 }, parse)).toBe(4);
    const caught = (result: ApiResult) => {
      try {
        unwrapRead(result, parse);
      } catch (error) {
        return error as ReadError;
      }
      throw new Error("did not throw");
    };
    expect(caught({ kind: "success", status: 200, data: "x" }).kind).toBe("shape");
    expect(caught({ kind: "unavailable" }).kind).toBe("unavailable");
    expect(caught({ kind: "aborted" }).kind).toBe("aborted");
    expect(caught({ kind: "not-sent" }).kind).toBe("unavailable");
    const failed = caught(problemResult(404, "NOT_FOUND"));
    expect([failed.kind, failed.problem?.code]).toEqual(["problem", "NOT_FOUND"]);
  });

  it("retries a read once, and only a failure that can pass", () => {
    expect(shouldRetryRead(0, new ReadError("unavailable"))).toBe(true);
    expect(shouldRetryRead(0, readError(503, "STORAGE_BUSY"))).toBe(true);
    expect(shouldRetryRead(0, readError(500, "INTERNAL_ERROR"))).toBe(true);
    expect(shouldRetryRead(1, new ReadError("unavailable"))).toBe(false);
    for (const error of [readError(400, "INVALID_INPUT"), readError(403, "AUTH_REQUIRED"), readError(404, "NOT_FOUND"), new ReadError("shape"), new ReadError("aborted"), new Error("bug")]) {
      expect(shouldRetryRead(0, error)).toBe(false);
    }
  });

  it("recognises only a 403 AUTH_REQUIRED as the end of the session", () => {
    expect(isAuthRequiredError(readError(403, "AUTH_REQUIRED"))).toBe(true);
    for (const error of [readError(403, "ROLE_REQUIRED"), readError(500, "AUTH_REQUIRED"), new ReadError("unavailable"), new Error("x"), null]) {
      expect(isAuthRequiredError(error)).toBe(false);
    }
  });
});

describe("the query client", () => {
  it("never treats cached data as fresh, and does not retry writes", () => {
    const defaults = createQueryClient(() => {}).getDefaultOptions();
    expect(defaults.queries?.staleTime).toBe(0);
    expect(defaults.mutations?.retry).toBe(false);
  });

  it("reads again once after a passing failure, and not after a refusal", async () => {
    vi.useFakeTimers();
    const client = createQueryClient(() => {});
    const flaky = vi.fn().mockRejectedValueOnce(new ReadError("unavailable")).mockResolvedValueOnce("rows");
    const first = client.fetchQuery({ queryKey: queryKey(scope, "a"), queryFn: flaky });
    await vi.advanceTimersByTimeAsync(1000);
    await expect(first).resolves.toBe("rows");
    expect(flaky).toHaveBeenCalledTimes(2);

    const refused = vi.fn().mockRejectedValue(readError(404, "NOT_FOUND"));
    const second = client.fetchQuery({ queryKey: queryKey(scope, "b"), queryFn: refused });
    const assertion = expect(second).rejects.toBeInstanceOf(ReadError);
    await vi.advanceTimersByTimeAsync(1000);
    await assertion;
    expect(refused).toHaveBeenCalledTimes(1);

    const failing = vi.fn().mockRejectedValue(new ReadError("unavailable"));
    const third = client.fetchQuery({ queryKey: queryKey(scope, "c"), queryFn: failing });
    const gone = expect(third).rejects.toBeInstanceOf(ReadError);
    await vi.advanceTimersByTimeAsync(5000);
    await gone;
    expect(failing).toHaveBeenCalledTimes(2);
  });

  it("tells the app when any read finds the session ended, and only then", async () => {
    const onAuthRequired = vi.fn();
    const client = createQueryClient(onAuthRequired);
    await expect(client.fetchQuery({ queryKey: ["a"], queryFn: () => Promise.reject(readError(404, "NOT_FOUND")) })).rejects.toBeDefined();
    expect(onAuthRequired).not.toHaveBeenCalled();
    await expect(client.fetchQuery({ queryKey: ["b"], queryFn: () => Promise.reject(readError(403, "AUTH_REQUIRED")) })).rejects.toBeDefined();
    expect(onAuthRequired).toHaveBeenCalledTimes(1);
  });
});

function Probe() {
  const client = useQueryClient();
  const { orgId, userId } = useQueryScope();
  return <p data-testid="probe">{`${userId}/${orgId}/${client.getQueryCache().getAll().length}`}</p>;
}

describe("QueryProvider", () => {
  beforeEach(() => localStorage.clear());

  it("gives children the scope and one client, and hands a session end to AuthRequiredContext", async () => {
    const onAuthRequired = vi.fn();
    function Reader() {
      const { data } = useQuery({ queryKey: ["x"], queryFn: () => Promise.reject(readError(403, "AUTH_REQUIRED")), retry: false });
      return <p>{String(data)}</p>;
    }
    render(
      <AuthRequiredContext.Provider value={onAuthRequired}>
        <QueryProvider userId="user-a" orgId="org-1"><Probe /><Reader /></QueryProvider>
      </AuthRequiredContext.Provider>,
    );
    expect(screen.getByTestId("probe").textContent).toContain("user-a/org-1/");
    await waitFor(() => expect(onAuthRequired).toHaveBeenCalledTimes(1));
  });

  it("does nothing when a session end reaches the default AuthRequiredContext", async () => {
    function Reader() {
      useQuery({ queryKey: ["x"], queryFn: () => Promise.reject(readError(403, "AUTH_REQUIRED")), retry: false });
      return <p>reader</p>;
    }
    render(<QueryProvider userId="user-a" orgId="org-1"><Reader /></QueryProvider>);
    await act(async () => {});
    expect(screen.getByText("reader")).toBeTruthy();
  });

  it("clears the cache when the organization or the user changes", async () => {
    let client!: QueryClient;
    function Grab() {
      client = useQueryClient();
      return null;
    }
    const tree = (userId: string, orgId: string): ReactNode => (
      <QueryProvider userId={userId} orgId={orgId}><Grab /></QueryProvider>
    );
    const view = render(tree("user-a", "org-1"));
    client.setQueryData(queryKey(scope, "rows"), [1]);
    view.rerender(tree("user-a", "org-1"));
    expect(client.getQueryData(queryKey(scope, "rows"))).toEqual([1]);
    view.rerender(tree("user-a", "org-2"));
    expect(client.getQueryData(queryKey(scope, "rows"))).toBeUndefined();
    client.setQueryData(["user-a", "org-2", "rows"], [2]);
    view.rerender(tree("user-b", "org-2"));
    expect(client.getQueryData(["user-a", "org-2", "rows"])).toBeUndefined();
  });

  it("drops what another user left in the browser, and keeps this user's", () => {
    const store = browserWriteStore();
    const record = { key: "k", method: "POST" as const, path: "/p", body: {}, sentAt: Date.now(), recheckUsed: false, leaveMarker: true };
    store.save({ ...scope, action: "receipt", target: "collection" }, record);
    store.save({ userId: "user-b", orgId: "org-1", action: "receipt", target: "collection" }, record);
    render(<QueryProvider userId="user-a" orgId="org-1"><Probe /></QueryProvider>);
    expect(store.load({ ...scope, action: "receipt", target: "collection" })).not.toBeNull();
    expect(store.load({ userId: "user-b", orgId: "org-1", action: "receipt", target: "collection" })).toBeNull();
  });

  it("logout cleanup empties the cache and the stored writes; organization cleanup only the cache", () => {
    const store = browserWriteStore();
    const receipt = { ...scope, action: "receipt", target: "collection" };
    store.save(receipt, { key: "k", method: "POST", path: "/p", body: {}, sentAt: Date.now(), recheckUsed: false, leaveMarker: true });
    const wrapper = ({ children }: { children: ReactNode }) => <QueryProvider userId="user-a" orgId="org-1">{children}</QueryProvider>;
    const { result } = renderHook(() => ({ client: useQueryClient(), logout: useLogoutCleanup(), switchOrg: useOrganizationSwitchCleanup() }), { wrapper });

    result.current.client.setQueryData(["a"], 1);
    result.current.switchOrg();
    expect(result.current.client.getQueryData(["a"])).toBeUndefined();
    expect(store.load(receipt)).not.toBeNull();

    result.current.client.setQueryData(["a"], 1);
    result.current.logout();
    expect(result.current.client.getQueryData(["a"])).toBeUndefined();
    expect(store.load(receipt)).toBeNull();
    expect(store.loadMarker(receipt)).toMatchObject({ action: "receipt" });
  });
});
