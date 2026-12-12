import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import { fakeLocks, fakeStorage } from "../tests/write-fakes.mjs";
import type { ApiResult } from "./api.ts";
import { AuthRequiredContext, QueryScopeContext } from "./query.tsx";
import { useWrite, type UseWriteOptions } from "./use-write.ts";
import { createWriteStore, type WriteScope, type WriteStore } from "./write-store.ts";

const apiWrite = vi.hoisted(() => vi.fn());
vi.mock("./api.ts", async (importOriginal) => ({ ...(await importOriginal<typeof import("./api.ts")>()), apiWrite }));

const uuidV4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

const problem = (status: number, code: string, extra: object = {}): ApiResult =>
  ({ kind: "problem", problem: { status, code, ...extra } }) as ApiResult;
const created: ApiResult = { kind: "success", status: 201, data: { id: "receipt-1" } };
const lost: ApiResult = { kind: "unavailable" };
const notSent: ApiResult = { kind: "not-sent" };
const body = { product_id: "p-1", quantity: 120 };

let storage: ReturnType<typeof fakeStorage>;
let locks: ReturnType<typeof fakeLocks>;
let authRequired: Mock<() => void>;

function newStore(): WriteStore {
  return createWriteStore({ storage, locks });
}

function setup(options: Partial<UseWriteOptions> = {}, { userId = "user-a", store = newStore() } = {}) {
  const wrapper = ({ children }: { children: ReactNode }) => (
    <AuthRequiredContext.Provider value={authRequired}>
      <QueryScopeContext.Provider value={{ userId, orgId: "org-1" }}>{children}</QueryScopeContext.Provider>
    </AuthRequiredContext.Provider>
  );
  const hook = renderHook(() => useWrite({ action: "receipt", store, ...options }), { wrapper });
  const scope: WriteScope = { userId, orgId: "org-1", action: options.action ?? "receipt", target: options.target ?? "collection" };
  return { ...hook, store, scope };
}

const submit = (hook: ReturnType<typeof setup>, input: unknown = body) =>
  act(async () => {
    await hook.result.current.submit(input);
  });
const recheck = (hook: ReturnType<typeof setup>) =>
  act(async () => {
    await hook.result.current.recheck();
  });

beforeEach(() => {
  storage = fakeStorage();
  locks = fakeLocks();
  authRequired = vi.fn<() => void>();
  apiWrite.mockReset();
});

