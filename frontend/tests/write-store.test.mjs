import assert from "node:assert/strict";
import { test } from "node:test";
import { createWriteStore, fallbackLockPollMs, fallbackLockTtlMs, markerTtlMs, pendingTtlMs } from "../lib/write-store.ts";
import { fakeLocks, fakeStorage } from "./write-fakes.mjs";

const hour = 60 * 60 * 1000;
const day = 24 * hour;

function clock(start = Date.UTC(2026, 11, 8)) {
  const time = { now: start, tick: (ms) => { time.now += ms; } };
  return time;
}

const userA = "user-a";
const userB = "user-b";
const scopeOf = (overrides = {}) => ({ userId: userA, orgId: "org-1", action: "receipt", target: "collection", ...overrides });
const recordOf = (overrides = {}) => ({
  key: "00000000-0000-4000-8000-000000000001", method: "POST", path: "/api/v1/organizations/org-1/receipts/",
  body: { product_id: "p-1", quantity: 120 }, sentAt: Date.UTC(2026, 11, 8), recheckUsed: false, leaveMarker: true, ...overrides,
});

function setup(options = {}) {
  const storage = options.storage ?? fakeStorage();
  const time = options.time ?? clock();
  const store = createWriteStore({ storage, locks: options.locks ?? null, now: () => time.now, instanceId: options.instanceId });
  return { storage, time, store };
}

// Value: protects=the next user of this browser cannot send the previous user's request;
// fails_when=the key lacks the user, the organization, the action or the target, or the user id
// is not required; no_claim=a browser that was cleaned by the user.
test("a stored request is keyed by user, organization, action and target, and only those four read it back", () => {
  const { storage, store } = setup();
  const scope = scopeOf();
  assert.equal(store.save(scope, recordOf()), true);
  assert.deepEqual([...storage.map.keys()], ["sf:pending:user-a:org-1:receipt:collection"]);

  assert.deepEqual(store.load(scope), recordOf());
  for (const other of [{ userId: userB }, { orgId: "org-2" }, { action: "draft-create" }, { target: "order-9" }]) {
    assert.equal(store.load(scopeOf(other)), null, JSON.stringify(other));
  }
  // A second target of the same action is a second entry, not an overwrite.
  store.save(scopeOf({ action: "confirm", target: "order-9" }), recordOf({ key: "k-confirm", leaveMarker: false }));
  assert.equal(store.load(scopeOf({ action: "confirm", target: "order-9" })).key, "k-confirm");
  assert.equal(store.load(scope).key, recordOf().key);
});

test("without a user id nothing is read and nothing is written", () => {
  const { storage, store } = setup();
  const filled = scopeOf();
  store.save(filled, recordOf());
  store.leaveMarker(filled, { sentAt: 1 });
  const before = JSON.stringify([...storage.map]);

  for (const userId of [undefined, null, ""]) {
    const scope = scopeOf({ userId });
    assert.equal(store.load(scope), null);
    assert.equal(store.loadMarker(scope), null);
    assert.equal(store.save(scope, recordOf({ key: "intruder" })), false);
    store.leaveMarker(scope, { sentAt: 1 });
    store.update(scope, { recheckUsed: true });
    store.clear(scope);
    store.dismissMarker(scope);
  }
  assert.equal(JSON.stringify([...storage.map]), before);
});

test("the stored value holds the key, method, path, body, times and flags, and no token or password", () => {
  const { storage, store } = setup();
  store.save(scopeOf(), recordOf({ requestId: "req-1" }));
  const stored = JSON.parse(storage.map.get("sf:pending:user-a:org-1:receipt:collection"));
  assert.deepEqual(Object.keys(stored).sort(), ["body", "key", "leaveMarker", "method", "path", "recheckUsed", "requestId", "sentAt"]);
});

