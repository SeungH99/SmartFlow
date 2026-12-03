import type { ReactNode } from "react";
import { FocusHeading } from "./navigation-focus";

export function Brand() {
  return (
    <div className="brand">
      <span aria-hidden="true" className="brand-mark"><i /><i /><i /><i /></span>
      <span>SmartFlow ERP</span>
    </div>
  );
}

export function AccountPage({ title, actions, children }: {
  title: string;
  actions?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="account-page">
      <header className="top-bar">
        <Brand />
        {actions}
      </header>
      <main className="account-content">
        <section className="account-panel" aria-labelledby="page-title">
          <FocusHeading>{title}</FocusHeading>
          {children}
        </section>
      </main>
    </div>
  );
}

export function SessionUnavailable() {
  return (
    <AccountPage title="소속을 불러오지 못했습니다">
      <p>연결 상태를 확인한 후 다시 시도하세요.</p>
      <a className="button primary" href="">소속 다시 불러오기</a>
    </AccountPage>
  );
}