// Each cell is one place in the table: what is left in the store, whether the form is locked,
// what the hook reports. Value: protects=a write with no known result is neither forgotten nor
// sent again under a new key, and a refused check does not erase it; fails_when=any cell of the
// table changes in the hook; no_claim=the real server.
type Cell = { stored: boolean; locked: boolean; status: string; kind: string; next: string; canRecheck?: boolean };
const rows: { row: string; result: ApiResult; first: Cell; recheck: Cell; sessionEnds?: boolean; marker?: boolean }[] = [
  {
    row: "2xx", result: created,
    first: { stored: false, locked: false, status: "settled", kind: "success", next: "none" },
    recheck: { stored: false, locked: false, status: "settled", kind: "success", next: "none" },
  },
  {
    row: "400 INVALID_INPUT", result: problem(400, "INVALID_INPUT", { errors: [] }),
    first: { stored: false, locked: false, status: "settled", kind: "invalid-input", next: "edit" },
    recheck: { stored: false, locked: false, status: "settled", kind: "invalid-input", next: "edit" },
  },
  {
    row: "409 INSUFFICIENT_STOCK", result: problem(409, "INSUFFICIENT_STOCK"),
    first: { stored: false, locked: false, status: "settled", kind: "business-conflict", next: "reread" },
    recheck: { stored: false, locked: false, status: "settled", kind: "business-conflict", next: "reread" },
  },
  {
    row: "409 ORDER_STATE_CONFLICT", result: problem(409, "ORDER_STATE_CONFLICT"),
    first: { stored: false, locked: false, status: "settled", kind: "business-conflict", next: "reread" },
    recheck: { stored: false, locked: false, status: "settled", kind: "business-conflict", next: "reread" },
  },
  {
    row: "409 IDEMPOTENCY_KEY_CONFLICT", result: problem(409, "IDEMPOTENCY_KEY_CONFLICT"), marker: true,
    first: { stored: false, locked: false, status: "settled", kind: "key-conflict", next: "resubmit" },
    recheck: { stored: false, locked: false, status: "settled", kind: "key-conflict", next: "navigate" },
  },
  {
    row: "403 AUTH_REQUIRED", result: problem(403, "AUTH_REQUIRED"), sessionEnds: true,
    first: { stored: false, locked: false, status: "settled", kind: "session-expired", next: "login" },
    recheck: { stored: true, locked: true, status: "unconfirmed", kind: "session-expired", next: "login", canRecheck: true },
  },
  {
    row: "403 CSRF_FAILED", result: problem(403, "CSRF_FAILED"),
    first: { stored: false, locked: false, status: "settled", kind: "csrf-failed", next: "resubmit" },
    recheck: { stored: true, locked: true, status: "unconfirmed", kind: "csrf-failed", next: "blocked", canRecheck: false },
  },
  {
    row: "403 ROLE_REQUIRED", result: problem(403, "ROLE_REQUIRED"),
    first: { stored: false, locked: false, status: "settled", kind: "access-denied", next: "access" },
    recheck: { stored: true, locked: true, status: "unconfirmed", kind: "access-denied", next: "access", canRecheck: true },
  },
  {
    row: "404 NOT_FOUND", result: problem(404, "NOT_FOUND"),
    first: { stored: false, locked: false, status: "settled", kind: "access-denied", next: "access" },
    recheck: { stored: true, locked: true, status: "unconfirmed", kind: "access-denied", next: "access", canRecheck: true },
  },
  {
    row: "503 STORAGE_BUSY with request id", result: problem(503, "STORAGE_BUSY", { requestId: "req-1" }),
    first: { stored: false, locked: false, status: "settled", kind: "storage-busy", next: "resubmit" },
    recheck: { stored: true, locked: true, status: "unconfirmed", kind: "unconfirmed", next: "blocked", canRecheck: false },
  },
  {
    row: "no response", result: lost,
    first: { stored: true, locked: true, status: "unconfirmed", kind: "unconfirmed", next: "recheck", canRecheck: true },
    recheck: { stored: true, locked: true, status: "unconfirmed", kind: "unconfirmed", next: "blocked", canRecheck: false },
  },
  {
    row: "unknown code (500 INTERNAL_ERROR)", result: problem(500, "INTERNAL_ERROR", { requestId: "req-2" }),
    first: { stored: true, locked: true, status: "unconfirmed", kind: "unconfirmed", next: "recheck", canRecheck: true },
    recheck: { stored: true, locked: true, status: "unconfirmed", kind: "unconfirmed", next: "blocked", canRecheck: false },
  },
  {
    row: "5xx of unknown shape (503 without request id)", result: problem(503, "STORAGE_BUSY"),
    first: { stored: true, locked: true, status: "unconfirmed", kind: "unconfirmed", next: "recheck", canRecheck: true },
    recheck: { stored: true, locked: true, status: "unconfirmed", kind: "unconfirmed", next: "blocked", canRecheck: false },
  },
  {
    row: "not sent", result: notSent,
    first: { stored: false, locked: false, status: "settled", kind: "not-sent", next: "resubmit" },
    recheck: { stored: true, locked: true, status: "unconfirmed", kind: "not-sent", next: "recheck", canRecheck: true },
  },
];

describe("the write state table, cell by cell", () => {
  for (const { row, result, first, recheck: second, sessionEnds, marker } of rows) {
    it(`first send, ${row}`, async () => {
      apiWrite.mockResolvedValueOnce(result);
      const hook = setup();
      await submit(hook);

      expect(apiWrite).toHaveBeenCalledTimes(1);
      expect(hook.store.load(hook.scope) !== null, "stored request").toBe(first.stored);
      expect(hook.result.current.locked, "locked").toBe(first.locked);
      expect(hook.result.current.state.status).toBe(first.status);
      const { classification } = hook.result.current.state.outcome!;
      expect([classification.kind, classification.next]).toEqual([first.kind, first.next]);
      expect(hook.result.current.state.pending?.canRecheck).toBe(first.canRecheck);
      expect(authRequired).toHaveBeenCalledTimes(sessionEnds ? 1 : 0);
      // Nothing but a lost receipt may leave a mark, and a first answer never does.
      expect(hook.result.current.marker).toBeNull();
    });

    it(`check after a lost answer, ${row}`, async () => {
      apiWrite.mockResolvedValueOnce(lost).mockResolvedValueOnce(result);
      const hook = setup();
      await submit(hook);
      expect(hook.result.current.state.status).toBe("unconfirmed");
      await recheck(hook);

      expect(apiWrite).toHaveBeenCalledTimes(2);
      expect(hook.store.load(hook.scope) !== null, "stored request").toBe(second.stored);
      expect(hook.result.current.locked, "locked").toBe(second.locked);
      expect(hook.result.current.state.status).toBe(second.status);
      const { classification } = hook.result.current.state.outcome!;
      expect([classification.kind, classification.next]).toEqual([second.kind, second.next]);
      expect(hook.result.current.state.pending?.canRecheck).toBe(second.canRecheck);
      expect(authRequired).toHaveBeenCalledTimes(sessionEnds ? 1 : 0);
      // D16: a lost receipt whose check meets a key conflict leaves the bodyless mark.
      expect(hook.result.current.marker !== null).toBe(marker === true);
    });
  }
});

