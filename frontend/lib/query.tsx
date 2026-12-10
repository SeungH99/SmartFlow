"use client";

// The read side of the app: the TanStack Query client and the scope every query and write
// belongs to. A screen wraps its content in <QueryProvider userId orgId> once.
//
// Settings (open-items R3, D5):
//   - queries are keyed [userId, orgId, ...parts], so one user's or organization's cached rows can
//     never answer another's request (queryKey).
//   - staleTime is 0: a cached row is shown at once but always read again. Showing the old value
//     while that happens, and the aria-busy and the 300ms skeleton rule, are the list screens' job.
//   - a read is retried once, and only when the failure may be passing (no answer, a 5xx).
//     Retrying a 400, 403 or 404 would not change the answer.
//   - a read that comes back 403 AUTH_REQUIRED tells the app the session has ended
//     (AuthRequiredContext). The default does nothing; the shell supplies the real one.
//   - signing out and moving to another organization clear the whole cache.

import {
  QueryCache,
  QueryClient,
  QueryClientProvider,
  useQueryClient,
} from "@tanstack/react-query";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { ApiResult, Problem } from "./api.ts";
import { browserWriteStore } from "./write-store.ts";

// Called when any read or write finds out the session has ended (403 AUTH_REQUIRED). It must not
// throw. The shell replaces it with the session-expired screen.
export const AuthRequiredContext = createContext<() => void>(() => {});

export type QueryScope = { userId: string; orgId: string };

export const QueryScopeContext = createContext<QueryScope | null>(null);

export function useQueryScope(): QueryScope {
  const scope = useContext(QueryScopeContext);
  if (!scope) throw new Error("useQueryScope must be used inside <QueryProvider>");
  return scope;
}

// [userId, orgId, ...parts]
export function queryKey(scope: QueryScope, ...parts: readonly unknown[]) {
  return [scope.userId, scope.orgId, ...parts] as const;
}

// Reads the queries of `keys` again after a write, as new reads sent after it. A plain invalidateQueries is not enough: a query that has no
// data yet (a search just typed, a page just opened) and is already fetching hands its own read back to the invalidation instead of starting
// another, and that read was sent BEFORE the write, so its answer can still hold what the write removed (a deleted row comes back and stays).
// Cancelling the reads in the air first makes the refresh a new read. The cancelled answer is dropped.
export function refreshAfterWrite(client: QueryClient, keys: readonly (readonly unknown[])[]): Promise<void> {
  return Promise.all(keys.map((queryKey) => client.cancelQueries({ queryKey })))
    .then(() => Promise.all(keys.map((queryKey) => client.invalidateQueries({ queryKey }))))
    .then(() => undefined);
}

// Why a read has no data. kind "shape" is a 2xx whose body is not the documented shape.
export class ReadError extends Error {
  readonly kind: "problem" | "unavailable" | "aborted" | "shape";
  readonly problem: Problem | undefined;

  constructor(kind: "problem" | "unavailable" | "aborted" | "shape", problem?: Problem) {
    super(problem ? `${problem.code} (${problem.status})` : `read failed: ${kind}`);
    this.name = "ReadError";
    this.kind = kind;
    this.problem = problem;
  }
}

// For a queryFn: returns the checked data, or throws a ReadError the screen can tell apart.
export function unwrapRead<T>(result: ApiResult, parse: (data: unknown) => T | null): T {
  if (result.kind === "success") {
    const parsed = parse(result.data);
    if (parsed === null) throw new ReadError("shape");
    return parsed;
  }
  if (result.kind === "problem") throw new ReadError("problem", result.problem);
  if (result.kind === "aborted") throw new ReadError("aborted");
  // "not-sent" only comes from writes.
  throw new ReadError("unavailable");
}

export function isAuthRequiredError(error: unknown): boolean {
  return error instanceof ReadError && error.problem?.code === "AUTH_REQUIRED" && error.problem.status === 403;
}

// One retry, and only for a failure that can pass.
export function shouldRetryRead(failureCount: number, error: unknown): boolean {
  if (failureCount >= 1 || !(error instanceof ReadError)) return false;
  if (error.kind === "unavailable") return true;
  return error.kind === "problem" && (error.problem?.status ?? 0) >= 500;
}

export const readRetryDelayMs = 500;

export function createQueryClient(onAuthRequired: () => void): QueryClient {
  return new QueryClient({
    queryCache: new QueryCache({
      onError: (error) => {
        if (isAuthRequiredError(error)) onAuthRequired();
      },
    }),
    defaultOptions: {
      queries: { staleTime: 0, retry: shouldRetryRead, retryDelay: readRetryDelayMs },
      // A write is never retried by the library. useWrite owns its key, its check and its limit.
      mutations: { retry: false },
    },
  });
}

export function QueryProvider({ userId, orgId, children }: { userId: string; orgId: string; children: ReactNode }) {
  const onAuthRequired = useContext(AuthRequiredContext);
  const latestHandler = useRef(onAuthRequired);
  useEffect(() => {
    latestHandler.current = onAuthRequired;
  }, [onAuthRequired]);
  const [client] = useState(() => createQueryClient(() => latestHandler.current()));
  const scope = useMemo(() => ({ userId, orgId }), [userId, orgId]);

  // The same provider seeing another user or organization must not keep the old rows.
  const lastScope = useRef(scope);
  useEffect(() => {
    if (lastScope.current.userId !== userId || lastScope.current.orgId !== orgId) client.clear();
    lastScope.current = scope;
  }, [client, scope, userId, orgId]);

  // A different user signing in drops what the previous one left in the browser (G18), and
  // expired entries are dropped without waiting for a form to ask.
  useEffect(() => {
    const store = browserWriteStore();
    store.clearOtherUsers(userId);
    store.sweepExpired();
  }, [userId]);

  return (
    <QueryScopeContext.Provider value={scope}>
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    </QueryScopeContext.Provider>
  );
}

// For the logout button: call the returned function after the logout request succeeded (or the
// session turned out to be gone already). It empties the cache and drops the stored writes, which
// become bodyless marks where an action leaves one. A session that only expired does not call it.
export function useLogoutCleanup(): () => void {
  const client = useQueryClient();
  return useCallback(() => {
    client.clear();
    browserWriteStore().clearOnLogout();
  }, [client]);
}

// For the organization switcher: call it before leaving for another organization.
export function useOrganizationSwitchCleanup(): () => void {
  const client = useQueryClient();
  return useCallback(() => client.clear(), [client]);
}
