"use client";

import { useState } from "react";
import { ChevronRight } from "lucide-react";
import { Icon } from "@/components/icon";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { dashboardPath, roleLabels, type Organization } from "@/lib/auth";

// ERP-S02 조직 목록. 행 하나가 버튼이고 누르면 바로 그 조직의 주문 목록으로 들어간다(화면정의서 "행 선택이 곧 열기").
// 이동하는 동안에는 어느 행도 다시 누를 수 없고, 누른 행에는 아이콘 자리에 스피너가 돈다.
export function OrganizationForm({ organizations }: { organizations: Organization[] }) {
  const [opening, setOpening] = useState<string | null>(null);

  function openOrganization(organization: Organization) {
    if (opening) return;
    setOpening(organization.id);
    window.location.assign(dashboardPath(organization));
  }

  return (
    <>
      <p className="text-muted">작업할 조직을 고르세요.</p>
      <ul aria-labelledby="page-title" className="grid gap-2">
        {organizations.map((organization) => {
          const active = opening === organization.id;
          return (
            <li key={organization.id}>
              <Button className="min-h-13 w-full justify-between whitespace-normal pointer-coarse:min-h-13 max-md:min-h-13"
                aria-disabled={opening !== null || undefined} aria-busy={active || undefined}
                onClick={() => openOrganization(organization)}>
                <span className="min-w-0 text-left">
                  <span className="block">{organization.name}</span>
                  {" "}
                  <span className="block text-caption text-subtle">{roleLabels[organization.role]}</span>
                </span>
                {active ? <Spinner /> : <Icon icon={ChevronRight} />}
              </Button>
            </li>
          );
        })}
      </ul>
      <p className="sr-only" role="status">{opening ? "조직 접근 권한을 확인하는 중" : ""}</p>
    </>
  );
}