describe("a first send that meets a key conflict (2026-12-08 decision, SB-09-2 number 4)", () => {
  it("frees the form and the next submit is a new request with a new key", async () => {
    apiWrite.mockResolvedValueOnce(problem(409, "IDEMPOTENCY_KEY_CONFLICT")).mockResolvedValueOnce(created);
    const hook = setup();
    await submit(hook);
    const firstKey = apiWrite.mock.calls[0][1].idempotencyKey;
    expect(hook.store.load(hook.scope)).toBeNull();
    expect(hook.result.current.locked).toBe(false);
    await submit(hook);
    expect(apiWrite).toHaveBeenCalledTimes(2);
    expect(apiWrite.mock.calls[1][1].idempotencyKey).not.toBe(firstKey);
  });
});

describe("keys and bodies", () => {
  it("stores the key and body before the request leaves, and sends them with the key as UUIDv4", async () => {
    const hook = setup();
    let stored: unknown;
    apiWrite.mockImplementationOnce(async () => {
      stored = hook.store.load(hook.scope);
      return created;
    });
    await submit(hook);
    const [path, options] = apiWrite.mock.calls[0];
    expect(path).toBe("/api/v1/organizations/org-1/receipts/");
    expect(options).toMatchObject({ method: "POST", body });
    expect(options.idempotencyKey).toMatch(uuidV4);
    expect(stored).toMatchObject({ key: options.idempotencyKey, body, method: "POST", path, recheckUsed: false });
  });

  it("the check of the same intent sends the same key, body and path once", async () => {
    apiWrite.mockResolvedValueOnce(lost).mockResolvedValueOnce(created);
    const hook = setup();
    await submit(hook);
    await recheck(hook);
    const [first, second] = apiWrite.mock.calls;
    expect(second[0]).toBe(first[0]);
    expect(second[1]).toEqual(first[1]);
  });

  it("a new intent gets a new key, after a success, an input error and a request that was not sent", async () => {
    const hook = setup();
    const keys: string[] = [];
    for (const result of [created, problem(400, "INVALID_INPUT", { errors: [] }), notSent, created]) {
      apiWrite.mockResolvedValueOnce(result);
      await submit(hook);
      keys.push(apiWrite.mock.calls.at(-1)![1].idempotencyKey);
    }
    expect(new Set(keys).size).toBe(4);
  });

  it("after a first 503 the same input goes out under the same key, and a changed input under a new one", async () => {
    const busy = problem(503, "STORAGE_BUSY", { requestId: "req-1" });
    const hook = setup();
    apiWrite.mockResolvedValueOnce(busy);
    await submit(hook, { product_id: "p-1", quantity: 120 });
    const key = apiWrite.mock.calls[0][1].idempotencyKey;

    // The same input, with its keys in another order, is the same intent.
    apiWrite.mockResolvedValueOnce(busy);
    await submit(hook, { quantity: 120, product_id: "p-1" });
    expect(apiWrite.mock.calls[1][1].idempotencyKey).toBe(key);

    apiWrite.mockResolvedValueOnce(busy);
    await submit(hook, { product_id: "p-1", quantity: 121 });
    const changed = apiWrite.mock.calls[2][1].idempotencyKey;
    expect(changed).not.toBe(key);

    // The key memory is replaced by the latest 503, then dropped by any other answer.
    apiWrite.mockResolvedValueOnce(created);
    await submit(hook, { product_id: "p-1", quantity: 121 });
    expect(apiWrite.mock.calls[3][1].idempotencyKey).toBe(changed);
    apiWrite.mockResolvedValueOnce(created);
    await submit(hook, { product_id: "p-1", quantity: 121 });
    expect(apiWrite.mock.calls[4][1].idempotencyKey).not.toBe(changed);
  });

  it("the key memory after a 503 ends with the form: a new hook starts with a new key", async () => {
    apiWrite.mockResolvedValueOnce(problem(503, "STORAGE_BUSY", { requestId: "req-1" })).mockResolvedValueOnce(created);
    const first = setup();
    await submit(first);
    first.unmount();
    const second = setup();
    await submit(second);
    expect(apiWrite.mock.calls[1][1].idempotencyKey).not.toBe(apiWrite.mock.calls[0][1].idempotencyKey);
  });

  it("sends once when the button is pressed again while the request is in the air", async () => {
    let finish: (value: ApiResult) => void = () => {};
    apiWrite.mockReturnValueOnce(new Promise<ApiResult>((resolve) => { finish = resolve; }));
    const hook = setup();
    let first: Promise<unknown> = Promise.resolve();
    act(() => { first = hook.result.current.submit(body); });
    expect(hook.result.current.state.status).toBe("sending");
    expect(hook.result.current.locked).toBe(true);
    await act(async () => { expect(await hook.result.current.submit(body)).toBeNull(); });
    await act(async () => { finish(created); await first; });
    expect(apiWrite).toHaveBeenCalledTimes(1);
    expect(hook.result.current.state.status).toBe("settled");
  });

  it("a body JSON cannot encode is not sent and stores nothing", async () => {
    const hook = setup();
    await submit(hook, { quantity: 10n });
    expect(apiWrite).not.toHaveBeenCalled();
    expect(hook.result.current.state.outcome?.classification.kind).toBe("not-sent");
    expect(storage.map.size).toBe(0);
    expect(hook.result.current.locked).toBe(false);
  });
});

