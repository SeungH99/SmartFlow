"use client";

import { useId, type ReactNode } from "react";
import { CircleAlert } from "lucide-react";
import { Icon } from "@/components/icon";
import { Input } from "@/components/ui/input";
import { maxExternalOrderNo } from "@/lib/order-lines";
import { orderDetailHref } from "@/lib/orders";

// 주문의 원본 주문번호 칸 (ERP-S06 초안 작성, ERP-S07 초안 상세, 2.0 계획 5절, SB-ERP-S06-1440-external, SB-ERP-S06-390-external).
// 쇼핑몰이나 거래처가 붙인 주문 번호이고 선택 항목이다. 거래처 칸 옆의 두 열 한 줄(768px 미만은 한 열)에 놓는다: 그래서 두 칸을 `OrderHeaderFields`가 함께 감싼다.
// 중복 검사는 저장할 때 서버가 한다(5-D): 같은 조직에 취소되지 않은 같은 번호가 있으면 409가 오고, 칸이 오류 문장과 기존 주문 링크(ERP-S07)를 보인다.
// 입력은 그대로 남고 포커스는 이 칸으로 간다(그 일은 화면이 한다: `inputId`의 요소에 focus). 도움말은 항상 보이고 768px 미만에서는 짧은 문장이다.
// `existing`은 409가 알려 준 기존 주문(id와 주문 번호)이고 400의 문장(`error`만 있고 `existing`이 없는 경우)에는 링크가 없다.

// 거래처 칸과 원본 주문번호 칸을 한 줄에 놓는다(SB: 두 열, 칸 사이 16px, 가로 760px 이하).
export function OrderHeaderFields({ children }: { children: ReactNode }) {
  return (
    <div data-slot="order-header-fields" className="mb-6 grid max-w-190 min-w-0 grid-cols-2 items-start gap-4 max-md:mb-4 max-md:grid-cols-1">
      {children}
    </div>
  );
}

export function OrderExternalNoField({ value, onChange, locked, inputId, orgId, error = null, existing = null }: {
  value: string;
  onChange: (value: string) => void;
  locked: boolean;
  inputId: string;
  orgId: string;
  error?: string | null;
  existing?: { id: string; orderNo: string } | null;
}) {
  const ids = { help: useId(), error: useId() };
  return (
    <div data-slot="order-external-no-field" className="flex min-w-0 flex-col gap-2">
      <label htmlFor={inputId} className="text-label text-muted">
        원본 주문번호 <span className="ml-1 font-normal text-subtle">선택</span>
      </label>
      <Input
        id={inputId}
        type="text"
        autoComplete="off"
        spellCheck={false}
        maxLength={maxExternalOrderNo}
        placeholder="예: ORD-20261203-0112"
        // 읽기 전용은 비활성이 아니다: 점선 테두리이고 포커스를 받으며 값을 복사할 수 있다(잠긴 동안 입력만 막는다).
        readOnly={locked}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${ids.error} ${ids.help}` : ids.help}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        className="font-mono text-mono"
      />
      {error && (
        <p id={ids.error} role="alert" className="flex items-start gap-2 text-caption text-danger-text">
          <span className="flex h-4.5 items-center">
            <Icon icon={CircleAlert} />
          </span>
          {error}
        </p>
      )}
      {existing && (
        <p data-slot="existing-order-link" className="text-caption">
          <a
            href={orderDetailHref(orgId, existing.id)}
            className="inline-flex min-h-5.5 items-center rounded-xs text-link underline decoration-1 underline-offset-4 hover:text-link-hover focus-visible:focus-ring pointer-coarse:min-h-11 max-md:min-h-11"
          >
            기존 주문&nbsp;<span className="font-mono text-mono-sm">{existing.orderNo}</span>&nbsp;열기
          </a>
        </p>
      )}
      <p id={ids.help} className="text-caption text-subtle">
        <span className="max-md:hidden">쇼핑몰 · 거래처에서 온 주문 번호. 같은 번호로 두 번 등록할 수 없습니다.</span>
        <span className="md:hidden">쇼핑몰 · 거래처에서 온 주문 번호입니다.</span>
      </p>
    </div>
  );
}

// 읽기 전용 줄(확정, 출고 완료, 취소됨 주문과 창고 담당의 초안). 없으면 「-」(text-muted, 숨김 문구 「원본 주문번호 없음」)다. 값은 mono다
// (SB-ERP-S07-1440-confirmed 4번). 긴 번호는 한 줄에서 말줄임이고 전체는 title이다.
export function OrderExternalNoLine({ value }: { value: string | null }) {
  return (
    <p data-slot="order-external-no-line" className="m-0 flex min-w-0 items-baseline gap-2 text-body text-default">
      <span className="shrink-0 text-muted">원본 주문번호</span>
      {value ? (
        <span className="min-w-0 truncate font-mono text-mono" title={value}>
          {value}
        </span>
      ) : (
        <span className="text-muted">
          <span aria-hidden="true">-</span>
          <span className="sr-only">원본 주문번호 없음</span>
        </span>
      )}
    </p>
  );
}
