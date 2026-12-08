import type { ReactNode } from "react";
import { ArrowLeft } from "lucide-react";
import { Icon } from "./icon";
import { FocusHeading } from "./navigation-focus";
import { ReloadButton } from "./reload-button";
import { ThemeButton } from "./theme-menu";

// 워드마크. 앱 셸이 없는 화면(ERP-S01, S02)과 업무 화면의 상단 바가 함께 쓴다(시안의 sf-nav__brand).
export function Brand() {
  return (
    <div className="text-panel-title text-strong">SmartFlow ERP</div>
  );
}

// 화면 밖에 있다가 Tab으로 포커스를 받으면 왼쪽 위에 보인다(시안 6-2의 건너뛰기 링크, Decisions 33).
export function SkipLink() {
  return (
    <a href="#main" className={[
      "sr-only focus:not-sr-only focus:absolute focus:top-2 focus:left-2 focus:z-nav",
      "focus:rounded-sm focus:border focus:border-panel focus:bg-surface-3 focus:px-4 focus:py-3",
      "focus:text-body focus:whitespace-nowrap",
    ].join(" ")}>
      본문으로 건너뛰기
    </a>
  );
}

// ERP-S01, S02, 404 같은 앱 셸 없는 화면의 틀이다. 머리글(워드마크, 오른쪽 동작)과 가운데 단일 열(최대 form 폭)로 이뤄지고
// 카드나 머리글 밑줄은 없다(DESIGN Decisions 33, 시안 ERP-S01·S02). 머리글은 페이지 전환 대상이 아니다.
export function AccountPage({ title, actions, backHref, children }: {
  // 없으면 제목을 그리지 않는다. 본문(접근 상태)이 h1(id="page-title")을 직접 그릴 때다.
  title?: string;
  actions?: ReactNode;
  // 조직 전환으로 들어왔을 때만 제목 위에 보이는 "돌아가기" 링크(open-items 27). 취소하면 원래 화면의 조직 전환 버튼으로 돌아간다.
  backHref?: string;
  children: ReactNode;
}) {
  return (
    <>
      <header className="relative flex min-h-11 items-center justify-between px-6 py-4 max-md:px-4 max-md:py-3">
        <div className="relative">
          <SkipLink />
          <Brand />
        </div>
        {/* 오른쪽 위: 테마 버튼(Decisions 64, SB-09-5). 조직 선택에서는 [로그아웃] 왼쪽이다. */}
        <div className="flex items-center gap-2">
          <ThemeButton />
          {actions}
        </div>
      </header>
      <main id="main" aria-labelledby="page-title"
        className="mx-auto flex w-full max-w-form flex-col gap-4 bg-canvas px-6 pt-12 pb-8 max-md:px-4 max-md:pt-6">
        {backHref && (
          <a href={backHref}
            className="inline-flex items-center gap-1 self-start text-caption min-h-5.5 pointer-coarse:min-h-11 max-md:min-h-11">
            <Icon icon={ArrowLeft} />
            돌아가기
          </a>
        )}
        {title && <FocusHeading>{title}</FocusHeading>}
        {children}
      </main>
    </>
  );
}

export function SessionUnavailable() {
  return (
    <AccountPage title="소속을 불러오지 못했습니다">
      <p>연결 상태를 확인한 후 다시 시도하세요.</p>
      <ReloadButton variant="primary" className="self-start">소속 다시 불러오기</ReloadButton>
    </AccountPage>
  );
}