describe("one check, and the block that follows", () => {
  it("allows one check, then blocks the check and any new write of the action while the result is unknown", async () => {
    apiWrite.mockResolvedValueOnce(lost).mockResolvedValueOnce(lost);
    const hook = setup();
    await submit(hook);
    expect(hook.result.current.state.pending).toMatchObject({ canRecheck: true });
    await recheck(hook);
    expect(hook.result.current.state.pending).toMatchObject({ canRecheck: false });
    expect(hook.result.current.locked).toBe(true);

    await act(async () => { expect(await hook.result.current.recheck()).toBeNull(); });
    await act(async () => { expect(await hook.result.current.submit(body)).toBeNull(); });
    expect(apiWrite).toHaveBeenCalledTimes(2);
    expect(hook.result.current.state.status).toBe("unconfirmed");
    expect(hook.store.load(hook.scope)).toMatchObject({ recheckUsed: true });
  });

  it("a check that did not go out is not counted, and neither is one the session or the role refused", async () => {
    apiWrite.mockResolvedValueOnce(lost).mockResolvedValueOnce(notSent).mockResolvedValueOnce(problem(403, "AUTH_REQUIRED")).mockResolvedValueOnce(created);
    const hook = setup();
    await submit(hook);
    await recheck(hook);
    expect(hook.store.load(hook.scope)).toMatchObject({ recheckUsed: false });
    await recheck(hook);
    expect(hook.store.load(hook.scope)).toMatchObject({ recheckUsed: false });
    await recheck(hook);
    expect(apiWrite).toHaveBeenCalledTimes(4);
    expect(hook.result.current.state.status).toBe("settled");
    expect(hook.store.load(hook.scope)).toBeNull();
  });

  it("counts the check before it goes out, so a page that dies in the air cannot check twice", async () => {
    const hook = setup();
    apiWrite.mockResolvedValueOnce(lost);
    await submit(hook);
    let seen: unknown;
    apiWrite.mockImplementationOnce(async () => {
      seen = hook.store.load(hook.scope);
      return created;
    });
    await recheck(hook);
    expect(seen).toMatchObject({ recheckUsed: true });
  });

  it("brings the unconfirmed state back after a reload, with the request id and time, and the check uses the stored key", async () => {
    apiWrite.mockResolvedValueOnce(problem(500, "INTERNAL_ERROR", { requestId: "req-7" })).mockResolvedValueOnce(created);
    const before = setup();
    await submit(before);
    const sentKey = apiWrite.mock.calls[0][1].idempotencyKey;
    before.unmount();

    const after = setup();
    expect(after.result.current.ready).toBe(true);
    expect(after.result.current.locked).toBe(true);
    expect(after.result.current.state.status).toBe("unconfirmed");
    expect(after.result.current.state.pending).toMatchObject({ requestId: "req-7", canRecheck: true });
    await act(async () => { expect(await after.result.current.submit(body)).toBeNull(); });
    expect(apiWrite).toHaveBeenCalledTimes(1);

    await recheck(after);
    expect(apiWrite.mock.calls[1][1]).toMatchObject({ idempotencyKey: sentKey, body });
    expect(after.result.current.state.status).toBe("settled");
  });

  it("another user, another organization or another target does not see the stored request", async () => {
    apiWrite.mockResolvedValueOnce(lost);
    const hook = setup();
    await submit(hook);
    hook.unmount();
    for (const other of [setup({}, { userId: "user-b" }), setup({ action: "draft-create" }), setup({ action: "confirm", target: "o-1" })]) {
      expect(other.result.current.state.status).toBe("idle");
      expect(other.result.current.locked).toBe(false);
    }
  });

  it("a request older than 24 hours is gone when the form opens, and a lost receipt leaves its mark", () => {
    const store = newStore();
    const scope: WriteScope = { userId: "user-a", orgId: "org-1", action: "receipt", target: "collection" };
    store.save(scope, {
      key: "k", method: "POST", path: "/p", body, sentAt: Date.now() - 24 * 60 * 60 * 1000 - 1,
      recheckUsed: false, leaveMarker: true, requestId: "req-old",
    });
    const hook = setup({}, { store });
    expect(hook.result.current.state.status).toBe("idle");
    expect(hook.result.current.locked).toBe(false);
    expect(hook.result.current.marker).toMatchObject({ action: "receipt", requestId: "req-old" });
    act(() => hook.result.current.dismissMarker());
    expect(hook.result.current.marker).toBeNull();
  });

  it("follows another tab that settled the request", async () => {
    apiWrite.mockResolvedValueOnce(lost);
    const hook = setup();
    await submit(hook);
    expect(hook.result.current.locked).toBe(true);
    hook.store.clear(hook.scope);
    act(() => { window.dispatchEvent(new StorageEvent("storage")); });
    expect(hook.result.current.state.status).toBe("idle");
    expect(hook.result.current.locked).toBe(false);
  });
});

