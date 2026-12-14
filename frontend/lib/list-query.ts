// List state in the address (Rulings G12, Decisions 143): cursor, filters and a search text. The URL is the source of truth, so a
// reload, the back button and a link all open the same list. Pure and erasable TypeScript (node --test imports it);
// the one helper that touches the browser takes `window` as an argument.

export type FilterSpec = {
  // The only values the address may carry. Anything else is dropped.
  allowed: readonly string[];
  // What an absent parameter means. A value equal to the fallback is not written to the address.
  // For example S05 for WAREHOUSE is "CONFIRMED" and for the others "ALL" (Rulings G13).
  fallback?: string;
  // Values that are not sent to the API (S05: "ALL" means no status parameter).
  omitFromApi?: readonly string[];
  // Write the value to the address even when it equals the fallback. S05 for WAREHOUSE: a bare address is redirected to
  // status=CONFIRMED, so an address that lost the status (with q and cursor) would not survive a reload.
  keepInUrl?: boolean;
};

export type ListSchema = {
  pageSize: number;
  // Name of the search parameter, the same in the address and in the API ("sku" for S03, "q" for S05).
  search?: string;
  // Filter name to its spec. The names are the same in the address and in the API.
  filters?: Readonly<Record<string, FilterSpec>>;
};

export type ListState = {
  // Where the list is read from: the `cursor` the server gave (next_cursor or previous_cursor), or null for the first page.
  // It is an opaque string: it is passed through exactly as it was received and never parsed or re-encoded.
  cursor: string | null;
  search: string;
  filters: Record<string, string | undefined>;
};

// What a page or a browser can hand over: a query string, URLSearchParams, or the object Next gives a server page
// as searchParams (a repeated parameter is an array: the first value counts).
export type QuerySource =
  | string
  | URLSearchParams
  | Readonly<Record<string, string | readonly string[] | undefined>>;

// The API cursor is base64url text of at most 768 characters (backend/config/pagination.py: the JSON is written as
// UTF-8, so a long non-ASCII SKU makes a long cursor). An address with anything else in `cursor` is dropped here as no cursor (the first page), so a junk value is never sent. This is a shape guard, not a
// parse: a well-formed value is kept as it is, and the server decides whether it is a cursor it handed out.
const cursorShape = /^[A-Za-z0-9_-]{1,768}$/;

function firstValue(source: QuerySource, name: string): string | undefined {
  if (typeof source === "string") return new URLSearchParams(source).get(name) ?? undefined;
  if (source instanceof URLSearchParams) return source.get(name) ?? undefined;
  const value = source[name];
  return Array.isArray(value) ? value[0] : (value as string | undefined);
}

// An absent, empty or malformed cursor is the first page.
export function parseCursor(raw: string | undefined): string | null {
  return raw !== undefined && cursorShape.test(raw) ? raw : null;
}

export function parseListQuery(schema: ListSchema, source: QuerySource): ListState {
  const filters: Record<string, string | undefined> = {};
  for (const [name, spec] of Object.entries(schema.filters ?? {})) {
    const raw = firstValue(source, name);
    filters[name] = raw !== undefined && spec.allowed.includes(raw) ? raw : spec.fallback;
  }
  const rawSearch = schema.search ? firstValue(source, schema.search) : undefined;
  return {
    cursor: parseCursor(firstValue(source, "cursor")),
    search: rawSearch?.trim() ?? "",
    filters,
  };
}

// The query for the address, without "?". The first page (no cursor), an empty search and a filter at its fallback are left out
// (a filter with keepInUrl stays).
export function toUrlQuery(schema: ListSchema, state: ListState): string {
  return new URLSearchParams(urlEntries(schema, state)).toString();
}

function urlEntries(schema: ListSchema, state: ListState): [string, string][] {
  const entries: [string, string][] = [];
  if (schema.search && state.search.trim() !== "") entries.push([schema.search, state.search.trim()]);
  for (const [name, spec] of Object.entries(schema.filters ?? {})) {
    const value = state.filters[name];
    if (value === undefined || !spec.allowed.includes(value)) continue;
    if (value !== spec.fallback || spec.keepInUrl) entries.push([name, value]);
  }
  if (state.cursor !== null) entries.push(["cursor", state.cursor]);
  return entries;
}

// The query for the API, without "?". `page_size` is always sent, so one list has one key whoever builds the request.
// The API takes `cursor`; `next_cursor` and `previous_cursor` from a response go back as `cursor` unchanged (Decisions 143).
export function toApiQuery(schema: ListSchema, state: ListState): string {
  const entries: [string, string][] = [];
  if (schema.search && state.search.trim() !== "") entries.push([schema.search, state.search.trim()]);
  for (const [name, spec] of Object.entries(schema.filters ?? {})) {
    const value = state.filters[name];
    if (value === undefined || !spec.allowed.includes(value)) continue;
    if (spec.omitFromApi?.includes(value)) continue;
    entries.push([name, value]);
  }
  if (state.cursor !== null) entries.push(["cursor", state.cursor]);
  entries.push(["page_size", String(schema.pageSize)]);
  return new URLSearchParams(entries).toString();
}

// The two lists of T4 (Rulings G12, G13, G15). Both list 50 rows a page.
// S03: sku is a prefix search; stock_state is AVAILABLE or OUT_OF_STOCK, absent means all.
// low_stock (2.0 기능 3, the [부족] toggle): "1" keeps only the products the server found below their safety stock; absent means off.
// It is an AND with stock_state and the search (Decisions 183).
export const inventoryListSchema: ListSchema = {
  pageSize: 50,
  search: "sku",
  filters: { stock_state: { allowed: ["AVAILABLE", "OUT_OF_STOCK"] }, low_stock: { allowed: ["1"] } },
};