test("a stored request is dropped 24 hours after it was sent", () => {
  const { storage, time, store } = setup();
  const sentAt = time.now;
  store.save(scopeOf({ action: "confirm", target: "o-1" }), recordOf({ sentAt, leaveMarker: false }));
  time.tick(pendingTtlMs - 1);
  assert.notEqual(store.load(scopeOf({ action: "confirm", target: "o-1" })), null);
  time.tick(1);
  assert.equal(store.load(scopeOf({ action: "confirm", target: "o-1" })), null);
  assert.equal(storage.map.size, 0, "the expired entry is removed, and an action without a mark leaves none");
});

// Value: protects=a request lost for good is still shown once to the person who sent it;
// fails_when=the mark is left for confirm or ship, is not left for receipt or draft-create,
// or is kept longer than 7 days.
test("dropping a lost receipt or draft after 24 hours leaves a bodyless mark that lasts 7 days", () => {
  const { storage, time, store } = setup();
  const sentAt = time.now;
  const scope = scopeOf();
  store.save(scope, recordOf({ sentAt, requestId: "req-9" }));
  time.tick(pendingTtlMs);
  assert.equal(store.load(scope), null);

  assert.deepEqual([...storage.map.keys()], ["sf:marker:user-a:org-1:receipt:collection"]);
  const marker = store.loadMarker(scope);
  assert.deepEqual(marker, { action: "receipt", sentAt, requestId: "req-9", writtenAt: time.now });
  assert.ok(!JSON.stringify(marker).includes("quantity"), "the mark has no body");

  time.tick(markerTtlMs - 1);
  assert.notEqual(store.loadMarker(scope), null);
  time.tick(1);
  assert.equal(store.loadMarker(scope), null);
  assert.equal(storage.map.size, 0);

  store.save(scope, recordOf());
  store.leaveMarker(scope, { sentAt: 5 });
  store.dismissMarker(scope);
  assert.equal(store.loadMarker(scope), null);
  assert.equal(markerTtlMs, 7 * day);
});

test("sweepExpired drops expired requests and marks without a screen asking for them", () => {
  const { storage, time, store } = setup();
  store.save(scopeOf(), recordOf({ sentAt: time.now }));
  store.save(scopeOf({ action: "draft-create" }), recordOf({ sentAt: time.now + 23 * hour }));
  time.tick(pendingTtlMs);
  store.sweepExpired();
  assert.deepEqual([...storage.map.keys()].sort(), ["sf:marker:user-a:org-1:receipt:collection", "sf:pending:user-a:org-1:draft-create:collection"]);
  time.tick(markerTtlMs);
  store.sweepExpired();
  // The receipt mark is 7 days old and goes; the draft is now 24 hours old and becomes a mark.
  assert.deepEqual([...storage.map.keys()], ["sf:marker:user-a:org-1:draft-create:collection"]);
});

// Value: protects=the next account cannot run the previous account's request, while a session
// that only expired keeps it (R7); fails_when=logout leaves a stored request, or expiry drops one.
test("logging out drops every stored request, turns receipts and drafts into marks, and keeps marks; a session that only expired drops nothing", () => {
  const { storage, time, store } = setup();
  store.save(scopeOf(), recordOf({ requestId: "req-1" }));
  store.save(scopeOf({ action: "draft-create" }), recordOf({ key: "k2" }));
  store.save(scopeOf({ action: "confirm", target: "o-1" }), recordOf({ key: "k3", leaveMarker: false }));
  store.save(scopeOf({ userId: userB, orgId: "org-2" }), recordOf({ key: "k4" }));
  store.leaveMarker(scopeOf({ action: "receipt", target: "old" }), { sentAt: 1 });

  // Session expiry has no store call: the entries are all still there.
  assert.equal(storage.map.size, 5);
  assert.notEqual(store.load(scopeOf()), null);

  store.clearOnLogout();
  const keys = [...storage.map.keys()].sort();
  assert.deepEqual(keys, [
    "sf:marker:user-a:org-1:draft-create:collection",
    "sf:marker:user-a:org-1:receipt:collection",
    "sf:marker:user-a:org-1:receipt:old",
    "sf:marker:user-b:org-2:receipt:collection",
  ]);
  assert.deepEqual(store.loadMarker(scopeOf()), { action: "receipt", sentAt: recordOf().sentAt, requestId: "req-1", writtenAt: time.now });
  assert.equal(store.load(scopeOf()), null);
});