describe("confirm reads the order before the check; ship and close-remaining resend (2.0 I-4, E2-9)", () => {
  const order = (status: string) => ({
    kind: "success", status: 200,
    data: {
      id: "o-1", order_no: "SO-2026-000001", status, version: 2, lines: [], created_at: "2026-12-02T09:30:00Z",
      updated_at: "2026-12-02T10:00:00Z", confirmed_at: null, shipped_at: null, movements_url: "/m",
    },
  }) as ApiResult;

  for (const [action, status, decided] of [
    ["confirm", "CONFIRMED", true],
    ["confirm", "PARTIALLY_SHIPPED", true],
    ["confirm", "SHIPPED", true],
    ["confirm", "CLOSED", true],
    ["confirm", "DRAFT", false],
  ] as const) {
    it(`${action} on an order that reads ${status} ${decided ? "succeeds without sending again" : "sends the stored request once more"}`, async () => {
      const readOrder = vi.fn().mockResolvedValue(order(status));
      apiWrite.mockResolvedValueOnce(lost).mockResolvedValueOnce(created);
      const hook = setup({ action, target: "o-1", readOrder });
      await submit(hook, { version: 1 });
      await recheck(hook);

      expect(readOrder).toHaveBeenCalledTimes(1);
      expect(apiWrite).toHaveBeenCalledTimes(decided ? 1 : 2);
      expect(hook.result.current.state.status).toBe("settled");
      expect(hook.result.current.state.outcome?.confirmedByRead).toBe(decided ? true : undefined);
      if (!decided) expect(apiWrite.mock.calls[1][1].idempotencyKey).toBe(apiWrite.mock.calls[0][1].idempotencyKey);
      expect(hook.store.load(hook.scope)).toBeNull();
    });
  }

  // A partial shipment leaves the order PARTIALLY_SHIPPED after the first one and after the second one, so the status says nothing about a lost request:
  // the check is a resend with the stored key and body, whatever the order reads, and the order is not read at all.
  for (const [action, status] of [["ship", "SHIPPED"], ["ship", "PARTIALLY_SHIPPED"], ["ship", "CONFIRMED"], ["close-remaining", "CLOSED"], ["close-remaining", "PARTIALLY_SHIPPED"]] as const) {
    it(`${action} on an order that reads ${status} is checked by sending the stored request once more, never by reading`, async () => {
      const readOrder = vi.fn().mockResolvedValue(order(status));
      apiWrite.mockResolvedValueOnce(lost).mockResolvedValueOnce(created);
      const hook = setup({ action, target: "o-1", readOrder });
      await submit(hook, { version: 1 });
      await recheck(hook);

      expect(readOrder).not.toHaveBeenCalled();
      expect(apiWrite).toHaveBeenCalledTimes(2);
      expect(apiWrite.mock.calls[1][1].idempotencyKey).toBe(apiWrite.mock.calls[0][1].idempotencyKey);
      expect(apiWrite.mock.calls[1][1].body).toEqual(apiWrite.mock.calls[0][1].body);
      expect(apiWrite.mock.calls[1][0]).toBe(`/api/v1/organizations/org-1/orders/o-1/${action === "ship" ? "ship" : "close-remaining"}/`);
      expect(hook.result.current.state.status).toBe("settled");
      expect(hook.result.current.state.outcome?.confirmedByRead).toBeUndefined();
      expect(hook.store.load(hook.scope)).toBeNull();
    });
  }

  it("a read that fails still ends in one resend, and a read refused for session or access does not resend", async () => {
    for (const read of [{ kind: "unavailable" }, problem(500, "INTERNAL_ERROR")] as ApiResult[]) {
      apiWrite.mockReset();
      apiWrite.mockResolvedValueOnce(lost).mockResolvedValueOnce(created);
      const hook = setup({ action: "confirm", target: "o-1", readOrder: async () => read });
      await submit(hook, { version: 1 });
      await recheck(hook);
      expect(apiWrite).toHaveBeenCalledTimes(2);
      hook.unmount();
      storage.map.clear();
    }

    apiWrite.mockReset();
    apiWrite.mockResolvedValueOnce(lost);
    const expired = setup({ action: "confirm", target: "o-1", readOrder: async () => problem(403, "AUTH_REQUIRED") });
    await submit(expired, { version: 1 });
    await recheck(expired);
    expect(apiWrite).toHaveBeenCalledTimes(1);
    expect(authRequired).toHaveBeenCalledTimes(1);
    expect(expired.result.current.state.outcome?.classification.kind).toBe("session-expired");
    expect(expired.result.current.state.pending?.canRecheck).toBe(true);
  });

  it("an order edit is never decided by reading", async () => {
    const readOrder = vi.fn().mockResolvedValue(order("DRAFT"));
    apiWrite.mockResolvedValueOnce(lost).mockResolvedValueOnce(created);
    const hook = setup({ action: "draft-update", target: "o-1", readOrder });
    await submit(hook, { version: 1, lines: [] });
    await recheck(hook);
    expect(readOrder).not.toHaveBeenCalled();
    expect(apiWrite).toHaveBeenCalledTimes(2);
    expect(apiWrite.mock.calls[0][1].method).toBe("PATCH");
    expect(apiWrite.mock.calls[0][0]).toBe("/api/v1/organizations/org-1/orders/o-1/");
  });
});

