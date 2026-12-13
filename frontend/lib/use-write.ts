// One write, from the first press of the button to a result the user can act on (R5, D3).
//
// The hook owns, in this order: one UUIDv4 key per intent, storing the key and body before the
// request goes out, sending, classifying the answer (classifyWrite, the table in open-items.md),
// deleting or keeping the stored request, blocking a second write of the same action while the
// result is unknown, and the one [결과 확인]. A screen only draws `state` and calls submit() and
// recheck().
//
//   key reuse   - the same intent keeps its key: the one check sends the stored key and body.
//                 A new intent (a new submit) gets a new key, except right after a first 503
//                 STORAGE_BUSY: while the form stays open, the same input goes out again with the
//                 same key and a changed input with a new one (D19). The key is kept in memory
//                 only, so a reload ends it.
//   one check   - recheck() runs at most once per stored request. Confirm and ship read the order
//                 first (readOrder) and only send again when the order does not show the result
//                 (D18). A check that never went out (not-sent) or was refused for the session or
//                 the role does not use it up.
//   cross tabs  - the work of one action is exclusive across tabs (Web Locks, with a storage lock
//                 where the browser has none). A write that finds the work taken does not start; the
//                 form shows "elsewhere" and waits on the same lock (store.whenFree), then looks the
//                 stored request up again. It does not wait for a storage event: the other tab may
//                 not have been able to write the storage.
//   no user id  - nothing is stored (G4); the write still goes out and the key lives in memory
//                 for this page.
//   new scope   - the user, the organization or the target can change while a request is in the
//                 air. The answer is still applied to the store of the scope it was sent for (a
//                 lost answer stays stored for that scope), but it is never drawn into the new
//                 scope: no state, marker, key memory or session callback, and submit/recheck
//                 resolve to null.

import { useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { apiWrite, type ApiResult, type Problem } from "./api.ts";
import {
  classifyWrite,
  parseOrderDetail,
  stableStringify,
  writeActions,
  type WriteActionName,
  type WriteClassification,
  type WritePhase,
} from "./erp.ts";
import { AuthRequiredContext, useQueryScope } from "./query.tsx";
import { browserWriteStore, type Marker, type PendingRecord, type WriteScope, type WriteStore } from "./write-store.ts";

export type WriteOutcome = {
  classification: WriteClassification;
  // Present when the server answered with a known problem.
  problem?: Problem;
  // The body of a success (the 2xx body, or the order that confirmed a check).
  data?: unknown;
  // The request id to show: the server's, when it gave one.
  requestId?: string;
  // The check was decided by reading the order, not by sending again.
  confirmedByRead?: boolean;
};

export type WriteStatus =
  // Nothing is in flight and nothing is stored.
  | "idle"
  | "sending"
  // A result is known. outcome tells which, and the form is free (classification.lock is false).
  | "settled"
  // The result of a stored request is not known. The form is locked.
  | "unconfirmed"
  // Another tab is working on this action, so this tab did not start.
  | "elsewhere";

export type WriteState = {
  status: WriteStatus;
  // While sending: which request is in the air.
  phase?: WritePhase;
  outcome?: WriteOutcome;
  // While unconfirmed: what the alert shows (the time and the request id), and whether the one
  // [결과 확인] is still available.
  pending?: { sentAt: number; requestId?: string; canRecheck: boolean };
};

export type UseWriteOptions = {
  action: WriteActionName;
  // The order the write is about. Creations leave it out.
  target?: string;
  // Confirm and ship: reads the order for the check. Without it the check sends again.
  readOrder?: () => Promise<ApiResult>;
  // For tests: a store built on fake storage and locks.
  store?: WriteStore;
};

export type UseWrite = {
  state: WriteState;
  // The inputs are readonly and the action is blocked: a request is in the air or unconfirmed.
  locked: boolean;
  // The stored request has been looked up. Before this the screen cannot tell an empty form from
  // one that waits for a check after a reload.
  ready: boolean;
  // false: the stored request lives in memory only, so a reload or closing loses it (D10).
  persisted: boolean;
  // A bodyless mark of an earlier request lost without a result (receipt, draft-create).
  marker: Marker | null;
  // Resolves to the outcome, or null when nothing went out (a second submit while one is in the
  // air, a stored request that blocks, another tab holding the work) or when the scope changed while
  // the request was in the air (its answer belongs to the old scope and is not applied here).
  submit: (body: unknown) => Promise<WriteOutcome | null>;
  recheck: () => Promise<WriteOutcome | null>;
  // Forgets a settled outcome (the user closed the alert). Does nothing while locked.
  reset: () => void;
  dismissMarker: () => void;
};

export function newKey(): string {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  // randomUUID exists only in secure contexts. A UUIDv4 from getRandomValues is the same thing.
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function requestIdOf(result: ApiResult): string | undefined {
  return result.kind === "problem" ? result.problem.requestId : undefined;
}

function sameScope(a: WriteScope, b: WriteScope): boolean {
  return a.userId === b.userId && a.orgId === b.orgId && a.action === b.action && a.target === b.target;
}

// What a request was sent for, fixed when it leaves.
type Sent = { store: WriteStore; scope: WriteScope; action: (typeof writeActions)[WriteActionName] };

function pendingOf(record: PendingRecord): NonNullable<WriteState["pending"]> {
  return { sentAt: record.sentAt, requestId: record.requestId, canRecheck: !record.recheckUsed };
}

export function useWrite(options: UseWriteOptions): UseWrite {
  const { action: actionName, target = "collection" } = options;
  const action = writeActions[actionName];
  const { userId, orgId } = useQueryScope();
  const onAuthRequired = useContext(AuthRequiredContext);
  const store = options.store ?? browserWriteStore();

  const scope = useMemo<WriteScope>(
    () => ({ userId, orgId, action: actionName, target }),
    [userId, orgId, actionName, target],
  );
  const path = `/api/v1/organizations/${encodeURIComponent(orgId)}/${action.path(target)}`;

  // Everything the callbacks read goes through one ref, so a callback never closes over an old
  // scope or an old readOrder.
  const latest = useRef({ scope, store, action, path, onAuthRequired, readOrder: options.readOrder });
  latest.current = { scope, store, action, path, onAuthRequired, readOrder: options.readOrder };

  const [state, setState] = useState<WriteState>({ status: "idle" });
  const [ready, setReady] = useState(false);
  const [persisted, setPersisted] = useState(true);
  const [marker, setMarker] = useState<Marker | null>(null);

  // The call that is in the air (a token, so a call of an old scope that ends late does not free a newer one).
  const inFlight = useRef<object | null>(null);
  // Counts the waits for another tab. A wait that is out of date (the scope changed, the page left, a newer wait
  // began) does nothing when it ends.
  const watch = useRef(0);
  // After a first 503 STORAGE_BUSY: the key and the input it was for (D19).
  const busy = useRef<{ key: string; body: string } | null>(null);
  // Only used when there is no user id and so no store entry.
  const memoryRecord = useRef<PendingRecord | null>(null);

  const loadRecord = useCallback((): PendingRecord | null => {
    const { store: current, scope: currentScope } = latest.current;
    if (!currentScope.userId) return memoryRecord.current;
    return current.load(currentScope);
  }, []);

  const syncFromStore = useCallback(() => {
    const record = loadRecord();
    setState((previous) => {
      if (previous.status === "sending") return previous;
      if (record) return { status: "unconfirmed", outcome: previous.outcome, pending: pendingOf(record) };
      return previous.status === "unconfirmed" || previous.status === "elsewhere" ? { status: "idle" } : previous;
    });
    setMarker(action.leaveMarker ? latest.current.store.loadMarker(latest.current.scope) : null);
    setReady(true);
  }, [action.leaveMarker, loadRecord]);

  // Another tab holds the work: the form is locked as "elsewhere" until that tab lets go. Waits on the lock itself,
  // then reads the store again: a stored request makes it "unconfirmed", none makes it idle.
  const waitForOtherTab = useCallback(() => {
    const { store: current, scope: currentScope } = latest.current;
    const turn = ++watch.current;
    const done = () => {
      if (watch.current === turn) syncFromStore();
    };
    current.whenFree(currentScope).then(done, done);
  }, [syncFromStore]);

  // Look the stored request up once the page is in the browser, and again whenever the scope
  // changes or another tab changes the storage. A new scope (another target, organization or
  // user) starts from nothing: the outcome of the earlier one does not carry over.
  useEffect(() => {
    inFlight.current = null;
    busy.current = null;
    memoryRecord.current = null;
    setPersisted(true);
    setState((previous) => (previous.status === "idle" ? previous : { status: "idle" }));
    syncFromStore();
    const onStorage = () => syncFromStore();
    window.addEventListener("storage", onStorage);
    return () => {
      watch.current += 1;
      window.removeEventListener("storage", onStorage);
    };
  }, [scope, syncFromStore]);

  // Applies the classification to the store and the state. Shared by the first send and the check. `sent` is what the
  // request was sent for: the store work is for that scope, the state work only happens while it is still the scope on
  // screen (otherwise the answer is not drawn into the new scope and the result is null).
  const finish = useCallback((sent: Sent, record: PendingRecord, result: ApiResult, classification: WriteClassification, extra: Partial<WriteOutcome> = {}): WriteOutcome | null => {
    const { store: current, scope: currentScope, action: currentAction } = sent;
    const onScreen = sameScope(currentScope, latest.current.scope);
    const requestId = requestIdOf(result) ?? record.requestId;
    const outcome: WriteOutcome = {
      classification,
      ...(result.kind === "problem" ? { problem: result.problem } : {}),
      ...(result.kind === "success" ? { data: result.data } : {}),
      ...(requestId ? { requestId } : {}),
      ...extra,
    };

    if (onScreen) busy.current = classification.reuseKey ? { key: record.key, body: stableStringify(record.body) } : null;

    if (classification.clearStore) {
      current.clear(currentScope);
      if (classification.leaveMarker && currentAction.leaveMarker) {
        current.leaveMarker(currentScope, { sentAt: record.sentAt, requestId });
        if (onScreen) setMarker(current.loadMarker(currentScope));
      }
      if (onScreen) {
        memoryRecord.current = null;
        setState({ status: "settled", phase: classification.phase, outcome });
      }
    } else {
      // The stored request stays. A check that did not count is given back.
      const kept: PendingRecord = {
        ...record,
        recheckUsed: record.recheckUsed && (classification.phase === "first" || classification.consumesRecheck),
        ...(requestId ? { requestId } : {}),
      };
      if (currentScope.userId) current.update(currentScope, { recheckUsed: kept.recheckUsed, requestId: kept.requestId });
      else if (onScreen) memoryRecord.current = kept;
      if (onScreen) setState({ status: "unconfirmed", phase: classification.phase, outcome, pending: pendingOf(kept) });
    }

    if (!onScreen) return null;
    if (classification.kind === "session-expired") latest.current.onAuthRequired();
    return outcome;
  }, []);

  const submit = useCallback(async (body: unknown): Promise<WriteOutcome | null> => {
    if (inFlight.current) return null;
    const mine = {};
    inFlight.current = mine;
    try {
      const { store: current, scope: currentScope, action: currentAction, path: currentPath } = latest.current;
      const sent: Sent = { store: current, scope: currentScope, action: currentAction };
      const onScreen = () => sameScope(currentScope, latest.current.scope);
      // A stored request for this action blocks a second one, whichever tab stored it.
      const stored = loadRecord();
      if (stored) {
        setState((previous) => ({ status: "unconfirmed", outcome: previous.outcome, pending: pendingOf(stored) }));
        return null;
      }

      const run = await current.runExclusive(currentScope, async () => {
        const again = loadRecord();
        if (again) return { kind: "blocked", record: again } as const;

        let input: string;
        let json: string;
        try {
          input = stableStringify(body);
          json = JSON.stringify(body);
        } catch {
          // A body that cannot be encoded can only be refused here; nothing is stored or sent.
          return { kind: "unsent" } as const;
        }
        if (json === undefined) return { kind: "unsent" } as const;

        const key = busy.current && busy.current.body === input ? busy.current.key : newKey();
        const record: PendingRecord = {
          key,
          method: currentAction.method,
          path: currentPath,
          body: JSON.parse(json) as unknown,
          sentAt: Date.now(),
          recheckUsed: false,
          leaveMarker: currentAction.leaveMarker,
        };
        // Stored before the request leaves, so a reload in the air can still check it.
        const saved = current.save(currentScope, record);
        if (!currentScope.userId) memoryRecord.current = record;
        setPersisted(saved);
        setState({ status: "sending", phase: "first" });

        let result: ApiResult;
        try {
          result = await apiWrite(currentPath, { method: record.method, body: record.body, idempotencyKey: key });
        } catch {
          result = { kind: "unavailable" };
        }
        return { kind: "done", outcome: finish(sent, record, result, classifyWrite(result, "first")) } as const;
      });

      if (!run.acquired) {
        if (!onScreen()) return null;
        syncFromStore();
        setState((previous) => (previous.status === "unconfirmed" ? previous : { status: "elsewhere" }));
        waitForOtherTab();
        return null;
      }
      if (run.value.kind === "done") return run.value.outcome;
      if (!onScreen()) return null;
      if (run.value.kind === "blocked") {
        const blocked = run.value.record;
        setState((previous) => ({ status: "unconfirmed", outcome: previous.outcome, pending: pendingOf(blocked) }));
        return null;
      }
      if (run.value.kind === "unsent") {
        const result: ApiResult = { kind: "not-sent" };
        const outcome: WriteOutcome = { classification: classifyWrite(result, "first") };
        busy.current = null;
        setState({ status: "settled", phase: "first", outcome });
        return outcome;
      }
      return null;
    } finally {
      if (inFlight.current === mine) inFlight.current = null;
    }
  }, [finish, loadRecord, syncFromStore, waitForOtherTab]);

  const recheck = useCallback(async (): Promise<WriteOutcome | null> => {
    if (inFlight.current) return null;
    const first = loadRecord();
    if (!first || first.recheckUsed) return null;
    const mine = {};
    inFlight.current = mine;
    try {
      const { store: current, scope: currentScope, action: currentAction, readOrder } = latest.current;
      const sent: Sent = { store: current, scope: currentScope, action: currentAction };
      const run = await current.runExclusive(currentScope, async () => {
        const record = loadRecord();
        if (!record || record.recheckUsed) return null;
        // Counted before anything goes out: a page that dies in the air must not get a second check.
        const counted: PendingRecord = { ...record, recheckUsed: true };
        if (currentScope.userId) current.update(currentScope, { recheckUsed: true });
        else memoryRecord.current = counted;
        setState({ status: "sending", phase: "recheck" });

        let result: ApiResult | null = null;
        let confirmedByRead = false;
        if (currentAction.recheck === "read-order" && readOrder) {
          let read: ApiResult;
          try {
            read = await readOrder();
          } catch {
            read = { kind: "unavailable" };
          }
          if (read.kind === "success") {
            const order = parseOrderDetail(read.data);
            if (order && currentAction.doneStatuses?.includes(order.status)) {
              result = read;
              confirmedByRead = true;
            }
          } else if (read.kind === "problem") {
            const { code, status } = read.problem;
            // The session or the access is gone: sending again would be refused the same way.
            if ((code === "AUTH_REQUIRED" && status === 403) || (code === "ROLE_REQUIRED" && status === 403) ||
                (code === "NOT_FOUND" && status === 404)) {
              result = read;
            }
          }
          // Anything else (still DRAFT, a failed or odd read) does not settle it: send once more.
        }
        if (result === null) {
          try {
            result = await apiWrite(counted.path, { method: counted.method, body: counted.body, idempotencyKey: counted.key });
          } catch {
            result = { kind: "unavailable" };
          }
        }
        return finish(sent, counted, result, classifyWrite(result, "recheck"), confirmedByRead ? { confirmedByRead } : {});
      });

      if (!run.acquired) {
        if (!sameScope(currentScope, latest.current.scope)) return null;
        syncFromStore();
        setState((previous) => (previous.status === "unconfirmed" ? previous : { status: "elsewhere" }));
        waitForOtherTab();
        return null;
      }
      return run.value;
    } finally {
      if (inFlight.current === mine) inFlight.current = null;
    }
  }, [finish, loadRecord, syncFromStore, waitForOtherTab]);

  const reset = useCallback(() => {
    setState((previous) => (previous.status === "settled" ? { status: "idle" } : previous));
  }, []);

  const dismissMarker = useCallback(() => {
    latest.current.store.dismissMarker(latest.current.scope);
    setMarker(null);
  }, []);

  const locked = state.status === "sending" || state.status === "unconfirmed" || state.status === "elsewhere";
  return { state, locked, ready, persisted, marker, submit, recheck, reset, dismissMarker };
}
