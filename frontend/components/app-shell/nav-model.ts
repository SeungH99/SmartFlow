import { usePathname } from "next/navigation";
import { Download, FileText, Package, type LucideIcon } from "lucide-react";
import { canRegisterReceipt, ordersPath, type Organization } from "@/lib/auth";
import { useShell } from "./shell-context";

// 내비게이션 세 형태(240px 내비, 64px 레일, 768px 미만 드로어)가 같은 항목 목록을 쓴다(DESIGN AppShell).
// 항목은 역할이 허용한 것만 나온다: 입고 등록은 ADMIN과 WAREHOUSE만이다.
export type NavKey = "orders" | "inventory" | "receipts";
export type NavItem = { key: NavKey; label: string; href: string; icon: LucideIcon };

// Routes that exist. An item whose page is not built yet is left out, because the catch-all route would answer it with
// a 404 inside the shell. The task that builds the receipt page (S04) sets receipts to true; the task that builds the order draft page (S06) sets ordersNew to true.
// orderDetail is the order detail page (S07): until it exists an order number is text, not a link (it would answer with the in-shell 404).
export const availableRoutes = { receipts: false, ordersNew: false, orderDetail: false };

export function navigationItems(organization: Organization): NavItem[] {
  const id = encodeURIComponent(organization.id);
  const items: NavItem[] = [
    { key: "orders", label: "주문", href: ordersPath(organization), icon: FileText },
    { key: "inventory", label: "재고", href: `/o/${id}/inventory`, icon: Package },
  ];
  if (availableRoutes.receipts && canRegisterReceipt(organization.role)) {
    items.push({ key: "receipts", label: "입고 등록", href: `/o/${id}/receipts/new`, icon: Download });
  }
  return items;
}

// 지금 주소가 속한 항목. 주문 초안 작성(/orders/new)과 주문 상세(/orders/{id})는 주문, 입고 등록은 입고 등록이다.
export function activeNavKey(pathname: string | null, organization: Organization): NavKey | undefined {
  if (!pathname) return undefined;
  const base = `/o/${encodeURIComponent(organization.id)}`;
  for (const [segment, key] of [["orders", "orders"], ["inventory", "inventory"], ["receipts", "receipts"]] as const) {
    const root = `${base}/${segment}`;
    if (pathname === root || pathname.startsWith(`${root}/`)) return key;
  }
  return undefined;
}

export function useActiveNavKey(): NavKey | undefined {
  const { organization } = useShell();
  return activeNavKey(usePathname(), organization);
}
