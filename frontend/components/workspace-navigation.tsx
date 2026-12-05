"use client";

import { useEffect, useRef, useState } from "react";
import { ordersPath, roleLabels, type Organization } from "@/lib/auth";
import { LogoutButton } from "./logout-button";
import { Button } from "./ui/button";

export type WorkspaceNavigationProps = {
  organization: Organization;
  canSwitch: boolean;
  active: "orders" | "inventory";
};

export function WorkspaceNavigation({ organization, canSwitch, active, mobile }: WorkspaceNavigationProps & { mobile?: boolean }) {
  const id = encodeURIComponent(organization.id);

  return (
    <>
      <div className="current-organization">
        <p>{organization.name}</p>
        <span className="role-label">{roleLabels[organization.role]}</span>
      </div>
      <nav aria-label="업무 메뉴" className="workspace-navigation">
        <a href={ordersPath(organization)} aria-current={active === "orders" ? "page" : undefined}>주문</a>
        <a href={`/o/${id}/inventory`} aria-current={active === "inventory" ? "page" : undefined}>재고</a>
        {canSwitch && (
          <a id={mobile ? "switch-organization-mobile" : "switch-organization"}
            href={`/organizations?from=${id}&view=${active}`}>조직 전환</a>
        )}
      </nav>
      <LogoutButton />
    </>
  );
}

export function MobileWorkspaceNavigation(props: WorkspaceNavigationProps) {
  const toggle = useRef<HTMLButtonElement>(null);
  const restoreFocus = useRef(false);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (window.location.hash === "#switch-organization" && toggle.current?.getClientRects().length) {
      restoreFocus.current = true;
      setOpen(true);
    }
  }, []);

  useEffect(() => {
    if (open && restoreFocus.current) {
      (document.getElementById("switch-organization-mobile") ?? toggle.current)?.focus();
      restoreFocus.current = false;
    }
  }, [open]);

  function close() {
    setOpen(false);
    toggle.current?.focus();
  }

  return (
    <div className="mobile-navigation" onKeyDown={(event) => {
      if (open && event.key === "Escape") close();
    }}>
      <Button type="button" aria-expanded={open} aria-controls="mobile-menu"
        ref={toggle} onClick={() => open ? close() : setOpen(true)}>
        {open ? "닫기" : "업무 메뉴"}
      </Button>
      <div id="mobile-menu" className="mobile-panel" hidden={!open}>
        {open && <WorkspaceNavigation {...props} mobile />}
      </div>
    </div>
  );
}