describe("tabs, storage and the missing user id", () => {
  it("does not start while another tab holds the action, and says so", async () => {
    const hook = setup();
    // The other tab: the same lock manager, the same storage, a held name.
    const other = newStore();
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const holding = other.runExclusive(hook.scope, () => gate);
    await act(async () => { expect(await hook.result.current.submit(body)).toBeNull(); });
    expect(apiWrite).not.toHaveBeenCalled();
    expect(hook.result.current.state.status).toBe("elsewhere");
    expect(hook.result.current.locked).toBe(true);
    release();
    await holding;
  });

  // Value: protects=a form that said "elsewhere" is not locked for good when the other tab never writes the storage (no
  // storage event comes); fails_when=the hook waits for a storage event, or never reads the store again after the wait.
  it("leaves elsewhere when the other holder lets go, with no storage event", async () => {
    apiWrite.mockResolvedValueOnce(created);
    const hook = setup();
    const other = newStore();
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const holding = other.runExclusive(hook.scope, () => gate);
    await act(async () => { expect(await hook.result.current.submit(body)).toBeNull(); });
    expect(hook.result.current.state.status).toBe("elsewhere");
    // Still held: still locked.
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
    expect(hook.result.current.state.status).toBe("elsewhere");

    await act(async () => { release(); await holding; });
    await waitFor(() => expect(hook.result.current.state.status).toBe("idle"));
    expect(hook.result.current.locked).toBe(false);
    expect(storage.map.size).toBe(0);
    await submit(hook);
    expect(apiWrite).toHaveBeenCalledTimes(1);
    expect(hook.result.current.state.status).toBe("settled");
  });

  it("reads the store after the wait: a request the other tab left unconfirmed locks this form as unconfirmed", async () => {
    const hook = setup();
    const other = newStore();
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const holding = other.runExclusive(hook.scope, async () => {
      await gate;
      other.save(hook.scope, {
        key: "00000000-0000-4000-8000-000000000001", method: "POST", path: "/api/v1/organizations/org-1/receipts/",
        body, sentAt: Date.now(), recheckUsed: false, leaveMarker: true,
      });
    });
    await act(async () => { await hook.result.current.submit(body); });
    expect(hook.result.current.state.status).toBe("elsewhere");
    await act(async () => { release(); await holding; });
    await waitFor(() => expect(hook.result.current.state.status).toBe("unconfirmed"));
    expect(hook.result.current.locked).toBe(true);
    expect(apiWrite).not.toHaveBeenCalled();
  });

  it("a wait that ends after the scope changed does not touch the new scope", async () => {
    const store = newStore();
    const wrapper = ({ children }: { children: ReactNode }) => (
      <AuthRequiredContext.Provider value={authRequired}>
        <QueryScopeContext.Provider value={{ userId: "user-a", orgId: "org-1" }}>{children}</QueryScopeContext.Provider>
      </AuthRequiredContext.Provider>
    );
    const hook = renderHook(({ target }) => useWrite({ action: "confirm", target, store }), { wrapper, initialProps: { target: "o-1" } });
    const other = newStore();
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const holding = other.runExclusive({ userId: "user-a", orgId: "org-1", action: "confirm", target: "o-1" }, () => gate);
    await act(async () => { await hook.result.current.submit({}); });
    expect(hook.result.current.state.status).toBe("elsewhere");
    hook.rerender({ target: "o-2" });
    expect(hook.result.current.state.status).toBe("idle");
    await act(async () => { release(); await holding; });
    expect(hook.result.current.state.status).toBe("idle");
  });

  it("sends but stores nothing when there is no user id, and still allows the one check", async () => {
    apiWrite.mockResolvedValueOnce(lost).mockResolvedValueOnce(created);
    const hook = setup({}, { userId: "" });
    await submit(hook);
    expect(storage.map.size).toBe(0);
    expect(hook.result.current.persisted).toBe(false);
    expect(hook.result.current.state.status).toBe("unconfirmed");
    await recheck(hook);
    expect(apiWrite).toHaveBeenCalledTimes(2);
    expect(hook.result.current.state.status).toBe("settled");
  });

  it("keeps the request in memory and reports it when the storage refuses", async () => {
    const broken = { ...storage, setItem: () => { throw new Error("full"); } };
    const store = createWriteStore({ storage: broken, locks });
    apiWrite.mockResolvedValueOnce(lost);
    const hook = setup({}, { store });
    await submit(hook);
    expect(hook.result.current.persisted).toBe(false);
    expect(hook.result.current.state.status).toBe("unconfirmed");
  });

  it("reset forgets a settled outcome but never an unconfirmed one", async () => {
    apiWrite.mockResolvedValueOnce(problem(400, "INVALID_INPUT", { errors: [] })).mockResolvedValueOnce(lost);
    const hook = setup();
    await submit(hook);
    act(() => hook.result.current.reset());
    expect(hook.result.current.state.status).toBe("idle");
    await submit(hook);
    act(() => hook.result.current.reset());
    expect(hook.result.current.state.status).toBe("unconfirmed");
  });
});
describe("scope change", () => {
  // Value: protects=the alert of one order's result is not drawn on the next order; fails_when=a settled outcome or a
  // stored-request lock of the earlier target stays after target, organization or user changes.
  it.each([
    ["target", { target: "o-2", orgId: "org-1", userId: "user-a" }],
    ["organization", { target: "o-1", orgId: "org-2", userId: "user-a" }],
    ["user", { target: "o-1", orgId: "org-1", userId: "user-b" }],
  ])("goes back to idle with no outcome when the %s changes", async (_name, next) => {
    apiWrite.mockResolvedValueOnce(problem(400, "INVALID_INPUT", { errors: [] }));
    const store = newStore();
    const now = { target: "o-1", orgId: "org-1", userId: "user-a" };
    const wrapper = ({ children }: { children: ReactNode }) => (
      <AuthRequiredContext.Provider value={authRequired}>
        <QueryScopeContext.Provider value={{ userId: now.userId, orgId: now.orgId }}>{children}</QueryScopeContext.Provider>
      </AuthRequiredContext.Provider>
    );
    const hook = renderHook(({ target }) => useWrite({ action: "confirm", target, store }), { wrapper, initialProps: { target: now.target } });
    await act(async () => { await hook.result.current.submit({}); });
    expect(hook.result.current.state.status).toBe("settled");
    expect(hook.result.current.state.outcome).toBeDefined();

    Object.assign(now, next);
    hook.rerender({ target: next.target });
    expect(hook.result.current.state.status).toBe("idle");
    expect(hook.result.current.state.outcome).toBeUndefined();
    expect(hook.result.current.locked).toBe(false);
  });

  it("an unconfirmed request of the earlier target does not lock the next one", async () => {
    apiWrite.mockResolvedValueOnce(lost);
    const store = newStore();
    const wrapper = ({ children }: { children: ReactNode }) => (
      <AuthRequiredContext.Provider value={authRequired}>
        <QueryScopeContext.Provider value={{ userId: "user-a", orgId: "org-1" }}>{children}</QueryScopeContext.Provider>
      </AuthRequiredContext.Provider>
    );
    const hook = renderHook(({ target }) => useWrite({ action: "confirm", target, store }), { wrapper, initialProps: { target: "o-1" } });
    await act(async () => { await hook.result.current.submit({}); });
    expect(hook.result.current.state.status).toBe("unconfirmed");
    hook.rerender({ target: "o-2" });
    expect(hook.result.current.state.status).toBe("idle");
    hook.rerender({ target: "o-1" });
    expect(hook.result.current.state.status).toBe("unconfirmed");
  });
});

