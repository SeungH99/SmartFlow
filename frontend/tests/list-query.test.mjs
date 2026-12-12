import assert from "node:assert/strict";
import { test } from "node:test";
import {
  historyPageSize,
  initialListState,
  inventoryListSchema,
  isCursorRejected,
  isInitialList,
  orderListSchema,
  parseCursor,
  parseListQuery,
  queryWithoutCursor,
  replaceListUrl,
  replaceQuery,
  toApiQuery,
  toUrlQuery,
  withFilterChange,
} from "../lib/list-query.ts";

// A cursor as the server gives it (base64url text). The tests never decode it: it is opaque.
const cursorA = "eyJsIjoib3JkZXJzIiwiZCI6Im4iLCJrIjpbIjIwMjYtMTItMDlUMDE6MDA6MDArMDA6MDAiLCJhYmMiXX0";
const cursorB = "eyJsIjoib3JkZXJzIiwiZCI6InAiLCJrIjpbIngiLCJ5Il19";

test("cursor: an absent, empty, too long or malformed value is the first page; a base64url value is kept as it is", () => {
  for (const raw of [undefined, "", " ", "a b", "a+b", "a/b", "a=", "a%20b", "ab\n", "é", "x".repeat(769), "{}", "a.b"]) {
    assert.equal(parseCursor(raw), null, JSON.stringify(raw));
  }
  assert.equal(parseCursor(cursorA), cursorA);
  assert.equal(parseCursor("Ab-_9"), "Ab-_9");
  // Case and length are not touched: a cursor is passed on exactly as received.
  assert.equal(parseCursor("x".repeat(512)), "x".repeat(512));
  assert.equal(parseCursor("x".repeat(768)), "x".repeat(768));
  // A cursor whose key is a 64-character Hangul SKU (the JSON is written as UTF-8) is long and must pass as it is.
  const hangul = Buffer.from(JSON.stringify({ l: "products", d: "n", k: ["가".repeat(64), "11111111-1111-4111-8111-111111111111"] })).toString("base64url");
  assert.ok(hangul.length > 300 && hangul.length <= 768, String(hangul.length));
  assert.equal(parseCursor(hangul), hangul);
  assert.equal(parseCursor("ABCDEF"), "ABCDEF");
});

test("the three sources give the same state", () => {
  const text = `sku=twl&stock_state=AVAILABLE&cursor=${cursorA}`;
  const fromString = parseListQuery(inventoryListSchema, `?${text}`);
  assert.deepEqual(fromString, { cursor: cursorA, search: "twl", filters: { stock_state: "AVAILABLE", low_stock: undefined } });
  assert.deepEqual(parseListQuery(inventoryListSchema, text), fromString);
  assert.deepEqual(parseListQuery(inventoryListSchema, new URLSearchParams(text)), fromString);
  assert.deepEqual(parseListQuery(inventoryListSchema, { sku: "twl", stock_state: "AVAILABLE", cursor: cursorA }), fromString);
});

test("a repeated parameter counts once, by its first value", () => {
  assert.equal(parseListQuery(inventoryListSchema, `cursor=${cursorA}&cursor=${cursorB}`).cursor, cursorA);
  assert.equal(parseListQuery(inventoryListSchema, { cursor: [cursorB, cursorA], sku: ["A", "B"] }).cursor, cursorB);
  assert.equal(parseListQuery(inventoryListSchema, { cursor: [cursorB, cursorA], sku: ["A", "B"] }).search, "A");
});

test("a filter value that is not allowed is dropped", () => {
  for (const bad of ["ALL", "available", "AVAILABLE ", "", "1", "DROP TABLE", "OUT_OF_STOCK,AVAILABLE"]) {
    const state = parseListQuery(inventoryListSchema, { stock_state: bad });
    assert.equal(state.filters.stock_state, undefined, JSON.stringify(bad));
  }
  assert.equal(parseListQuery(inventoryListSchema, "stock_state=OUT_OF_STOCK").filters.stock_state, "OUT_OF_STOCK");
});

