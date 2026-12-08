"use client";

import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { searchDebounceMs } from "@/components/data/filter-bar";
import type { SkuList, SkuOption } from "@/components/ui/combobox";
import { apiFetch } from "@/lib/api";
import { parseStockBalancePage, type StockBalance } from "@/lib/erp";
import { skuSearchPath } from "@/lib/inventory";
import { queryKey, unwrapRead, useQueryScope } from "@/lib/query";

// The reading side of the SKU combobox (Rulings G14): the organization's stock balances by SKU prefix, 20 at a time, which
// gives each product with its sellable number (a reference). The search starts 250ms after the typing stops (DESIGN, the sheet)
// and only while the list is open. A late answer for an earlier prefix goes to its own cache entry and is never shown for the
// text that is there now (the key carries the prefix). While the typing waits for its 250ms the list says it is loading: an
// option of the previous text is not offered for the new one.
export type SkuSearch = {
  list: SkuList;
  // The server's balance row of a listed product, for what the screen writes about the pick (name, real stock).
  balanceOf: (productId: string) => StockBalance | undefined;
  // When the list on screen was read (epoch ms). The 기준 time of a pick.
  readAt: number;
};

export function useSkuSearch({ text, enabled }: { text: string; enabled: boolean }): SkuSearch {
  const scope = useQueryScope();
  const typed = text.trim();
  // The prefix the search is for. It follows the text after 250ms of quiet, and at once when the list opens.
  const [prefix, setPrefix] = useState(typed);
  useEffect(() => {
    if (typed === prefix) return;
    const timer = setTimeout(() => setPrefix(typed), searchDebounceMs);
    return () => clearTimeout(timer);
  }, [typed, prefix]);

  const query = useQuery({
    queryKey: queryKey(scope, "sku-search", prefix),
    queryFn: async ({ signal }) =>
      unwrapRead(await apiFetch(skuSearchPath(scope.orgId, prefix), { signal }), parseStockBalancePage),
    enabled,
  });

  const settled = typed === prefix;
  const rows = query.data?.results;
  const balances = useMemo(() => new Map((rows ?? []).map((row) => [row.product.id, row])), [rows]);

  let list: SkuList;
  if (query.isError && settled) {
    list = { kind: "error", onRetry: () => void query.refetch() };
  } else if (!settled || !rows) {
    list = { kind: "loading" };
  } else {
    const options: SkuOption[] = rows.map((row) => ({
      id: row.product.id,
      sku: row.product.sku,
      name: row.product.name,
      available: row.available,
    }));
    list = { kind: "ready", options };
  }
  return { list, balanceOf: (productId) => balances.get(productId), readAt: query.dataUpdatedAt };
}
