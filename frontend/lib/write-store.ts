// Where a write that has no known result keeps its idempotency key and body, so that the one
// [결과 확인] can send the same request again after a reload (R1, D2: localStorage, 24 hours).
//
// The store takes the browser storage and the Web Locks manager as arguments. node --test hands
// it fakes, the app hands it localStorage and navigator.locks (browserWriteStore).
//
// Rules this file keeps:
//   - every entry belongs to one user, one organization, one action and one target, and the user
//     is part of the key. With no user id nothing is read and nothing is written (G4).
//   - a stored request is dropped 24 hours after it was sent (D12). If the action leaves a mark
//     for a request lost without a result (receipt, draft-create), the drop leaves a bodyless mark
//     that lives 7 days (D11).
//   - logging out drops every stored request and turns the ones that leave a mark into marks.
//     A session that only expired drops nothing (R7): the caller simply does not call it.
//   - another user logging in drops the stored requests and the marks of everyone else.
//   - if the storage throws (full, blocked), the entry lives in memory for this page and a reload
//     loses it (75번). save() says which happened.
//   - the CSRF token and any password are never stored: a record holds only the fields below.
//
// The module is imported by node --test directly, so it uses only erasable TypeScript syntax and
// relative imports with the .ts extension.

export const pendingTtlMs = 24 * 60 * 60 * 1000;
export const markerTtlMs = 7 * 24 * 60 * 60 * 1000;
// A lock of the fallback kind outlives one request and its check, and no more. A tab that died
// while holding it frees the action after this long.
export const fallbackLockTtlMs = 60 * 1000;
// How often the storage lock is looked at while waiting for it (only where the browser has no Web Locks).
export const fallbackLockPollMs = 500;

export type KeyValueStore = {
  readonly length: number;
  key(index: number): string | null;
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
};

// The part of navigator.locks this file uses.
export type LockManagerLike = {
  request<T>(name: string, options: { ifAvailable: true }, callback: (lock: object | null) => Promise<T>): Promise<T>;
  // Without options: waits for the lock, runs the callback holding it, then frees it.
  request<T>(name: string, callback: (lock: object | null) => Promise<T>): Promise<T>;
};

export type WriteScope = {
  userId: string | null | undefined;
  orgId: string;
  action: string;
  target: string;
};

export type PendingRecord = {
  // The Idempotency-Key of the request.
  key: string;
  method: "POST" | "PATCH" | "DELETE";
  // The path the request goes to, so the check does not have to rebuild it.
  path: string;
  body: unknown;
  // When the request was sent, in epoch milliseconds. The 24 hours count from here.
  sentAt: number;
  // The one [결과 확인] has been used.
  recheckUsed: boolean;
  // The request id of the last unconfirmed answer, to show it again after a reload.
  requestId?: string;
  // Dropping this record without a result leaves a bodyless mark (receipt, draft-create).
  leaveMarker: boolean;
};

export type Marker = {
  action: string;
  sentAt: number;
  requestId?: string;
  // When the mark was left. The 7 days count from here.
  writtenAt: number;
};

export type Exclusive<T> = { acquired: true; value: T } | { acquired: false };

export type WriteStore = {
  load(scope: WriteScope): PendingRecord | null;
  // true: the browser storage holds it. false: it is only in memory (or nowhere, with no user id).
  save(scope: WriteScope, record: PendingRecord): boolean;
  update(scope: WriteScope, patch: Partial<Pick<PendingRecord, "recheckUsed" | "requestId">>): void;
  clear(scope: WriteScope): void;
  loadMarker(scope: WriteScope): Marker | null;
  leaveMarker(scope: WriteScope, marker: Omit<Marker, "action" | "writtenAt">): void;
  dismissMarker(scope: WriteScope): void;
  // Logout: every stored request goes, the ones that leave a mark become marks.
  clearOnLogout(): void;
  // A different user is signed in: everything of every other user goes.
  clearOtherUsers(userId: string | null | undefined): void;
  // Drops the expired entries without waiting for a screen to ask for them.
  sweepExpired(): void;
  // Runs fn while no other tab (or this one) runs another exclusive of the same scope.
  runExclusive<T>(scope: WriteScope, fn: () => Promise<T>): Promise<Exclusive<T>>;
  // Resolves once no one holds the exclusive of this scope (at once when no one does). It does not take the lock for
  // good. A tab that could not start because another tab holds the work waits on this instead of on a storage event,
  // which never comes when the other tab could not write to the storage. With Web Locks it queues on the same lock;
  // with the storage lock it looks again every fallbackLockPollMs, and the lock expires after fallbackLockTtlMs.
  whenFree(scope: WriteScope): Promise<void>;
};

