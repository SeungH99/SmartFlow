import type { ReactNode } from "react";
import { FocusHeading, PreventSessionSnapshot } from "./navigation-focus";
import { Brand } from "./page-ui";
import { MobileWorkspaceNavigation, WorkspaceNavigation, type WorkspaceNavigationProps } from "./workspace-navigation";

export function Workspace({ title, children, ...navigation }: WorkspaceNavigationProps & { title: string; children: ReactNode }) {
  return (
    <div className="workspace">
      <PreventSessionSnapshot />
      <a className="skip-link" href="#page-title">본문으로 이동</a>
      <header className="top-bar">
        <Brand />
        <MobileWorkspaceNavigation {...navigation} />
      </header>
      <div className="workspace-layout">
        <aside className="workspace-sidebar">
          <WorkspaceNavigation {...navigation} />
        </aside>
        <main className="workspace-content">
          <div className="workspace-heading">
            <FocusHeading>{title}</FocusHeading>
            <p>{navigation.organization.name}</p>
          </div>
          {children}
        </main>
      </div>
    </div>
  );
}