test("a parameter the schema does not know is ignored", () => {
  const state = parseListQuery(inventoryListSchema, "product=abc&status=SHIPPED&q=x&sort=name&page=2");
  assert.deepEqual(state, { cursor: null, search: "", filters: { stock_state: undefined, low_stock: undefined } });
});

test("the 부족 toggle (2.0 기능 3) is low_stock=1 in the address and in the API query, and any other value is dropped", () => {
  const on = parseListQuery(inventoryListSchema, "stock_state=AVAILABLE&low_stock=1");
  assert.equal(on.filters.low_stock, "1");
  assert.equal(toUrlQuery(inventoryListSchema, on), "stock_state=AVAILABLE&low_stock=1");
  assert.equal(toApiQuery(inventoryListSchema, on), "stock_state=AVAILABLE&low_stock=1&page_size=50");
  for (const bad of ["0", "true", "", "ON", "1,0", " 1"]) {
    assert.equal(parseListQuery(inventoryListSchema, { low_stock: bad }).filters.low_stock, undefined, JSON.stringify(bad));
  }
  // Off is absent from both queries, and a list with the toggle on is not the initial list.
  const off = withFilterChange(on, { filters: { low_stock: undefined } });
  assert.equal(toApiQuery(inventoryListSchema, off), "stock_state=AVAILABLE&page_size=50");
  assert.equal(isInitialList(inventoryListSchema, on), false);
  assert.equal(isInitialList(inventoryListSchema, parseListQuery(inventoryListSchema, "")), true);
  assert.equal(initialListState(inventoryListSchema).filters.low_stock, undefined);
});

test("the search text is trimmed and an empty one is no search", () => {
  assert.equal(parseListQuery(inventoryListSchema, "sku=%20%20twl-40%20").search, "twl-40");
  assert.equal(parseListQuery(inventoryListSchema, "sku=%20%20").search, "");
  assert.equal(parseListQuery(inventoryListSchema, "").search, "");
});

test("orders: the status fallback is ALL, and 출고 대기 (CONFIRMED,PARTIALLY_SHIPPED) for WAREHOUSE (G13, 2.0 I-4)", () => {
  assert.equal(parseListQuery(orderListSchema("ADMIN"), "").filters.status, "ALL");
  assert.equal(parseListQuery(orderListSchema("SALES"), "").filters.status, "ALL");
  assert.equal(parseListQuery(orderListSchema("WAREHOUSE"), "").filters.status, "CONFIRMED,PARTIALLY_SHIPPED");
  // ALL is an explicit value for WAREHOUSE, so the person can see every order.
  assert.equal(parseListQuery(orderListSchema("WAREHOUSE"), "status=ALL").filters.status, "ALL");
  assert.equal(parseListQuery(orderListSchema("WAREHOUSE"), "status=SHIPPED").filters.status, "SHIPPED");
  assert.equal(parseListQuery(orderListSchema("SALES"), "status=CANCELLED").filters.status, "CANCELLED");
  // A value that is not allowed falls back, it does not keep the bad text.
  assert.equal(parseListQuery(orderListSchema("WAREHOUSE"), "status=BOGUS").filters.status, "CONFIRMED,PARTIALLY_SHIPPED");
  // The two statuses a ship can start from, asked together, are one value of the filter; so are the new statuses (2.0 I-4, E2-10).
  for (const status of ["CONFIRMED,PARTIALLY_SHIPPED", "PARTIALLY_SHIPPED", "CLOSED", "CONFIRMED"]) {
    assert.equal(parseListQuery(orderListSchema("ADMIN"), `status=${encodeURIComponent(status)}`).filters.status, status);
    assert.equal(parseListQuery(orderListSchema("ADMIN"), `status=${status}`).filters.status, status);
  }
  // Only the pair in this order is a value: another order or a pair that is not one of the filter's own falls back.
  assert.equal(parseListQuery(orderListSchema("ADMIN"), "status=PARTIALLY_SHIPPED,CONFIRMED").filters.status, "ALL");
  assert.equal(parseListQuery(orderListSchema("ADMIN"), "status=DRAFT,SHIPPED").filters.status, "ALL");
  assert.equal(parseListQuery(orderListSchema("ADMIN"), "status=confirmed").filters.status, "ALL");
});