test("another user signing in drops the stored requests, marks and locks of everyone else", () => {
  const { storage, store } = setup();
  store.save(scopeOf(), recordOf());
  store.leaveMarker(scopeOf({ action: "draft-create" }), { sentAt: 1 });
  store.save(scopeOf({ userId: userB }), recordOf({ key: "kb" }));
  storage.map.set("sf:lock:user-a:org-1:receipt:collection", JSON.stringify({ owner: "x", expiresAt: Number.MAX_SAFE_INTEGER }));
  storage.map.set("sf:pending:%E0%A4%A:org:a:b", "{}"); // damaged: not ours to keep
  storage.map.set("unrelated", "kept");

  store.clearOtherUsers(userB);
  assert.deepEqual([...storage.map.keys()].sort(), ["sf:pending:user-b:org-1:receipt:collection", "unrelated"]);

  store.clearOtherUsers(null);
  assert.deepEqual([...storage.map.keys()], ["unrelated"]);
});

test("update changes only the check flag and request id, and a damaged entry reads as none and is removed", () => {
  const { storage, store } = setup();
  const scope = scopeOf();
  store.save(scope, recordOf());
  store.update(scope, { recheckUsed: true, requestId: "req-3" });
  assert.deepEqual(store.load(scope), recordOf({ recheckUsed: true, requestId: "req-3" }));
  store.update(scopeOf({ action: "ship", target: "none" }), { recheckUsed: true });
  assert.equal(storage.map.size, 1, "update does not create an entry");

  for (const damaged of ["{", "null", "[]", JSON.stringify({ key: "k" }), JSON.stringify({ ...recordOf(), method: "PUT" })]) {
    storage.map.set("sf:pending:user-a:org-1:receipt:collection", damaged);
    assert.equal(store.load(scope), null, damaged);
    assert.equal(storage.map.size, 0, damaged);
  }
});

// Value: protects=a browser whose storage is full or blocked still lets the one check run before
// a reload; fails_when=the store throws or drops the request; no_claim=the request after a reload.
test("a storage that throws keeps the request in memory and says it is not stored", () => {
  const storage = fakeStorage();
  const broken = { ...storage, setItem() { throw new DOMException("full", "QuotaExceededError"); } };
  const { store } = setup({ storage: broken });
  assert.equal(store.save(scopeOf(), recordOf()), false);
  assert.deepEqual(store.load(scopeOf()), recordOf());
  assert.equal(storage.map.size, 0);
  store.update(scopeOf(), { recheckUsed: true });
  assert.equal(store.load(scopeOf()).recheckUsed, true);
  store.clear(scopeOf());
  assert.equal(store.load(scopeOf()), null);

  const unreadable = { length: 0, key: () => null, getItem() { throw new Error("blocked"); }, setItem() { throw new Error("blocked"); }, removeItem() { throw new Error("blocked"); } };
  const second = createWriteStore({ storage: unreadable });
  assert.equal(second.save(scopeOf(), recordOf({ sentAt: Date.now() })), false);
  assert.notEqual(second.load(scopeOf()), null);
  second.clearOnLogout();
  assert.equal(createWriteStore({ storage: null }).save(scopeOf(), recordOf()), false);
});

// ---------------------------------------------------------------------------------------------
// Exclusive work across tabs

