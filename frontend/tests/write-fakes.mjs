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

// navigator.locks as far as the store uses it: ifAvailable gives the callback null when the name
// is held. One instance shared by two stores is "the same browser".
export function fakeLocks() {
  const held = new Set();
  return {
    held,
    async request(name, options, callback) {
      if (options?.ifAvailable !== true) throw new Error("the store must ask for ifAvailable");
      if (held.has(name)) return callback(null);
      held.add(name);
      try {
        return await callback({ name });
      } finally {
        held.delete(name);
      }
    },
  };
}