test("address: the first page (no cursor), an empty search and a filter at its fallback are not written", () => {
  const admin = orderListSchema("ADMIN");
  assert.equal(toUrlQuery(admin, parseListQuery(admin, "")), "");
  assert.equal(toUrlQuery(admin, parseListQuery(admin, "status=ALL")), "");
  assert.equal(toUrlQuery(admin, parseListQuery(admin, `status=CONFIRMED&q=so-2026&cursor=${cursorA}`)), `q=so-2026&status=CONFIRMED&cursor=${cursorA}`);
  const warehouse = orderListSchema("WAREHOUSE");
  // WAREHOUSE keeps its status in the address (keepInUrl): a bare address is redirected to the 출고 대기 filter, which would lose q and cursor.
  assert.equal(toUrlQuery(warehouse, parseListQuery(warehouse, "")), "status=CONFIRMED%2CPARTIALLY_SHIPPED");
  assert.equal(toUrlQuery(warehouse, parseListQuery(warehouse, "status=ALL")), "status=ALL");
  assert.equal(toUrlQuery(warehouse, parseListQuery(warehouse, `status=CONFIRMED&q=so&cursor=${cursorB}`)), `q=so&status=CONFIRMED&cursor=${cursorB}`);
  assert.equal(toUrlQuery(warehouse, parseListQuery(warehouse, `status=CONFIRMED,PARTIALLY_SHIPPED&q=so`)), "q=so&status=CONFIRMED%2CPARTIALLY_SHIPPED");
});

test("address round trip: writing a state and reading it back gives the state", () => {
  for (const schema of [inventoryListSchema, orderListSchema("ADMIN"), orderListSchema("WAREHOUSE")]) {
    for (const text of ["", `cursor=${cursorA}`, `sku=TWL%2040&cursor=${cursorB}`, "q=a%26b%3Dc", "stock_state=OUT_OF_STOCK&sku=a", `status=SHIPPED&q=x&cursor=${cursorA}`, "status=ALL"]) {
      const state = parseListQuery(schema, text);
      assert.deepEqual(parseListQuery(schema, toUrlQuery(schema, state)), state, `${text}`);
    }
  }
});

test("API query: page_size is always sent, the cursor only when there is one, ALL is not sent", () => {
  const admin = orderListSchema("ADMIN");
  assert.equal(toApiQuery(admin, parseListQuery(admin, "")), "page_size=50");
  assert.equal(toApiQuery(admin, parseListQuery(admin, `status=ALL&cursor=${cursorA}`)), `cursor=${cursorA}&page_size=50`);
  assert.equal(toApiQuery(admin, parseListQuery(admin, `status=SHIPPED&q=so&cursor=${cursorB}`)), `q=so&status=SHIPPED&cursor=${cursorB}&page_size=50`);
  const warehouse = orderListSchema("WAREHOUSE");
  // The default filter is sent as CONFIRMED,PARTIALLY_SHIPPED (the API has no default; the comma goes out as %2C), ALL is left out.
  assert.equal(toApiQuery(warehouse, parseListQuery(warehouse, "")), "status=CONFIRMED%2CPARTIALLY_SHIPPED&page_size=50");
  assert.equal(toApiQuery(warehouse, parseListQuery(warehouse, "status=ALL")), "page_size=50");
  assert.equal(
    toApiQuery(inventoryListSchema, parseListQuery(inventoryListSchema, `sku=twl&stock_state=AVAILABLE&cursor=${cursorA}`)),
    `sku=twl&stock_state=AVAILABLE&cursor=${cursorA}&page_size=50`,
  );
  assert.equal(toApiQuery({ pageSize: historyPageSize }, { cursor: cursorB, search: "", filters: {} }), `cursor=${cursorB}&page_size=20`);
  // `page` is never sent: the API refuses it (400).
  assert.doesNotMatch(toApiQuery(admin, parseListQuery(admin, "page=3")), /(^|&)page=/);
});

