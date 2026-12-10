"use client";

import type { Ref } from "react";
import { availableRoutes } from "@/components/app-shell/nav-model";
import { InlineAlert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { formatCount } from "@/lib/format";
import { formatWon } from "@/lib/money";

// The receipt was saved and the server confirmed it (화면정의서 "쓰기 결과와 복구", SB-09-2 number 6):
// 「{SKU} 입고 {수량}개를 저장했습니다. 판매 가능 {서버 값}개」, the line for a mistake nobody can fix here, and [입고 더 등록].
// Every number is one the server gave: the quantity of the receipt and the sellable number after it.
// role="status", and it stays until the person acts or leaves. The screen sends the focus here when the person arrives
// from ERP-S04 (화면정의서 receipt row); the alert takes the focus through tabIndex -1.
// [입고 더 등록] leads to S04, so it waits for availableRoutes.receipts like the navigation item.
type ReceiptSavedAlertProps = {
  sku: string;
  quantity: number;
  available: number;
  // 1.0 기능 7: the amount the server worked out for this receipt (quantity x unit cost). Saved, so it is drawn as it is, with no 「예상」.
  amount?: number;
  orgId: string;
  alertRef?: Ref<HTMLDivElement>;
};

export function ReceiptSavedAlert({ sku, quantity, available, amount, orgId, alertRef }: ReceiptSavedAlertProps) {
  return (
    <InlineAlert
      ref={alertRef}
      tabIndex={-1}
      tone="success"
      data-slot="receipt-saved-alert"
      title={
        <>
          <span className="font-mono text-mono">{sku}</span>
          {` 입고 ${formatCount(quantity)}개를 저장했습니다. 판매 가능 ${formatCount(available)}개`}
          {amount !== undefined && ` · 매입 금액 ${formatWon(amount)}`}
        </>
      }
      actions={
        availableRoutes.receipts ? (
          <Button asChild size="sm">
            <a href={`/o/${encodeURIComponent(orgId)}/receipts/new`}>입고 더 등록</a>
          </Button>
        ) : undefined
      }
    >
      수량을 잘못 입력했다면 관리자에게 알려 주세요.
    </InlineAlert>
  );
}