export type WriteStoreOptions = {
  storage?: KeyValueStore | null;
  locks?: LockManagerLike | null;
  now?: () => number;
  // An id that tells this store instance from another tab's, for the fallback lock.
  instanceId?: string;
};

const pendingPrefix = "sf:pending:";
const markerPrefix = "sf:marker:";
const lockPrefix = "sf:lock:";

function suffixOf(scope: WriteScope): string | null {
  if (typeof scope.userId !== "string" || scope.userId === "" || !scope.orgId || !scope.action || !scope.target) return null;
  return [scope.userId, scope.orgId, scope.action, scope.target].map(encodeURIComponent).join(":");
}

// Splits "<userId>:<orgId>:<action>:<target>" back into its parts.
function partsOf(suffix: string): { userId: string; action: string } | null {
  const parts = suffix.split(":");
  if (parts.length !== 4) return null;
  try {
    return { userId: decodeURIComponent(parts[0]), action: decodeURIComponent(parts[2]) };
  } catch {
    return null;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseRecord(raw: string): PendingRecord | null {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(value) || typeof value.key !== "string" || value.key === "" ||
      (value.method !== "POST" && value.method !== "PATCH" && value.method !== "DELETE") || typeof value.path !== "string" ||
      typeof value.sentAt !== "number" || !Number.isFinite(value.sentAt) ||
      typeof value.recheckUsed !== "boolean" || typeof value.leaveMarker !== "boolean" ||
      (value.requestId !== undefined && typeof value.requestId !== "string")) {
    return null;
  }
  const record: PendingRecord = {
    key: value.key, method: value.method, path: value.path, body: value.body, sentAt: value.sentAt,
    recheckUsed: value.recheckUsed, leaveMarker: value.leaveMarker,
  };
  if (value.requestId !== undefined) record.requestId = value.requestId;
  return record;
}

function parseMarker(raw: string): Marker | null {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(value) || typeof value.action !== "string" || typeof value.sentAt !== "number" ||
      typeof value.writtenAt !== "number" || (value.requestId !== undefined && typeof value.requestId !== "string")) {
    return null;
  }
  const marker: Marker = { action: value.action, sentAt: value.sentAt, writtenAt: value.writtenAt };
  if (value.requestId !== undefined) marker.requestId = value.requestId;
  return marker;
}