test("the cursor reaches the API and the address byte for byte: no decoding, no re-encoding, no case change", () => {
  const odd = "Ab-_9Zz0-_AbCdEf";
  const state = parseListQuery(inventoryListSchema, `cursor=${odd}`);
  assert.equal(state.cursor, odd);
  assert.equal(new URLSearchParams(toApiQuery(inventoryListSchema, state)).get("cursor"), odd);
  assert.equal(new URLSearchParams(toUrlQuery(inventoryListSchema, state)).get("cursor"), odd);
  assert.match(toApiQuery(inventoryListSchema, state), new RegExp(`cursor=${odd}&`));
});

test("API query: the text is encoded so it cannot add parameters", () => {
  const state = parseListQuery(inventoryListSchema, { sku: "a&page=9#x" });
  assert.equal(toApiQuery(inventoryListSchema, state), "sku=a%26page%3D9%23x&page_size=50");
});

test("a state that was built by hand with a bad filter value does not reach the API or the address", () => {
  const state = { cursor: null, search: "", filters: { stock_state: "ALL" } };
  assert.equal(toApiQuery(inventoryListSchema, state), "page_size=50");
  assert.equal(toUrlQuery(inventoryListSchema, state), "");
});

test("changing a filter or the search drops the cursor and keeps the rest", () => {
  const state = parseListQuery(inventoryListSchema, `sku=twl&stock_state=AVAILABLE&cursor=${cursorA}`);
  assert.deepEqual(withFilterChange(state, { filters: { stock_state: "OUT_OF_STOCK" } }), {
    cursor: null, search: "twl", filters: { stock_state: "OUT_OF_STOCK", low_stock: undefined },
  });
  assert.deepEqual(withFilterChange(state, { search: "abc" }), { cursor: null, search: "abc", filters: { stock_state: "AVAILABLE", low_stock: undefined } });
});

test("initial list: the reset target depends on the role, and a list that is already initial says so", () => {
  const warehouse = orderListSchema("WAREHOUSE");
  assert.deepEqual(initialListState(warehouse), { cursor: null, search: "", filters: { status: "CONFIRMED,PARTIALLY_SHIPPED" } });
  assert.equal(isInitialList(warehouse, parseListQuery(warehouse, "")), true);
  assert.equal(isInitialList(warehouse, parseListQuery(warehouse, "status=ALL")), false);
  const admin = orderListSchema("ADMIN");
  assert.equal(isInitialList(admin, parseListQuery(admin, "status=ALL")), true);
  assert.equal(isInitialList(admin, parseListQuery(admin, "status=SHIPPED")), false);
  assert.equal(isInitialList(admin, parseListQuery(admin, "q=so")), false);
  // A later page is still the initial filter: the reset button is about the filter.
  assert.equal(isInitialList(admin, parseListQuery(admin, `cursor=${cursorA}`)), true);
  assert.equal(isInitialList(inventoryListSchema, parseListQuery(inventoryListSchema, "")), true);
  assert.equal(isInitialList(inventoryListSchema, parseListQuery(inventoryListSchema, "stock_state=AVAILABLE")), false);
});

function fakeWindow(url, state = null) {
  const location = new URL(url);
  const calls = [];
  const target = {
    location: {
      get pathname() { return location.pathname; },
      get search() { return location.search; },
      get hash() { return location.hash; },
    },
    history: {
      state,
      replaceState(data, unused, next) {
        calls.push({ data, unused, next });
        const parsed = new URL(next, location);
        location.pathname = parsed.pathname;
        location.search = parsed.search;
        location.hash = parsed.hash;
      },
    },
  };
  return { target, calls, location };
}

