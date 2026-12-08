// Fakes for the browser storage and navigator.locks, shared by the store and the hook tests.
// Two stores built on the same fakes behave like two tabs of one browser.

// A Storage that lives in a Map. Two stores built on the same one behave like two tabs.
export function fakeStorage() {
  const map = new Map();
  return {
    map,
    get length() { return map.size; },
    key: (index) => [...map.keys()][index] ?? null,
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => { map.set(key, String(value)); },
    removeItem: (key) => { map.delete(key); },
  };
}

// navigator.locks as far as the store uses it. With { ifAvailable: true } the callback gets null when the name is
// held. Without options the request waits its turn, runs holding the lock and frees it (first come, first served).
// One instance shared by two stores is "the same browser".
export function fakeLocks() {
  const held = new Set();
  const waiting = new Map();
  async function run(name, callback) {
    held.add(name);
    try {
      return await callback({ name });
    } finally {
      held.delete(name);
      const next = waiting.get(name)?.shift();
      if (next) next();
    }
  }
  return {
    held,
    async request(name, optionsOrCallback, maybeCallback) {
      if (typeof optionsOrCallback === "function") {
        if (held.has(name)) {
          await new Promise((resolve) => {
            if (!waiting.has(name)) waiting.set(name, []);
            waiting.get(name).push(resolve);
          });
        }
        return run(name, optionsOrCallback);
      }
      if (optionsOrCallback?.ifAvailable !== true) throw new Error("the store must ask for ifAvailable");
      if (held.has(name)) return maybeCallback(null);
      return run(name, maybeCallback);
    },
  };
}
