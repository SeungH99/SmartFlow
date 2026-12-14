import { usePathname } from "next/navigation";
import { Download, FileText, LayoutGrid, Package, Tag, Truck, Upload, UserCog, Users, type LucideIcon } from "lucide-react";
import { canManageCustomers, canManageMembers, canManageProducts, canRegisterReceipt, customersPath, dashboardPath, membersPath, ordersPath, productsPath, purchaseOrdersPath, suppliersPath, type Organization } from "@/lib/auth";
import { useShell } from "./shell-context";

// 내비게이션 세 형태(240px 내비, 64px 레일, 768px 미만 드로어)가 같은 묶음 목록을 쓴다(DESIGN AppShell, Decisions 152).
// 세 묶음: 업무(대시보드 · 주문 · 재고 · 입고 등록 · 발주), 기준 정보(상품 · 거래처 · 공급처), 설정(구성원). 묶음 제목은 caption이고 역할이 허용한
// 항목만 나오며 항목이 없는 묶음은 제목도 숨긴다. 대시보드는 모든 역할의 첫 항목이다(1.0 기능 6).
// 항목 권한: 입고 등록은 ADMIN과 WAREHOUSE, 상품은 ADMIN만, 거래처는 ADMIN과 SALES, 구성원(설정 묶음)은 ADMIN만이다.
// 2.0 I-6(Decisions 187): 발주와 공급처는 모든 역할에 보인다(영업 담당은 읽기만, 쓰기 버튼이 없다). 발주는 입고 등록 다음, 공급처는 거래처 다음이다.
export type NavKey = "dashboard" | "orders" | "inventory" | "receipts" | "purchaseOrders" | "products" | "customers" | "suppliers" | "members";
export type NavItem = { key: NavKey; label: string; href: string; icon: LucideIcon };
export type NavGroupKey = "work" | "master" | "settings";
export type NavGroup = { key: NavGroupKey; label: string; items: NavItem[] };

// Routes that exist. An item whose page is not built yet is left out, because the catch-all route would answer it with
// a 404 inside the shell. The receipt page (S04), the order draft page (S06) and the order detail page (S07) exist, so
// receipts, ordersNew and orderDetail are true (an order number is a link to its detail).
export const availableRoutes = { receipts: true, ordersNew: true, orderDetail: true, products: true, customers: true, members: true, purchaseOrders: true, suppliers: true };

export function navigationGroups(organization: Organization): NavGroup[] {
  const id = encodeURIComponent(organization.id);
  const work: NavItem[] = [
    { key: "dashboard", label: "대시보드", href: dashboardPath(organization), icon: LayoutGrid },
    { key: "orders", label: "주문", href: ordersPath(organization), icon: FileText },
    { key: "inventory", label: "재고", href: `/o/${id}/inventory`, icon: Package },
  ];
  if (availableRoutes.receipts && canRegisterReceipt(organization.role)) {
    work.push({ key: "receipts", label: "입고 등록", href: `/o/${id}/receipts/new`, icon: Download });
  }
  if (availableRoutes.purchaseOrders) {
    work.push({ key: "purchaseOrders", label: "발주", href: purchaseOrdersPath(organization), icon: Upload });
  }
  const master: NavItem[] = [];
  if (availableRoutes.products && canManageProducts(organization.role)) {
    master.push({ key: "products", label: "상품", href: productsPath(organization), icon: Tag });
  }
  if (availableRoutes.customers && canManageCustomers(organization.role)) {
    master.push({ key: "customers", label: "거래처", href: customersPath(organization), icon: Users });
  }
  if (availableRoutes.suppliers) {
    master.push({ key: "suppliers", label: "공급처", href: suppliersPath(organization), icon: Truck });
  }
  // 설정 묶음은 관리자에게만 있다(Decisions 152). 다른 역할은 묶음 제목도 보이지 않는다.
  const settings: NavItem[] = [];
  if (availableRoutes.members && canManageMembers(organization.role)) {
    settings.push({ key: "members", label: "구성원", href: membersPath(organization), icon: UserCog });
  }
  const groups: NavGroup[] = [
    { key: "work", label: "업무", items: work },
    { key: "master", label: "기준 정보", items: master },
    { key: "settings", label: "설정", items: settings },
  ];
  return groups.filter((group) => group.items.length > 0);
}

// 묶음을 펼친 항목 목록(순서 그대로).
export function navigationItems(organization: Organization): NavItem[] {
  return navigationGroups(organization).flatMap((group) => group.items);
}

// 지금 주소가 속한 항목. 주문 초안 작성(/orders/new)과 주문 상세(/orders/{id})는 주문, 입고 등록은 입고 등록, /products는 상품, /customers는 거래처다.
export function activeNavKey(pathname: string | null, organization: Organization): NavKey | undefined {
  if (!pathname) return undefined;
  const base = `/o/${encodeURIComponent(organization.id)}`;
  for (const [segment, key] of [["dashboard", "dashboard"], ["orders", "orders"], ["inventory", "inventory"], ["receipts", "receipts"], ["purchase-orders", "purchaseOrders"], ["products", "products"], ["customers", "customers"], ["suppliers", "suppliers"], ["members", "members"]] as const) {
    const root = `${base}/${segment}`;
    if (pathname === root || pathname.startsWith(`${root}/`)) return key;
  }
  return undefined;
}

export function useActiveNavKey(): NavKey | undefined {
  const { organization } = useShell();
  return activeNavKey(usePathname(), organization);
}
