import assert from "node:assert/strict";
import { test } from "node:test";
import {
  historyPageSize,
  initialListState,
  inventoryListSchema,
  isInitialList,
  orderListSchema,
  parseListQuery,
  parsePage,
  replaceListUrl,
  replaceQuery,
  toApiQuery,
  toUrlQuery,
  withFilterChange,
} from "../lib/list-query.ts";

test("page: a missing, zero, negative, decimal, text or huge value is page 1", () => {
  for (const raw of [undefined, "", "0", "00", "-1", "-0", "1.5", "abc", " 2", "2 ", "+2", "1e3", "0x10", "1234567890", "９"]) {
    assert.equal(parsePage(raw), 1, JSON.stringify(raw));
  }
  assert.equal(parsePage("1"), 1);
  assert.equal(parsePage("3"), 3);
  assert.equal(parsePage("026"), 26);
  assert.equal(parsePage("999999999"), 999999999);
});

test("the three sources give the same state", () => {
  const text = "sku=twl&stock_state=AVAILABLE&page=3";
  const fromString = parseListQuery(inventoryListSchema, `?${text}`);
  assert.deepEqual(fromString, { page: 3, search: "twl", filters: { stock_state: "AVAILABLE" } });
  assert.deepEqual(parseListQuery(inventoryListSchema, text), fromString);
  assert.deepEqual(parseListQuery(inventoryListSchema, new URLSearchParams(text)), fromString);
  assert.deepEqual(parseListQuery(inventoryListSchema, { sku: "twl", stock_state: "AVAILABLE", page: "3" }), fromString);
});

test("a repeated parameter counts once, by its first value", () => {
  assert.equal(parseListQuery(inventoryListSchema, "page=2&page=9").page, 2);
  assert.equal(parseListQuery(inventoryListSchema, { page: ["4", "9"], sku: ["A", "B"] }).page, 4);
  assert.equal(parseListQuery(inventoryListSchema, { page: ["4", "9"], sku: ["A", "B"] }).search, "A");
});

test("a filter value that is not allowed is dropped", () => {
  for (const bad of ["ALL", "available", "AVAILABLE ", "", "1", "DROP TABLE", "OUT_OF_STOCK,AVAILABLE"]) {
    const state = parseListQuery(inventoryListSchema, { stock_state: bad });
    assert.equal(state.filters.stock_state, undefined, JSON.stringify(bad));
  }
  assert.equal(parseListQuery(inventoryListSchema, "stock_state=OUT_OF_STOCK").filters.stock_state, "OUT_OF_STOCK");
});

test("a parameter the schema does not know is ignored", () => {
  const state = parseListQuery(inventoryListSchema, "product=abc&status=SHIPPED&q=x&sort=name");
  assert.deepEqual(state, { page: 1, search: "", filters: { stock_state: undefined } });
});

test("the search text is trimmed and an empty one is no search", () => {
  assert.equal(parseListQuery(inventoryListSchema, "sku=%20%20twl-40%20").search, "twl-40");
  assert.equal(parseListQuery(inventoryListSchema, "sku=%20%20").search, "");
  assert.equal(parseListQuery(inventoryListSchema, "").search, "");
});

test("orders: the status fallback is ALL, and CONFIRMED for WAREHOUSE (G13)", () => {
  assert.equal(parseListQuery(orderListSchema("ADMIN"), "").filters.status, "ALL");
  assert.equal(parseListQuery(orderListSchema("SALES"), "").filters.status, "ALL");
  assert.equal(parseListQuery(orderListSchema("WAREHOUSE"), "").filters.status, "CONFIRMED");
  // ALL is an explicit value for WAREHOUSE, so the person can see every order.
  assert.equal(parseListQuery(orderListSchema("WAREHOUSE"), "status=ALL").filters.status, "ALL");
  assert.equal(parseListQuery(orderListSchema("WAREHOUSE"), "status=SHIPPED").filters.status, "SHIPPED");
  // A value that is not allowed falls back, it does not keep the bad text.
  assert.equal(parseListQuery(orderListSchema("WAREHOUSE"), "status=BOGUS").filters.status, "CONFIRMED");
  assert.equal(parseListQuery(orderListSchema("ADMIN"), "status=confirmed").filters.status, "ALL");
});

test("address: page 1, an empty search and a filter at its fallback are not written", () => {
  const admin = orderListSchema("ADMIN");
  assert.equal(toUrlQuery(admin, parseListQuery(admin, "")), "");
  assert.equal(toUrlQuery(admin, parseListQuery(admin, "status=ALL&page=1")), "");
  assert.equal(toUrlQuery(admin, parseListQuery(admin, "status=CONFIRMED&q=so-2026&page=2")), "q=so-2026&status=CONFIRMED&page=2");
  const warehouse = orderListSchema("WAREHOUSE");
  // WAREHOUSE keeps its status in the address (keepInUrl): a bare address is redirected to status=CONFIRMED, which would lose q and page.
  assert.equal(toUrlQuery(warehouse, parseListQuery(warehouse, "")), "status=CONFIRMED");
  assert.equal(toUrlQuery(warehouse, parseListQuery(warehouse, "status=ALL")), "status=ALL");
  assert.equal(toUrlQuery(warehouse, parseListQuery(warehouse, "status=CONFIRMED&q=so&page=3")), "q=so&status=CONFIRMED&page=3");
});

