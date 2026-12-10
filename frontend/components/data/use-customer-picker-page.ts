"use client";

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { apiFetch } from "@/lib/api";
import { customerPickerPath } from "@/lib/customers";
import { parseCustomerPage } from "@/lib/erp";
import { queryKey, unwrapRead, useQueryScope } from "@/lib/query";

// The reading side of the customer picker modal (SKU 선택 모달과 같은 패턴): one page (8 rows) of the organization's customers that are in use,
// for the text and the cursor. The cursor is the server's next_cursor or previous_cursor as received; the caller drops it whenever the text
// changes. The rows of the page before stay on screen while the next one is read (keepPreviousData: `isPlaceholderData` says so).
// staleTime is 0 (the app default), so a page that was cached is read again when the modal opens.
export type CustomerPickerView = { q: string; cursor: string | null };

export function useCustomerPickerPage(view: CustomerPickerView) {
  const scope = useQueryScope();
  return useQuery({
    queryKey: queryKey(scope, "customer-picker", view.q, view.cursor),
    queryFn: async ({ signal }) => unwrapRead(await apiFetch(customerPickerPath(scope.orgId, view), { signal }), parseCustomerPage),
    placeholderData: keepPreviousData,
    refetchOnWindowFocus: false,
  });
}