describe("the scope changes while a request is in the air (PR A parked bug)", () => {
  function deferred() {
    let resolve!: (value: ApiResult) => void;
    const promise = new Promise<ApiResult>((done) => {
      resolve = done;
    });
    return { promise, resolve };
  }

  function mount(store: WriteStore) {
    const wrapper = ({ children }: { children: ReactNode }) => (
      <AuthRequiredContext.Provider value={authRequired}>
        <QueryScopeContext.Provider value={{ userId: "user-a", orgId: "org-1" }}>{children}</QueryScopeContext.Provider>
      </AuthRequiredContext.Provider>
    );
    return renderHook(({ target }) => useWrite({ action: "confirm", target, store }), { wrapper, initialProps: { target: "o-1" } });
  }
  const scopeOf = (target: string): WriteScope => ({ userId: "user-a", orgId: "org-1", action: "confirm", target });

  // Value: protects=an answer for order 1 is never drawn as the result of order 2 (no alert, no navigation, no lock);
  // fails_when=finish() reads the scope on screen instead of the scope the request was sent for; no_claim=a real network.
  it("a success for the old target is not drawn into the new one, and its stored request is still cleared", async () => {
    const air = deferred();
    apiWrite.mockReturnValueOnce(air.promise);
    const store = newStore();
    const hook = mount(store);

    let sent!: Promise<unknown>;
    act(() => {
      sent = hook.result.current.submit({ version: 3 });
    });
    await waitFor(() => expect(hook.result.current.state.status).toBe("sending"));
    expect(store.load(scopeOf("o-1"))).not.toBeNull();

    hook.rerender({ target: "o-2" });
    expect(hook.result.current.state.status).toBe("idle");

    await act(async () => {
      air.resolve({ kind: "success", status: 200, data: { id: "o-1" } });
      expect(await sent).toBeNull();
    });
    expect(hook.result.current.state.status).toBe("idle");
    expect(hook.result.current.state.outcome).toBeUndefined();
    expect(hook.result.current.locked).toBe(false);
    expect(store.load(scopeOf("o-1"))).toBeNull();
    expect(store.load(scopeOf("o-2"))).toBeNull();
  });

  it("a lost answer for the old target stays stored for it and does not lock the new target", async () => {
    const air = deferred();
    apiWrite.mockReturnValueOnce(air.promise);
    const store = newStore();
    const hook = mount(store);

    let sent!: Promise<unknown>;
    act(() => {
      sent = hook.result.current.submit({ version: 3 });
    });
    await waitFor(() => expect(hook.result.current.state.status).toBe("sending"));
    hook.rerender({ target: "o-2" });

    await act(async () => {
      air.resolve(lost);
      expect(await sent).toBeNull();
    });
    expect(hook.result.current.state.status).toBe("idle");
    expect(hook.result.current.locked).toBe(false);
    expect(store.load(scopeOf("o-1"))).not.toBeNull();

    // Coming back to the old target shows the request that is still unknown.
    hook.rerender({ target: "o-1" });
    expect(hook.result.current.state.status).toBe("unconfirmed");
  });

  it("a session end for the old target does not call the session callback of the new one", async () => {
    const air = deferred();
    apiWrite.mockReturnValueOnce(air.promise);
    const hook = mount(newStore());
    let sent!: Promise<unknown>;
    act(() => {
      sent = hook.result.current.submit({ version: 3 });
    });
    await waitFor(() => expect(hook.result.current.state.status).toBe("sending"));
    hook.rerender({ target: "o-2" });
    await act(async () => {
      air.resolve(problem(403, "AUTH_REQUIRED"));
      await sent;
    });
    expect(authRequired).not.toHaveBeenCalled();
  });

  it("the new target can write while the old request is still in the air", async () => {
    const air = deferred();
    apiWrite.mockReturnValueOnce(air.promise).mockResolvedValueOnce({ kind: "success", status: 200, data: { id: "o-2" } });
    const hook = mount(newStore());
    let first!: Promise<unknown>;
    act(() => {
      first = hook.result.current.submit({ version: 3 });
    });
    await waitFor(() => expect(hook.result.current.state.status).toBe("sending"));
    hook.rerender({ target: "o-2" });

    await act(async () => {
      await hook.result.current.submit({ version: 7 });
    });
    expect(hook.result.current.state.status).toBe("settled");
    expect(hook.result.current.state.outcome?.classification.kind).toBe("success");

    // The old request ending late changes nothing on screen.
    await act(async () => {
      air.resolve(problem(409, "ORDER_STATE_CONFLICT"));
      await first;
    });
    expect(hook.result.current.state.outcome?.classification.kind).toBe("success");
  });
});
