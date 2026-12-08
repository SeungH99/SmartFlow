"use client";

import { AccessState } from "@/components/access-state";
import { useShell } from "@/components/app-shell/shell-context";
import { ordersPath } from "@/lib/auth";

// 셸 안의 404. 같은 조직의 주문 목록으로 가는 링크를 둔다.
export function WorkspaceNotFound() {
  const { organization } = useShell();
  return <AccessState kind="not-found" href={ordersPath(organization)} linkLabel="주문 목록으로 돌아가기" />;
}