test("while one holder works on an action, a second write of the same action does not start", async () => {
  const locks = fakeLocks();
  const storage = fakeStorage();
  const tab1 = createWriteStore({ storage, locks });
  const tab2 = createWriteStore({ storage, locks });
  const events = [];
  let release;
  const gate = new Promise((resolve) => { release = resolve; });

  const first = tab1.runExclusive(scopeOf(), async () => { events.push("tab1 start"); await gate; events.push("tab1 end"); return "one"; });
  await new Promise((resolve) => setImmediate(resolve));

  // The same action in the other tab, and in the same tab: both are turned away without waiting.
  assert.deepEqual(await tab2.runExclusive(scopeOf(), async () => { events.push("tab2 ran"); return "two"; }), { acquired: false });
  assert.deepEqual(await tab1.runExclusive(scopeOf(), async () => { events.push("tab1 again ran"); }), { acquired: false });
  // Another action, another target, another user and another organization are not blocked.
  for (const other of [{ action: "draft-create" }, { target: "o-2" }, { userId: userB }, { orgId: "org-2" }]) {
    assert.deepEqual(await tab2.runExclusive(scopeOf(other), async () => "free"), { acquired: true, value: "free" }, JSON.stringify(other));
  }

  release();
  assert.deepEqual(await first, { acquired: true, value: "one" });
  assert.deepEqual(events, ["tab1 start", "tab1 end"]);
  // Released: the next one starts, and a throwing holder releases too.
  await assert.rejects(tab2.runExclusive(scopeOf(), async () => { throw new Error("boom"); }), /boom/);
  assert.deepEqual(await tab1.runExclusive(scopeOf(), async () => "after"), { acquired: true, value: "after" });
  assert.equal(locks.held.size, 0);
});

// Value: protects=a browser without navigator.locks still blocks the second tab; fails_when=the
// fallback lets two holders in, never lets go, or lets a dead tab hold the action forever.
test("without navigator.locks the storage lock blocks another tab, frees itself, and expires", async () => {
  const storage = fakeStorage();
  const time = clock();
  const make = (instanceId) => createWriteStore({ storage, locks: null, now: () => time.now, instanceId });
  const tab1 = make("tab-1");
  const tab2 = make("tab-2");
  let release;
  const gate = new Promise((resolve) => { release = resolve; });

  const first = tab1.runExclusive(scopeOf(), async () => { await gate; return "one"; });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(await tab2.runExclusive(scopeOf(), async () => "two"), { acquired: false });
  assert.deepEqual(await tab1.runExclusive(scopeOf(), async () => "same tab"), { acquired: false });
  assert.deepEqual(await tab2.runExclusive(scopeOf({ action: "ship", target: "o-1" }), async () => "other"), { acquired: true, value: "other" });

  release();
  assert.deepEqual(await first, { acquired: true, value: "one" });
  assert.deepEqual([...storage.map.keys()], [], "the lock entry is removed when the work ends");
  assert.deepEqual(await tab2.runExclusive(scopeOf(), async () => "two"), { acquired: true, value: "two" });

  // A tab that died while holding the lock leaves an entry; it stops counting after the ttl.
  storage.map.set("sf:lock:user-a:org-1:receipt:collection", JSON.stringify({ owner: "dead-tab", expiresAt: time.now + fallbackLockTtlMs }));
  assert.deepEqual(await tab2.runExclusive(scopeOf(), async () => "x"), { acquired: false });
  time.tick(fallbackLockTtlMs);
  assert.deepEqual(await tab2.runExclusive(scopeOf(), async () => "x"), { acquired: true, value: "x" });
  // A failing holder lets go too.
  await assert.rejects(tab1.runExclusive(scopeOf(), async () => { throw new Error("boom"); }), /boom/);
  assert.equal(storage.map.size, 0);
});

