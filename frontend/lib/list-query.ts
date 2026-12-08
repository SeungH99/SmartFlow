// List state in the address (Rulings G12): page, filters and a search text. The URL is the source of truth, so a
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
  // status=CONFIRMED, so an address that lost the status (with q and page) would not survive a reload.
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
  page: number;
  search: string;
  filters: Record<string, string | undefined>;
};

// What a page or a browser can hand over: a query string, URLSearchParams, or the object Next gives a server page
// as searchParams (a repeated parameter is an array: the first value counts).
export type QuerySource =
  | string
  | URLSearchParams
  | Readonly<Record<string, string | readonly string[] | undefined>>;

// The API takes up to 9 digits for page (backend/config/pagination.py). A longer number is not a page.
const pageDigits = /^[0-9]{1,9}$/;

// The list size the backend uses when page_size is absent.
export const defaultApiPageSize = 50;

function firstValue(source: QuerySource, name: string): string | undefined {
  if (typeof source === "string") return new URLSearchParams(source).get(name) ?? undefined;
  if (source instanceof URLSearchParams) return source.get(name) ?? undefined;
  const value = source[name];
  return Array.isArray(value) ? value[0] : (value as string | undefined);
}

// 0, a negative number, a decimal, text, an empty value or a huge number is page 1.
export function parsePage(raw: string | undefined): number {
  if (raw === undefined || !pageDigits.test(raw)) return 1;
  const page = Number(raw);
  return page >= 1 ? page : 1;
}

export function parseListQuery(schema: ListSchema, source: QuerySource): ListState {
  const filters: Record<string, string | undefined> = {};
  for (const [name, spec] of Object.entries(schema.filters ?? {})) {
    const raw = firstValue(source, name);
    filters[name] = raw !== undefined && spec.allowed.includes(raw) ? raw : spec.fallback;
  }
  const rawSearch = schema.search ? firstValue(source, schema.search) : undefined;
  return {
    page: parsePage(firstValue(source, "page")),
    search: rawSearch?.trim() ?? "",
    filters,
  };
}

// The query for the address, without "?". Page 1, an empty search and a filter at its fallback are left out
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
  if (state.page > 1) entries.push(["page", String(state.page)]);
  return entries;
}

// The query for the API, without "?". `page` is always sent, so one list has one key whoever builds the request.
// The API takes only the page number; `next` and `previous` from a response are never followed (Rulings G12).
export function toApiQuery(schema: ListSchema, state: ListState): string {
  const entries: [string, string][] = [];
  if (schema.search && state.search.trim() !== "") entries.push([schema.search, state.search.trim()]);
  for (const [name, spec] of Object.entries(schema.filters ?? {})) {
    const value = state.filters[name];
    if (value === undefined || !spec.allowed.includes(value)) continue;
    if (spec.omitFromApi?.includes(value)) continue;
    entries.push([name, value]);
  }
  entries.push(["page", String(state.page)]);
  if (schema.pageSize !== defaultApiPageSize) entries.push(["page_size", String(schema.pageSize)]);
  return new URLSearchParams(entries).toString();
}

// The two lists of T4 (Rulings G12, G13, G15). Both list 50 rows a page.
// S03: sku is a prefix search; stock_state is AVAILABLE or OUT_OF_STOCK, absent means all.
export const inventoryListSchema: ListSchema = {
  pageSize: 50,
  search: "sku",
  filters: { stock_state: { allowed: ["AVAILABLE", "OUT_OF_STOCK"] } },
};

// S05: status is DRAFT, CONFIRMED, SHIPPED or ALL. Absent means CONFIRMED for WAREHOUSE and ALL for the others.
// ALL is a value of its own (it is how WAREHOUSE asks for every order) and is not sent to the API.
export function orderListSchema(role: string): ListSchema {
  return {
    pageSize: 50,
    search: "q",
    filters: {
      status: {
        allowed: ["DRAFT", "CONFIRMED", "SHIPPED", "ALL"],
        fallback: role === "WAREHOUSE" ? "CONFIRMED" : "ALL",
        omitFromApi: ["ALL"],
        keepInUrl: role === "WAREHOUSE",
      },
    },
  };
}

// The history panel reads 20 rows at a time (Rulings G12).
export const historyPageSize = 20;

// A new state after the person changes a filter or the search: back to page 1.
export function withFilterChange(
  state: ListState,
  change: { search?: string; filters?: Record<string, string | undefined> },
): ListState {
  return {
    page: 1,
    search: change.search ?? state.search,
    filters: { ...state.filters, ...change.filters },
  };
}

// True when no search text is set and every filter is at its fallback: the list is as it opens ("처음 필터").
export function isInitialList(schema: ListSchema, state: ListState): boolean {
  if (state.search.trim() !== "") return false;
  return Object.entries(schema.filters ?? {}).every(([name, spec]) => state.filters[name] === spec.fallback);
}

// The state that "필터 초기화" returns to: no search, every filter at its fallback, page 1.
export function initialListState(schema: ListSchema): ListState {
  const filters: Record<string, string | undefined> = {};
  for (const [name, spec] of Object.entries(schema.filters ?? {})) filters[name] = spec.fallback;
  return { page: 1, search: "", filters };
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

// Write a list state into the address. Parameters the list does not own (a selected product, for example) stay.
export function replaceListUrl(target: HistoryTarget, schema: ListSchema, state: ListState): void {
  const updates: Record<string, string | null> = { page: null };
  if (schema.search) updates[schema.search] = null;
  for (const name of Object.keys(schema.filters ?? {})) updates[name] = null;
  for (const [name, value] of urlEntries(schema, state)) updates[name] = value;
  replaceQuery(target, updates);
}
