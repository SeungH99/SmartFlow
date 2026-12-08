"use client";

import type { Ref } from "react";
import { InlineAlert } from "@/components/ui/alert";
import { objectParticle } from "@/lib/korean";

// The draft was saved and the server confirmed it (SB-09-2 number 6): 「초안 주문 {주문 번호}을 저장했습니다」. The number is the one
// the server gave. role="status"; it stays until the person acts or leaves. The detail page (ERP-S07) is where the sheet puts it,
// with the focus on the page title; until that page exists the order list shows it (Task 7, open question for Task 8).
// The particle follows the number as it is read (을 or 를).
export function DraftSavedAlert({ orderNo, alertRef }: { orderNo: string; alertRef?: Ref<HTMLDivElement> }) {
  return (
    <InlineAlert
      ref={alertRef}
      tabIndex={-1}
      tone="success"
      data-slot="draft-saved-alert"
      title={
        <>
          {"초안 주문 "}
          <span className="font-mono text-mono">{orderNo}</span>
          {`${objectParticle(orderNo)} 저장했습니다`}
        </>
      }
    />
  );
}