test("a lock manager that refuses falls back to the storage lock, and an error from the work runs it once", async () => {
  const refusing = { request: async () => { throw new TypeError("insecure context"); } };
  const storage = fakeStorage();
  const store = createWriteStore({ storage, locks: refusing });
  assert.deepEqual(await store.runExclusive(scopeOf(), async () => "ran"), { acquired: true, value: "ran" });

  let runs = 0;
  const locks = fakeLocks();
  const working = createWriteStore({ storage, locks });
  await assert.rejects(working.runExclusive(scopeOf(), async () => { runs += 1; throw new Error("from the work"); }), /from the work/);
  assert.equal(runs, 1);
});

test("without a user id the work runs and nothing is locked", async () => {
  const locks = fakeLocks();
  const store = createWriteStore({ storage: fakeStorage(), locks });
  assert.deepEqual(await store.runExclusive(scopeOf({ userId: undefined }), async () => 1), { acquired: true, value: 1 });
  assert.equal(locks.held.size, 0);
});

// Value: protects=a tab that was turned away because another tab holds the work is told when the work is free, with no
// storage event (the other tab may not be able to write the storage); fails_when=whenFree returns while the holder
// still works, waits for a storage change, or never returns after the holder ends.
test("whenFree waits on the same lock and returns when the holder ends, without any storage write", async () => {
  const locks = fakeLocks();
  const storage = fakeStorage();
  const tab1 = createWriteStore({ storage, locks });
  const tab2 = createWriteStore({ storage, locks });
  // Nothing held: it returns at once.
  await tab2.whenFree(scopeOf());

  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const holding = tab1.runExclusive(scopeOf(), () => gate);
  await new Promise((resolve) => setImmediate(resolve));
  let freed = false;
  const waiting = tab2.whenFree(scopeOf()).then(() => { freed = true; });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(freed, false, "the holder still works");
  // Another action is not what it waits for.
  await tab2.whenFree(scopeOf({ action: "ship", target: "o-1" }));

  release();
  await holding;
  await waiting;
  assert.equal(freed, true);
  assert.equal(storage.map.size, 0, "no storage was written, so no storage event could have fired");
  assert.equal(locks.held.size, 0);
  assert.deepEqual(await tab2.runExclusive(scopeOf(), async () => "next"), { acquired: true, value: "next" });
});

test("whenFree without navigator.locks looks at the storage lock again and again, and stops when it frees or expires", async () => {
  const storage = fakeStorage();
  const time = clock();
  const make = (instanceId) => createWriteStore({ storage, locks: null, now: () => time.now, instanceId });
  const tab1 = make("tab-1");
  const tab2 = make("tab-2");
  await tab2.whenFree(scopeOf());

  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const holding = tab1.runExclusive(scopeOf(), () => gate);
  await new Promise((resolve) => setImmediate(resolve));
  let freed = false;
  const waiting = tab2.whenFree(scopeOf()).then(() => { freed = true; });
  await new Promise((resolve) => setTimeout(resolve, fallbackLockPollMs + 100));
  assert.equal(freed, false);
  release();
  await holding;
  await waiting;
  assert.equal(freed, true);

  // A dead tab's entry stops counting at its expiry, so the wait is bounded.
  storage.map.set("sf:lock:user-a:org-1:receipt:collection", JSON.stringify({ owner: "dead-tab", expiresAt: time.now + fallbackLockTtlMs }));
  let expired = false;
  const waitingOnDead = tab2.whenFree(scopeOf()).then(() => { expired = true; });
  await new Promise((resolve) => setTimeout(resolve, fallbackLockPollMs + 100));
  assert.equal(expired, false);
  time.tick(fallbackLockTtlMs);
  await waitingOnDead;
  assert.equal(expired, true);
});

test("whenFree with a refusing lock manager falls back to the storage lock, and with no user id returns at once", async () => {
  const refusing = { request: async () => { throw new TypeError("insecure context"); } };
  const store = createWriteStore({ storage: fakeStorage(), locks: refusing });
  await store.whenFree(scopeOf());
  await store.whenFree(scopeOf({ userId: undefined }));
});
