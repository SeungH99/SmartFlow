"use client";

import { useEffect, useRef } from "react";
import { ChevronRight, RotateCw } from "lucide-react";
import { Icon } from "./icon";
import { Brand, SkipLink } from "./page-ui";
import { InlineAlert } from "./ui/alert";
import { Button } from "./ui/button";

// DESIGN 접근 상태(SB-09-3, Decisions 121): 403 ROLE_REQUIRED, 404, 세션 만료, CSRF 알림.
// 처음 그려지면 포커스는 제목(또는 CSRF 알림)으로 간다. 화면이 서버에서 그려진 뒤든, 쓰기 응답으로 본문이 바뀐 뒤든 같다.
// 오류 코드와 상태 번호는 [지원 정보] 펼침 안에 둔다(닫힌 채로 시작). 요청 ID는 펼치지 않아도 보이게 쓰는 쪽이 따로 둔다.

function useFocusOnMount<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  useEffect(() => {
    ref.current?.focus();
  }, []);
  return ref;
}

export function SupportInfo({ code, status }: { code: string; status: number }) {
  return (
    <details data-slot="support-info" className="group text-caption text-muted">
      <summary className="inline-flex min-h-5.5 cursor-pointer list-none items-center gap-1 rounded-xs hover:text-strong pointer-coarse:min-h-11 max-md:min-h-11 [&::-webkit-details-marker]:hidden">
        <Icon icon={ChevronRight} className="transition-transform group-open:rotate-90" />
        지원 정보
      </summary>
      <span className="mt-1 block font-mono text-mono-sm text-muted">{`${code} · ${status}`}</span>
    </details>
  );
}

type AccessStateProps = {
  kind: "forbidden" | "not-found";
  // 허용된 목록으로 가는 링크(같은 조직 안의 목록). 403은 재고 목록 또는 주문 목록, 404는 주문 목록 또는 재고 목록이다.
  href: string;
  linkLabel: string;
  // 403에서 누가 할 수 있는지 한 줄(예: 「입고 등록은 관리자와 창고 담당만 할 수 있습니다.」). 404는 고정 문구라 받지 않는다.
  message?: string;
};

const copy = {
  forbidden: { title: "이 작업을 할 권한이 없습니다", code: "ROLE_REQUIRED", status: 403 },
  "not-found": {
    title: "찾을 수 없는 페이지입니다",
    message: "주소가 바뀌었거나 볼 수 있는 범위 밖입니다.",
    code: "NOT_FOUND",
    status: 404,
  },
} as const;

// 403 ROLE_REQUIRED와 404. 본문을 대체하고 셸(내비)은 남는다. 찾던 대상의 정보(주문 번호, 상품명, 수량, 조직명)는 보이지 않는다.
export function AccessState({ kind, href, linkLabel, message }: AccessStateProps) {
  const title = useFocusOnMount<HTMLHeadingElement>();
  const { code, status, ...fixed } = copy[kind];
  const body = "message" in fixed ? fixed.message : message;
  return (
    <div data-slot="access-state" data-kind={kind} className="flex flex-col items-start gap-2 py-2">
      <h1 id="page-title" ref={title} tabIndex={-1} className="text-panel-title text-strong">{fixed.title}</h1>
      {body && <p className="max-w-[52ch] text-muted">{body}</p>}
      <SupportInfo code={code} status={status} />
      <a href={href} className="inline-flex min-h-5.5 items-center pointer-coarse:min-h-11 max-md:min-h-11">{linkLabel}</a>
    </div>
  );
}