test("address round trip: writing a state and reading it back gives the state", () => {
  for (const schema of [inventoryListSchema, orderListSchema("ADMIN"), orderListSchema("WAREHOUSE")]) {
    for (const text of ["", "page=7", "sku=TWL%2040&page=2", "q=a%26b%3Dc", "stock_state=OUT_OF_STOCK&sku=a", "status=SHIPPED&q=x&page=3", "status=ALL"]) {
      const state = parseListQuery(schema, text);
      assert.deepEqual(parseListQuery(schema, toUrlQuery(schema, state)), state, `${text}`);
    }
  }
});

test("API query: page is always sent, ALL is not, page_size only when it is not 50", () => {
  const admin = orderListSchema("ADMIN");
  assert.equal(toApiQuery(admin, parseListQuery(admin, "")), "page=1");
  assert.equal(toApiQuery(admin, parseListQuery(admin, "status=ALL&page=4")), "page=4");
  assert.equal(toApiQuery(admin, parseListQuery(admin, "status=SHIPPED&q=so&page=2")), "q=so&status=SHIPPED&page=2");
  const warehouse = orderListSchema("WAREHOUSE");
  // The default filter is sent as CONFIRMED (the API has no default), ALL is left out.
  assert.equal(toApiQuery(warehouse, parseListQuery(warehouse, "")), "status=CONFIRMED&page=1");
  assert.equal(toApiQuery(warehouse, parseListQuery(warehouse, "status=ALL")), "page=1");
  assert.equal(toApiQuery(inventoryListSchema, parseListQuery(inventoryListSchema, "sku=twl&stock_state=AVAILABLE&page=2")), "sku=twl&stock_state=AVAILABLE&page=2");
  assert.equal(toApiQuery({ pageSize: historyPageSize }, { page: 3, search: "", filters: {} }), "page=3&page_size=20");
});

test("API query: the text is encoded so it cannot add parameters", () => {
  const state = parseListQuery(inventoryListSchema, { sku: "a&page=9#x" });
  assert.equal(toApiQuery(inventoryListSchema, state), "sku=a%26page%3D9%23x&page=1");
});

test("a state that was built by hand with a bad filter value does not reach the API or the address", () => {
  const state = { page: 1, search: "", filters: { stock_state: "ALL" } };
  assert.equal(toApiQuery(inventoryListSchema, state), "page=1");
  assert.equal(toUrlQuery(inventoryListSchema, state), "");
});

test("changing a filter or the search goes back to page 1 and keeps the rest", () => {
  const state = parseListQuery(inventoryListSchema, "sku=twl&stock_state=AVAILABLE&page=5");
  assert.deepEqual(withFilterChange(state, { filters: { stock_state: "OUT_OF_STOCK" } }), {
    page: 1, search: "twl", filters: { stock_state: "OUT_OF_STOCK" },
  });
  assert.deepEqual(withFilterChange(state, { search: "abc" }), { page: 1, search: "abc", filters: { stock_state: "AVAILABLE" } });
});

test("initial list: the reset target depends on the role, and a list that is already initial says so", () => {
  const warehouse = orderListSchema("WAREHOUSE");
  assert.deepEqual(initialListState(warehouse), { page: 1, search: "", filters: { status: "CONFIRMED" } });
  assert.equal(isInitialList(warehouse, parseListQuery(warehouse, "")), true);
  assert.equal(isInitialList(warehouse, parseListQuery(warehouse, "status=ALL")), false);
  const admin = orderListSchema("ADMIN");
  assert.equal(isInitialList(admin, parseListQuery(admin, "status=ALL")), true);
  assert.equal(isInitialList(admin, parseListQuery(admin, "status=SHIPPED")), false);
  assert.equal(isInitialList(admin, parseListQuery(admin, "q=so")), false);
  // A later page is still the initial filter: the reset button is about the filter.
  assert.equal(isInitialList(admin, parseListQuery(admin, "page=3")), true);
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
  const { target, calls, location } = fakeWindow("http://x.test/o/1/inventory?product=abc&page=2&sku=old#top", sentinel);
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
  // Back to page 1, so the page parameter is gone.
  assert.equal(written.searchParams.has("page"), false);
});

test("replaceListUrl removes a filter that returned to its fallback and leaves no empty query", () => {
  const { target, calls } = fakeWindow("http://x.test/o/1/orders?status=SHIPPED&q=so&page=3");
  replaceListUrl(target, orderListSchema("ADMIN"), initialListState(orderListSchema("ADMIN")));
  assert.equal(calls[0].next, "/o/1/orders");
});

test("replaceQuery sets and deletes single parameters", () => {
  const { target, calls } = fakeWindow("http://x.test/o/1/inventory?sku=a&product=p1");
  replaceQuery(target, { product: "p2", sku: null, extra: "1" });
  assert.equal(calls[0].next, "/o/1/inventory?product=p2&extra=1");
});
