"use client";

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { apiFetch } from "@/lib/api";
import { parseSkuPickerPage } from "@/lib/erp";
import { skuPickerPath, type SkuPickerStatus } from "@/lib/inventory";
import { queryKey, unwrapRead, useQueryScope } from "@/lib/query";

// The reading side of the SKU picker modal (Decisions 147, 148): one page (8 rows) of the organization's stock balances for the
// text, the status filter and the cursor. The cursor is the server's next_cursor or previous_cursor as received; the caller drops
// it whenever the text or the filter changes.
// The rows of the page before stay on screen while the next one is read (keepPreviousData: `isPlaceholderData` says so), so a
// key does not blank the list. A late answer for an earlier text goes to its own cache entry and is never shown for the text that
// is there now. staleTime is 0 (the app default), so a page that was cached is read again when the modal opens: its as_of is then
// the time of that read.
export type SkuPickerView = { q: string; status: SkuPickerStatus; cursor: string | null };

export function useSkuPickerPage(view: SkuPickerView) {
  const scope = useQueryScope();
  return useQuery({
    queryKey: queryKey(scope, "sku-picker", view.q, view.status, view.cursor),
    queryFn: async ({ signal }) =>
      unwrapRead(await apiFetch(skuPickerPath(scope.orgId, view), { signal }), parseSkuPickerPage),
    placeholderData: keepPreviousData,
    refetchOnWindowFocus: false,
  });
}
