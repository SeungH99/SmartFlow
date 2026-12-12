"use client";

import { useId } from "react";
import { CircleAlert } from "lucide-react";
import { CustomerPicker } from "@/components/data/customer-picker";
import { Icon } from "@/components/icon";
import type { CustomerRef } from "@/lib/erp";

// 주문의 거래처 칸 (ERP-S06 초안 작성, ERP-S07 초안 상세, 1.0 계획 4절). 거래처는 선택 항목이다: 거래처 없이도 초안을 저장하고 확정한다.
// 2.0 I-1부터 원본 주문번호 칸과 두 열 한 줄에 놓인다(`OrderHeaderFields`가 감싸고 아래 간격을 준다). 고르는 방법은 SKU 선택과 같은 검색 모달이다(customer-picker). 이미 붙은 거래처가 사용 안 함이어도 이름은 그대로 보이고 그대로 저장된다.
// `triggerId` is the id of the trigger button (the screen's summary link and the focus go there); `error` is the server's sentence about the
// customer (400 /customer_id): the trigger takes the invalid border and the sentence stands under it, joined by aria-describedby.
export function OrderCustomerField({ value, onPick, onClear, locked, triggerId, error = null }: {
  value: CustomerRef | null;
  onPick: (customer: CustomerRef) => void;
  onClear: () => void;
  locked: boolean;
  triggerId: string;
  error?: string | null;
}) {
  const ids = { label: useId(), help: useId(), error: useId() };
  return (
    <div data-slot="order-customer-field" className="flex min-w-0 flex-col gap-2">
      <span id={ids.label} className="text-label text-muted">
        거래처 <span className="ml-1 font-normal text-subtle">선택</span>
      </span>
      <CustomerPicker
        id={triggerId}
        labelId={ids.label}
        value={value}
        onPick={onPick}
        onClear={onClear}
        locked={locked}
        invalid={error !== null}
        describedBy={error ? `${ids.error} ${ids.help}` : ids.help}
      />
      {error && (
        <p id={ids.error} role="alert" className="flex items-start gap-2 text-caption text-danger-text">
          <span className="flex h-4.5 items-center">
            <Icon icon={CircleAlert} />
          </span>
          {error}
        </p>
      )}
      <p id={ids.help} className="text-caption text-subtle">
        거래처 없이도 저장하고 확정할 수 있습니다.
        {value && !value.isActive && " 이 거래처는 사용 안 함이라 다른 주문에는 고를 수 없습니다."}
      </p>
    </div>
  );
}

// 읽기 전용 줄(확정, 출고 완료, 취소됨 주문과 창고 담당의 초안). 없으면 「-」(text-muted, 숨김 문구 「거래처 없음」)다(1.0 계획 4-B).
export function OrderCustomerLine({ customer }: { customer: CustomerRef | null }) {
  return (
    <p data-slot="order-customer-line" className="m-0 flex min-w-0 items-baseline gap-2 text-body text-default">
      <span className="shrink-0 text-muted">거래처</span>
      {customer ? (
        <>
          <span className="min-w-0 truncate" title={customer.name}>{customer.name}</span>
          {!customer.isActive && <span className="shrink-0 text-caption text-muted">사용 안 함</span>}
        </>
      ) : (
        <span className="text-muted">
          <span aria-hidden="true">-</span>
          <span className="sr-only">거래처 없음</span>
        </span>
      )}
    </p>
  );
}