// 세션 만료(403 AUTH_REQUIRED): 셸(내비, 조직 이름, 역할)과 본문의 업무 데이터를 모두 지우고 제품명만 남긴 화면으로 바꾼다.
// 이 화면의 accent는 [로그인] 하나다. 로그인으로 돌아가는 주소는 /login이다(원래 주소로 돌아오기는 open-items 25, 아직 구현이 없다).
export function SessionExpired() {
  const title = useFocusOnMount<HTMLHeadingElement>();
  return (
    <>
      <header className="relative flex min-h-11 items-center px-6 py-4 max-md:px-4 max-md:py-3">
        <SkipLink />
        <Brand />
      </header>
      <main id="main" aria-labelledby="page-title"
        className="mx-auto w-full max-w-form bg-canvas px-6 pt-12 pb-8 max-md:px-4 max-md:pt-6">
        <div data-slot="access-state" data-kind="session-expired" className="flex flex-col items-start gap-2 py-2">
          <h1 id="page-title" ref={title} tabIndex={-1} className="text-panel-title text-strong">로그인이 만료됐습니다</h1>
          <p className="max-w-[52ch] text-muted">보안을 위해 화면의 업무 데이터를 지웠습니다. 다시 로그인하세요.</p>
          <SupportInfo code="AUTH_REQUIRED" status={403} />
          <div className="mt-2 flex gap-2">
            <Button asChild variant="primary"><a href="/login">로그인</a></Button>
          </div>
        </div>
      </main>
    </>
  );
}

// 이 조직의 소속이 비활성이다(403 MEMBERSHIP_INACTIVE, 1.0 기능 5, D4). 셸은 그리지 않는다: 셸의 조직 이름과 내비는 이제 접근할 수 없는 조직의
// 것이다. 세션은 살아 있으므로 [조직 선택으로]가 다른 조직으로 이어 준다(소속이 하나 남았으면 조직 선택이 그 조직으로 바로 보낸다).
// 이 화면의 accent는 이 버튼 하나다. 세션 만료 화면과 같은 틀이다.
export function OrganizationRevoked() {
  const title = useFocusOnMount<HTMLHeadingElement>();
  return (
    <>
      <header className="relative flex min-h-11 items-center px-6 py-4 max-md:px-4 max-md:py-3">
        <SkipLink />
        <Brand />
      </header>
      <main id="main" aria-labelledby="page-title"
        className="mx-auto w-full max-w-form bg-canvas px-6 pt-12 pb-8 max-md:px-4 max-md:pt-6">
        <div data-slot="access-state" data-kind="organization-revoked" className="flex flex-col items-start gap-2 py-2">
          <h1 id="page-title" ref={title} tabIndex={-1} className="text-panel-title text-strong">이 조직에 접근할 수 없습니다</h1>
          <p className="max-w-[52ch] text-muted">이 조직에서 비활성으로 바뀐 계정입니다. 다른 조직의 접근은 바뀌지 않습니다.</p>
          <SupportInfo code="MEMBERSHIP_INACTIVE" status={403} />
          <div className="mt-2 flex gap-2">
            <Button asChild variant="primary"><a href="/organizations">조직 선택으로</a></Button>
          </div>
        </div>
      </main>
    </>
  );
}

// 403 CSRF_FAILED: 입력 위에 놓는 알림이다. 입력은 그대로 두고, 포커스는 알림으로 간다(SB-09-3 4번, open-items 77).
// 이 Task는 컴포넌트만 만든다. 쓰기 화면이 입력 위에 놓고 [다시 제출]에 같은 입력의 제출을 잇는다.
export function CsrfAlert({ onResubmit, loading = false }: { onResubmit: () => void; loading?: boolean }) {
  const alert = useFocusOnMount<HTMLDivElement>();
  return (
    <InlineAlert
      ref={alert}
      tone="warning"
      title="요청을 확인하지 못했습니다"
      actions={(
        <Button size="sm" loading={loading} onClick={onResubmit}>
          <Icon icon={RotateCw} />
          다시 제출
        </Button>
      )}
      meta={<SupportInfo code="CSRF_FAILED" status={403} />}
    >
      세션 정보를 다시 준비했습니다. 입력은 그대로이니 한 번 더 제출하세요.
    </InlineAlert>
  );
}