test("replaceListUrl writes with replaceState, keeps the history state and every parameter it does not own", () => {
  const sentinel = { smartflowDirtyGuard: true };
  const { target, calls, location } = fakeWindow("http://x.test/o/1/inventory?product=abc&cursor=" + cursorA + "&sku=old#top", sentinel);
  const state = withFilterChange(parseListQuery(inventoryListSchema, location.search), { search: "twl", filters: { stock_state: "AVAILABLE" } });
  replaceListUrl(target, inventoryListSchema, state);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].data, sentinel);
  assert.equal(calls[0].unused, "");
  const written = new URL(calls[0].next, "http://x.test");
  assert.equal(written.pathname, "/o/1/inventory");
  assert.equal(written.hash, "#top");
  assert.equal(written.searchParams.get("product"), "abc");
  assert.equal(written.searchParams.get("sku"), "twl");
  assert.equal(written.searchParams.get("stock_state"), "AVAILABLE");
  // Back to the first page, so the cursor is gone.
  assert.equal(written.searchParams.has("cursor"), false);
});

test("replaceListUrl removes a filter that returned to its fallback and leaves no empty query", () => {
  const { target, calls } = fakeWindow("http://x.test/o/1/orders?status=SHIPPED&q=so&cursor=" + cursorB);
  replaceListUrl(target, orderListSchema("ADMIN"), initialListState(orderListSchema("ADMIN")));
  assert.equal(calls[0].next, "/o/1/orders");
});

test("replaceQuery sets and deletes single parameters", () => {
  const { target, calls } = fakeWindow("http://x.test/o/1/inventory?sku=a&product=p1");
  replaceQuery(target, { product: "p2", sku: null, extra: "1" });
  assert.equal(calls[0].next, "/o/1/inventory?product=p2&extra=1");
});

test("replaceListUrl writes a cursor to the address as it is and keeps the other parameters", () => {
  const { target, calls } = fakeWindow("http://x.test/o/1/orders?status=DRAFT&q=so");
  replaceListUrl(target, orderListSchema("ADMIN"), parseListQuery(orderListSchema("ADMIN"), `status=DRAFT&q=so&cursor=${cursorA}`));
  assert.equal(calls[0].next, `/o/1/orders?status=DRAFT&q=so&cursor=${cursorA}`);
});

test("isCursorRejected: only a 400 INVALID_INPUT that names /cursor", () => {
  const invalid = (errors, status = 400) => ({ code: "INVALID_INPUT", status, errors });
  assert.equal(isCursorRejected(invalid([{ field: "/cursor", message: "x" }])), true);
  assert.equal(isCursorRejected(invalid([{ field: "/page_size", message: "x" }, { field: "/cursor", message: "x" }])), true);
  assert.equal(isCursorRejected(invalid([{ field: "/page_size", message: "x" }])), false);
  assert.equal(isCursorRejected(invalid([{ field: "/stock_state", message: "x" }])), false);
  assert.equal(isCursorRejected(invalid([])), false);
  assert.equal(isCursorRejected(invalid([{ field: "/cursor", message: "x" }], 500)), false);
  assert.equal(isCursorRejected({ code: "NOT_FOUND", status: 404 }), false);
  assert.equal(isCursorRejected({ code: "AUTH_REQUIRED", status: 401 }), false);
  assert.equal(isCursorRejected(undefined), false);
});

test("queryWithoutCursor keeps every other parameter by its first value and drops the cursor", () => {
  assert.equal(queryWithoutCursor({ cursor: cursorA }), "");
  assert.equal(queryWithoutCursor({ product: "p1", cursor: cursorA, sku: ["a", "b"], gone: undefined }), "product=p1&sku=a");
  assert.equal(queryWithoutCursor({ status: "DRAFT", q: "a b" }), "status=DRAFT&q=a+b");
});
