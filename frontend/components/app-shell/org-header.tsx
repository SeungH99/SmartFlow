"use client";

import { ArrowLeftRight } from "lucide-react";
import { Icon } from "@/components/icon";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { roleLabels } from "@/lib/auth";
import { useOrganizationSwitchCleanup } from "@/lib/query";
import { cn } from "@/lib/utils";
import { useActiveNavKey } from "./nav-model";
import { useShell } from "./shell-context";

type Variant = "nav" | "rail" | "drawer";

// 조직 이름과 역할을 보여 주는 조직 전환 버튼(DESIGN AppShell). 누르면 조직 선택(ERP-S02)으로 이동한다.
// - 이동 전에 이전 조직의 조회 캐시를 지운다(useOrganizationSwitchCleanup). DirtyGuard가 막은 클릭은 여기까지 오지 않는다.
// - data-org-switch는 DirtyGuard가 조직 전환 클릭을 알아보는 표식이다(본문이 다르다, Rulings G10).
// - 조직 선택에서 취소하고 돌아오면(#switch-organization) 셸이 이 버튼으로 포커스를 돌려 준다(open-items 27).
//   보이는 폼이 하나라서 id가 폼마다 다르다.
// 소속이 하나뿐이면 전환할 곳이 없으므로 버튼이 아니라 현재 조직 표시만 그린다.
export const orgSwitchIds = { nav: "switch-organization", rail: "switch-organization-rail", drawer: "switch-organization-drawer" } as const;

export function OrganizationSwitch({ variant }: { variant: Variant }) {
  const { organization, canSwitch } = useShell();
  const active = useActiveNavKey();
  const cleanup = useOrganizationSwitchCleanup();
  const role = roleLabels[organization.role];
  const label = `조직 전환, 현재 ${organization.name}`;
  const view = active === "inventory" ? "inventory" : active === "dashboard" ? "dashboard" : "orders";
  const href = `/organizations?from=${encodeURIComponent(organization.id)}&view=${view}`;

  if (variant === "rail") {
    // 레일에는 조직 이름을 쓸 자리가 없다. 이름과 역할은 툴팁과 aria-label이 전한다.
    const text = canSwitch ? label : `${organization.name}, ${role}`;
    const icon = <Icon icon={ArrowLeftRight} />;
    const control = canSwitch ? (
      <a
        id={orgSwitchIds.rail}
        href={href}
        data-org-switch=""
        aria-label={label}
        onClick={cleanup}
        className="flex size-11 items-center justify-center rounded-sm border border-control text-default no-underline hover:border-control-hover"
      >
        {icon}
      </a>
    ) : (
      <span role="img" aria-label={text} className="flex size-11 items-center justify-center rounded-sm border border-hairline text-subtle">{icon}</span>
    );
    return (
      <Tooltip>
        <TooltipTrigger asChild>{control}</TooltipTrigger>
        <TooltipContent side="right">{`${organization.name} · ${role}`}</TooltipContent>
      </Tooltip>
    );
  }

  const text = (
    <span className="min-w-0 text-caption text-default">
      {organization.name}
      <small className="block text-caption text-subtle">{role}</small>
    </span>
  );
  if (!canSwitch) {
    return <div data-slot="organization" className="mb-3 rounded-sm border border-hairline px-3 py-2">{text}</div>;
  }
  return (
    <a
      id={orgSwitchIds[variant]}
      href={href}
      data-org-switch=""
      aria-label={label}
      onClick={cleanup}
      className={cn(
        "mb-3 flex min-h-9 w-full items-center justify-between gap-2 rounded-sm border border-control bg-surface-1 px-3 py-2",
        "text-left no-underline hover:border-control-hover pointer-coarse:min-h-11 max-md:min-h-11",
      )}
    >
      {text}
      <Icon icon={ArrowLeftRight} className="text-subtle" />
    </a>
  );
}