// S05: status is DRAFT, CONFIRMED, PARTIALLY_SHIPPED, SHIPPED, CLOSED, CANCELLED, the awaiting-ship pair (「출고 대기」: CONFIRMED,PARTIALLY_SHIPPED, sent to the
// API as it is, 2.0 I-4 E2-10) or ALL. Absent means 「출고 대기」 for WAREHOUSE and ALL for the others.
// ALL is a value of its own (it is how WAREHOUSE asks for every order) and is not sent to the API.
export function orderListSchema(role: string): ListSchema {
  return {
    pageSize: 50,
    search: "q",
    filters: {
      status: {
        allowed: ["DRAFT", "CONFIRMED,PARTIALLY_SHIPPED", "CONFIRMED", "PARTIALLY_SHIPPED", "SHIPPED", "CLOSED", "CANCELLED", "ALL"],
        fallback: role === "WAREHOUSE" ? "CONFIRMED,PARTIALLY_SHIPPED" : "ALL",
        omitFromApi: ["ALL"],
        keepInUrl: role === "WAREHOUSE",
      },
    },
  };
}

// The history panel reads 20 rows at a time (Rulings G12).
export const historyPageSize = 20;

// A new state after the person changes a filter or the search: the cursor is dropped (the first page).
export function withFilterChange(
  state: ListState,
  change: { search?: string; filters?: Record<string, string | undefined> },
): ListState {
  return {
    cursor: null,
    search: change.search ?? state.search,
    filters: { ...state.filters, ...change.filters },
  };
}

// True when no search text is set and every filter is at its fallback: the list is as it opens ("처음 필터").
export function isInitialList(schema: ListSchema, state: ListState): boolean {
  if (state.search.trim() !== "") return false;
  return Object.entries(schema.filters ?? {}).every(([name, spec]) => state.filters[name] === spec.fallback);
}

// The state that "필터 초기화" returns to: no search, every filter at its fallback, the first page.
export function initialListState(schema: ListSchema): ListState {
  const filters: Record<string, string | undefined> = {};
  for (const [name, spec] of Object.entries(schema.filters ?? {})) filters[name] = spec.fallback;
  return { cursor: null, search: "", filters };
}

// What the browser objects the helpers use. `window` in the app, a stub in tests.
export type HistoryTarget = {
  location: { pathname: string; search: string; hash: string };
  history: { state: unknown; replaceState(data: unknown, unused: string, url?: string | URL | null): void };
};

// Set (a string) or delete (null) parameters in the address and keep every other parameter. The URL changes with
// history.replaceState, so there is no navigation and no new history entry (Global 6). The current history state is
// passed through: the dirty guard keeps its sentinel in it and Next keeps its own marks.
export function replaceQuery(target: HistoryTarget, updates: Readonly<Record<string, string | null>>): void {
  const params = new URLSearchParams(target.location.search);
  for (const [name, value] of Object.entries(updates)) {
    if (value === null) params.delete(name);
    else params.set(name, value);
  }
  const query = params.toString();
  target.history.replaceState(target.history.state, "", `${target.location.pathname}${query ? `?${query}` : ""}${target.location.hash}`);
}

// True when the API refused the list's `cursor`: 400 INVALID_INPUT with the pointer /cursor among the errors (the cursor is
// tampered, from another list, or cannot be read). The screen then drops the cursor and reads the first page.
export function isCursorRejected(problem: { code: string; status: number; errors?: readonly { field: string }[] } | undefined): boolean {
  return problem?.code === "INVALID_INPUT" && problem.status === 400 && (problem.errors ?? []).some((error) => error.field === "/cursor");
}

// The address's own parameters without `cursor`, as a query string without "?" (the server page redirects here when the
// API rejects the address's cursor). A repeated parameter counts by its first value.
export function queryWithoutCursor(source: Readonly<Record<string, string | readonly string[] | undefined>>): string {
  const rest = new URLSearchParams();
  for (const [name, value] of Object.entries(source)) {
    const first = Array.isArray(value) ? value[0] : (value as string | undefined);
    if (name !== "cursor" && first !== undefined) rest.set(name, first);
  }
  return rest.toString();
}

// Write a list state into the address. Parameters the list does not own (a selected product, for example) stay.
export function replaceListUrl(target: HistoryTarget, schema: ListSchema, state: ListState): void {
  const updates: Record<string, string | null> = { cursor: null };
  if (schema.search) updates[schema.search] = null;
  for (const name of Object.keys(schema.filters ?? {})) updates[name] = null;
  for (const [name, value] of urlEntries(schema, state)) updates[name] = value;
  replaceQuery(target, updates);
}

// The query for an excel export (2.0 I-10): the filters of the list as the API reads them, and nothing about the page. The export is the whole
// filter result in one file, so the cursor and `page_size` stay out. `fileFormat` is the API's `file_format` (absent means xlsx).
export function toExportQuery(schema: ListSchema, state: ListState, fileFormat?: "xlsx" | "csv"): string {
  const params = new URLSearchParams(toApiQuery(schema, { ...state, cursor: null }));
  params.delete("page_size");
  if (fileFormat && fileFormat !== "xlsx") params.set("file_format", fileFormat);
  return params.toString();
}