export function createWriteStore(options: WriteStoreOptions = {}): WriteStore {
  const { storage = null, locks = null, now = Date.now } = options;
  const instanceId = options.instanceId ?? `${now()}-${Math.random().toString(36).slice(2)}`;
  // Entries the storage refused. They live as long as this page.
  const memory = new Map<string, string>();
  // The fallback lock also guards this page against itself.
  const heldHere = new Set<string>();

  function read(key: string): string | null {
    try {
      const stored = storage?.getItem(key) ?? null;
      if (stored !== null) return stored;
    } catch {
      // Unreadable storage: only memory is left.
    }
    return memory.get(key) ?? null;
  }

  function write(key: string, value: string): boolean {
    try {
      if (!storage) throw new Error("no storage");
      storage.setItem(key, value);
      memory.delete(key);
      return true;
    } catch {
      memory.set(key, value);
      return false;
    }
  }

  function remove(key: string): void {
    memory.delete(key);
    try {
      storage?.removeItem(key);
    } catch {
      // Nothing more can be done for an entry the storage will not release.
    }
  }

  function keysWithPrefix(prefix: string): string[] {
    const keys = new Set<string>();
    try {
      for (let index = 0; storage && index < storage.length; index += 1) {
        const key = storage.key(index);
        if (key !== null && key.startsWith(prefix)) keys.add(key);
      }
    } catch {
      // Unreadable storage: memory only.
    }
    for (const key of memory.keys()) if (key.startsWith(prefix)) keys.add(key);
    return [...keys];
  }

  function writeMarkerAt(suffix: string, marker: Marker): void {
    write(markerPrefix + suffix, JSON.stringify(marker));
  }

  // Reads a stored request by its suffix, dropping it (and leaving the mark it leaves) when it is
  // older than 24 hours or when it is not one of ours.
  function loadPending(suffix: string): PendingRecord | null {
    const key = pendingPrefix + suffix;
    const raw = read(key);
    if (raw === null) return null;
    const record = parseRecord(raw);
    if (!record) {
      remove(key);
      return null;
    }
    if (now() - record.sentAt >= pendingTtlMs) {
      remove(key);
      const parts = partsOf(suffix);
      if (record.leaveMarker && parts) {
        writeMarkerAt(suffix, { action: parts.action, sentAt: record.sentAt, requestId: record.requestId, writtenAt: now() });
      }
      return null;
    }
    return record;
  }

  function loadMarkerAt(suffix: string): Marker | null {
    const key = markerPrefix + suffix;
    const raw = read(key);
    if (raw === null) return null;
    const marker = parseMarker(raw);
    if (!marker || now() - marker.writtenAt >= markerTtlMs) {
      remove(key);
      return null;
    }
    return marker;
  }

  function readLock(key: string): { owner: string; expiresAt: number } | null {
    const raw = read(key);
    if (raw === null) return null;
    try {
      const value: unknown = JSON.parse(raw);
      if (isRecord(value) && typeof value.owner === "string" && typeof value.expiresAt === "number") {
        return { owner: value.owner, expiresAt: value.expiresAt };
      }
    } catch {
      // A damaged lock entry is the same as none.
    }
    return null;
  }

  // The fallback for a browser without navigator.locks: a lock entry in the storage, with an
  // expiry so that a closed tab does not hold the action forever. Two tabs that write at the same
  // instant can both pass this. The server replays the same key and body to the same result, so
  // what is at risk is the count of checks, not the data (D14).
  async function fallbackExclusive<T>(suffix: string, fn: () => Promise<T>): Promise<Exclusive<T>> {
    if (heldHere.has(suffix)) return { acquired: false };
    const key = lockPrefix + suffix;
    const other = readLock(key);
    if (other && other.owner !== instanceId && other.expiresAt > now()) return { acquired: false };
    heldHere.add(suffix);
    try {
      write(key, JSON.stringify({ owner: instanceId, expiresAt: now() + fallbackLockTtlMs }));
      if (readLock(key)?.owner !== instanceId) return { acquired: false };
      return { acquired: true, value: await fn() };
    } finally {
      heldHere.delete(suffix);
      if (readLock(key)?.owner === instanceId) remove(key);
    }
  }

  async function runExclusive<T>(scope: WriteScope, fn: () => Promise<T>): Promise<Exclusive<T>> {
    const suffix = suffixOf(scope);
    // Without a user there is nothing to protect or to be protected from.
    if (suffix === null) return { acquired: true, value: await fn() };
    if (locks) {
      let entered = false;
      try {
        return await locks.request<Exclusive<T>>(`sf-write:${suffix}`, { ifAvailable: true }, async (lock) => {
          entered = true;
          if (!lock) return { acquired: false } as const;
          return { acquired: true, value: await fn() } as const;
        });
      } catch (error) {
        // The lock manager refused before running the callback (an insecure context, say).
        // An error from fn itself must not be swallowed or run twice.
        if (entered) throw error;
      }
    }
    return fallbackExclusive(suffix, fn);
  }

  function lockHeldByOther(suffix: string): boolean {
    if (heldHere.has(suffix)) return true;
    const other = readLock(lockPrefix + suffix);
    return other !== null && other.owner !== instanceId && other.expiresAt > now();
  }

  async function whenFree(scope: WriteScope): Promise<void> {
    const suffix = suffixOf(scope);
    if (suffix === null) return;
    if (locks) {
      let entered = false;
      try {
        await locks.request<void>(`sf-write:${suffix}`, async () => {
          entered = true;
        });
        return;
      } catch {
        // The lock manager refused before running the callback: look at the storage lock instead.
        if (entered) return;
      }
    }
    while (lockHeldByOther(suffix)) {
      await new Promise<void>((resolve) => setTimeout(resolve, fallbackLockPollMs));
    }
  }

  return {
    load(scope) {
      const suffix = suffixOf(scope);
      return suffix === null ? null : loadPending(suffix);
    },

    save(scope, record) {
      const suffix = suffixOf(scope);
      if (suffix === null) return false;
      return write(pendingPrefix + suffix, JSON.stringify(record));
    },

    update(scope, patch) {
      const suffix = suffixOf(scope);
      if (suffix === null) return;
      const record = loadPending(suffix);
      if (record) write(pendingPrefix + suffix, JSON.stringify({ ...record, ...patch }));
    },

    clear(scope) {
      const suffix = suffixOf(scope);
      if (suffix !== null) remove(pendingPrefix + suffix);
    },

    loadMarker(scope) {
      const suffix = suffixOf(scope);
      return suffix === null ? null : loadMarkerAt(suffix);
    },

    leaveMarker(scope, marker) {
      const suffix = suffixOf(scope);
      if (suffix !== null) writeMarkerAt(suffix, { action: scope.action, ...marker, writtenAt: now() });
    },

    dismissMarker(scope) {
      const suffix = suffixOf(scope);
      if (suffix !== null) remove(markerPrefix + suffix);
    },

    clearOnLogout() {
      for (const key of keysWithPrefix(pendingPrefix)) {
        const suffix = key.slice(pendingPrefix.length);
        const raw = read(key);
        const record = raw === null ? null : parseRecord(raw);
        const parts = partsOf(suffix);
        remove(key);
        if (record?.leaveMarker && parts) {
          writeMarkerAt(suffix, { action: parts.action, sentAt: record.sentAt, requestId: record.requestId, writtenAt: now() });
        }
      }
      for (const key of keysWithPrefix(lockPrefix)) remove(key);
    },

    clearOtherUsers(userId) {
      for (const prefix of [pendingPrefix, markerPrefix, lockPrefix]) {
        for (const key of keysWithPrefix(prefix)) {
          const parts = partsOf(key.slice(prefix.length));
          // An entry that is not ours to read (no user, or damaged) is not kept either.
          if (!parts || typeof userId !== "string" || userId === "" || parts.userId !== userId) remove(key);
        }
      }
    },

    sweepExpired() {
      for (const key of keysWithPrefix(pendingPrefix)) loadPending(key.slice(pendingPrefix.length));
      for (const key of keysWithPrefix(markerPrefix)) loadMarkerAt(key.slice(markerPrefix.length));
    },

    runExclusive,
    whenFree,
  };
}

// The store the app uses: localStorage and navigator.locks when the page has them. Reading
// window.localStorage can throw (blocked cookies), which the store treats as "no storage".
let browserStore: WriteStore | undefined;

export function browserWriteStore(): WriteStore {
  if (browserStore) return browserStore;
  let storage: KeyValueStore | null = null;
  let locks: LockManagerLike | null = null;
  try {
    storage = typeof window === "undefined" ? null : window.localStorage;
  } catch {
    storage = null;
  }
  if (typeof navigator !== "undefined" && "locks" in navigator && navigator.locks) {
    locks = navigator.locks as unknown as LockManagerLike;
  }
  browserStore = createWriteStore({ storage, locks });
  return browserStore;
}
