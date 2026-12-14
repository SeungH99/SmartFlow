import { randomUUID } from "node:crypto";
import { request, type APIRequestContext, type APIResponse } from "@playwright/test";
import { accounts, baseURL, demoPassword, orgAId, type Role } from "./env";

// 브라우저 없이 백엔드 API를 부르는 헬퍼. 테스트가 필요한 데이터(입고, 주문)를 화면 밖에서 만들 때 쓴다.
// 화면과 같은 규칙을 따른다: 로그인 전에 CSRF 토큰을 받고, 쓰기 요청에는 X-CSRFToken과 UUIDv4 Idempotency-Key를 싣는다.
// 응답 본문은 API 명세서의 snake_case 그대로이고, 테스트가 읽는 필드만 타입으로 적었다.

export type Product = { id: string; sku: string; name: string };
// 상품 화면(1.0 기능 2)의 행. default_price는 기본 판매가, default_cost는 기본 매입가(1.0 기능 7, 이슈 #84, 없으면 null)다.
export type ProductRow = Product & {
  is_active: boolean;
  has_history: boolean;
  created_at: string;
  default_price: number | null;
  default_cost: number | null;
  // 2.0 I-2: 안전재고(0이면 알림 없음).
  safety_stock: number;
};

// 1.0 기능 7: 확정은 모든 품목에 판매 단가가, 새 입고는 매입 단가가 있어야 한다. 헬퍼가 따로 받지 않을 때 보내는 값(원)이다.
export const defaultUnitPrice = 1000;
export const defaultUnitCost = 600;
// 거래처 화면(1.0 기능 4)의 행과 주문이 담는 거래처 요약.
export type CustomerRow = { id: string; name: string; contact_name: string; contact_memo: string; is_active: boolean; created_at: string };
// safety_stock과 is_low_stock은 2.0 I-2의 값이다(서버가 계산한다).
export type StockBalance = { product: Product; on_hand: number; reserved: number; available: number; safety_stock: number; is_low_stock: boolean };
export type PurchaseOrderBody = {
  id: string;
  po_no: string;
  status: string;
  version: number;
  supplier: { id: string; name: string };
  lines: { id: string; product: Product; quantity: number; unit_cost: number; received_quantity: number; remaining_quantity: number }[];
  total_amount: number;
  receipts: { receipt_no: string; quantity: number }[];
};
export type OrderStatus = "DRAFT" | "CONFIRMED" | "PARTIALLY_SHIPPED" | "SHIPPED" | "CLOSED" | "CANCELLED";
export type Order = {
  id: string;
  order_no: string;
  status: OrderStatus;
  version: number;
  // 2.0 I-4: shipped_quantity는 지금까지 나간 수량(잔량은 quantity - shipped_quantity)이다. 2.0 I-5: returned_quantity는 지금까지 반품한 수량이다.
  lines: { id: string; product: Product; quantity: number; shipped_quantity: number; returned_quantity: number; unit_price: number | null; line_amount: number | null }[];
  shipments: { id: string; shipment_no: string; lines: { line_id: string; quantity: number }[] }[];
  // 2.0 I-5: 반품 건(번호, 사유, 메모, 품목과 수량).
  returns: { id: string; return_no: string; reason: string; note: string | null; lines: { line_id: string; quantity: number }[] }[];
  closed_at: string | null;
  close_note: string | null;
  order_total: number | null;
  cancel_note?: string | null;
  customer?: { id: string; name: string; is_active: boolean } | null;
  // 2.0 I-1: 원본 주문번호(없으면 null).
  external_order_no?: string | null;
};
export type StockMovement = {
  id: string;
  product: Product;
  type: "RECEIPT" | "RESERVE" | "SHIP" | "RELEASE" | "ADJUST" | "RETURN";
  on_hand_delta: number;
  reserved_delta: number;
};
type Page<T> = { count: number; results: T[] };

// GET dashboard/의 본문에서 e2e가 읽는 키(1.0 기능 6). 금액 키(revenue, purchases, excluded)는 WAREHOUSE의 응답에 없다.
export type DashboardBody = {
  as_of: string;
  period: 30 | 90;
  has_products: boolean;
  metrics: Record<string, { value: number; previous: number; change_percent: number | null }>;
  trend: { granularity: "day" | "week"; buckets: Record<string, number | string>[] };
  top_products: Record<string, number | string>[];
  areas: Record<string, { count: number; rows: unknown[] }>;
  excluded?: { shipped: number; received: number; returned: number };
};

export class ApiError extends Error {}

async function expectOk(response: APIResponse, what: string): Promise<unknown> {
  if (response.ok()) return response.status() === 204 ? null : response.json();
  // 본문에는 문제 코드와 요청 ID만 있다. 비밀번호나 쿠키는 싣지 않는다.
  throw new ApiError(`${what} 실패: HTTP ${response.status()} ${await response.text()}`);
}

export class ApiClient {
  private constructor(
    readonly context: APIRequestContext,
    readonly role: Role,
    readonly orgId: string,
  ) {}

  // 역할의 시드 계정으로 로그인한 클라이언트를 만든다. 쿠키는 이 클라이언트의 컨텍스트에만 있다.
  static async login(role: Role, orgId: string = orgAId): Promise<ApiClient> {
    const context = await request.newContext({ baseURL });
    const client = new ApiClient(context, role, orgId);
    await expectOk(
      await context.post("/api/v1/auth/login/", {
        headers: { "X-CSRFToken": await client.csrfToken() },
        data: { username: accounts[role].username, password: demoPassword },
      }),
      `${role} 로그인`,
    );
    return client;
  }

  async dispose(): Promise<void> {
    await this.context.dispose();
  }

  // 브라우저 컨텍스트에 같은 세션을 넘길 때 쓴다(newContext({ storageState })).
  storageState() {
    return this.context.storageState();
  }

  private async csrfToken(): Promise<string> {
    const body = (await expectOk(await this.context.get("/api/v1/auth/csrf/"), "CSRF 토큰")) as { csrf_token: string };
    return body.csrf_token;
  }

  private orgPath(path: string): string {
    return `/api/v1/organizations/${this.orgId}/${path}`;
  }

  private async read<T>(path: string): Promise<T> {
    return (await expectOk(await this.context.get(this.orgPath(path)), `GET ${path}`)) as T;
  }

  private async write<T>(path: string, data: unknown, method: "post" | "patch" | "delete" = "post"): Promise<T> {
    const response = await this.context[method](this.orgPath(path), {
      headers: { "X-CSRFToken": await this.csrfToken(), "Idempotency-Key": randomUUID() },
      data,
    });
    return (await expectOk(response, `${method.toUpperCase()} ${path}`)) as T;
  }

  // 가져오기(2.0 I-9)의 multipart 업로드를 그대로 보낸다(경로는 조직 아래). 응답을 가공하지 않고 돌려줘 상태 코드를 시험이 본다.
  async uploadFile(path: string, file: { name: string; mimeType: string; buffer: Buffer }, options: { key?: string } = {}): Promise<APIResponse> {
    return this.context.post(this.orgPath(path), {
      headers: { "X-CSRFToken": await this.csrfToken(), ...(options.key ? { "Idempotency-Key": options.key } : {}) },
      multipart: { file },
    });
  }

  // ---- 읽기 ----

  // SKU 앞부분으로 좁힌 재고 잔고. 조직의 상품 수가 적으므로 한 쪽(최대 100행)만 읽는다.
  async balances(skuPrefix?: string): Promise<StockBalance[]> {
    const query = new URLSearchParams({ page_size: "100" });
    if (skuPrefix) query.set("sku", skuPrefix);
    return (await this.read<Page<StockBalance>>(`stock-balances/?${query}`)).results;
  }

  async balanceOf(productId: string): Promise<StockBalance> {
    const row = (await this.balances()).find((balance) => balance.product.id === productId);
    if (!row) throw new ApiError(`재고 잔고에 상품 ${productId}가 없습니다.`);
    return row;
  }

  // 새 품목은 실재고 0, 예약 0이다. 그런 상품(SKU 순)을 count개 돌려준다. 다른 테스트가 남긴 재고가 있으면 건너뛴다.
  async idleProducts(count: number): Promise<Product[]> {
    const idle = (await this.balances()).filter((balance) => balance.on_hand === 0 && balance.reserved === 0);
    if (idle.length < count) {
      throw new ApiError(
        `실재고와 예약이 모두 0인 상품이 ${count}개 필요한데 ${idle.length}개뿐입니다. ` +
          "이전 실행이 남긴 재고일 수 있으니 DB를 새로 만들고 seed_demo를 다시 실행하세요.",
      );
    }
    return idle.slice(0, count).map((balance) => balance.product);
  }

  // GET dashboard/?period=: 서버가 한 스냅숏으로 센 값 그대로(화면이 그린 숫자와 맞대어 본다).
  async dashboard(period: 30 | 90 = 30): Promise<DashboardBody> {
    return this.read<DashboardBody>(`dashboard/?period=${period}`);
  }

  async order(orderId: string): Promise<Order> {
    return this.read<Order>(`orders/${orderId}/`);
  }

  // 상태별 주문 총 건수(count). 한 행만 읽는다.
  async orderCount(status: OrderStatus): Promise<number> {
    return (await this.read<Page<unknown>>(`orders/?status=${status}&page_size=1`)).count;
  }

  async movementsOfOrder(orderId: string): Promise<StockMovement[]> {
    return (await this.read<Page<StockMovement>>(`stock-movements/?order_id=${orderId}&page_size=100`)).results;
  }

  // SKU(정확히 같은 것)로 찾은 상품 행. 없으면 null이다. 사용 안 함 상품도 나온다.
  async productBySku(sku: string): Promise<ProductRow | null> {
    const rows = (await this.read<Page<ProductRow>>(`products/?sku=${encodeURIComponent(sku)}&page_size=100`)).results;
    return rows.find((row) => row.sku === sku.toUpperCase()) ?? null;
  }

  async movementsOfProduct(productId: string): Promise<StockMovement[]> {
    return (await this.read<Page<StockMovement>>(`stock-movements/?product_id=${productId}&page_size=100`)).results;
  }

  // ---- 쓰기(역할이 맞아야 한다: 입고와 출고는 창고/관리자, 주문 작성과 확정은 영업/관리자) ----

  async receive(
    productId: string,
    quantity: number,
    unitCost: number = defaultUnitCost,
  ): Promise<{ receipt_no: string; unit_cost: number; amount: number; balance: StockBalance }> {
    return this.write("receipts/", { product_id: productId, quantity, unit_cost: unitCost });
  }

  // 1.0 기능 3: 재고 조정(창고/관리자). 실사 수량으로 실재고를 맞춘다. expected는 호출하는 쪽이 본 실재고다.
  async adjust(
    productId: string,
    body: { counted_quantity: number; expected_on_hand: number; reason: string; note?: string },
  ): Promise<{ delta: number; balance: { on_hand: number; reserved: number; available: number } }> {
    return this.write(`stock-balances/${productId}/adjust/`, body);
  }

  // unitPrice: 정하지 않으면 defaultUnitPrice다(확정이 단가를 요구한다). null이면 단가를 보내지 않는다(단가 없는 초안).
  async createDraft(
    lines: { productId: string; quantity: number; unitPrice?: number | null }[],
    customerId?: string,
    externalOrderNo?: string,
  ): Promise<Order> {
    const body = {
      lines: lines.map(({ productId, quantity, unitPrice }) => {
        const price = unitPrice === undefined ? defaultUnitPrice : unitPrice;
        return { product_id: productId, quantity, ...(price === null ? {} : { unit_price: price }) };
      }),
    };
    return this.write("orders/", {
      ...body,
      ...(customerId ? { customer_id: customerId } : {}),
      ...(externalOrderNo ? { external_order_no: externalOrderNo } : {}),
    });
  }

  // 초안의 품목을 통째로 바꿔 저장한다(단가를 넣을 때 쓴다). 서버가 돌려준 최신 주문을 돌려준다.
  async saveDraft(
    order: Pick<Order, "id" | "version">,
    lines: { productId: string; quantity: number; unitPrice?: number | null }[],
  ): Promise<Order> {
    const body = {
      version: order.version,
      lines: lines.map(({ productId, quantity, unitPrice }) => ({
        product_id: productId,
        quantity,
        // 저장은 단가 키를 보내지 않으면 저장된 단가를 그대로 둔다. 지우려면 null을 명시한다.
        ...(unitPrice === undefined ? {} : { unit_price: unitPrice }),
      })),
    };
    return this.write(`orders/${order.id}/`, body, "patch");
  }

  // 초안 주문이 min건 이상이 되도록 모자란 만큼만 만든다(초안은 재고를 예약하지 않는다). 이미 충분하면 아무것도 만들지 않으므로
  // 실행을 거듭해도 DB가 더 늘지 않는다. 지금의 초안 건수를 돌려준다.
  async ensureDrafts(min: number): Promise<number> {
    const have = await this.orderCount("DRAFT");
    if (have >= min) return have;
    const [first] = await this.balances();
    if (!first) throw new ApiError("초안을 만들 상품이 없습니다. seed_demo를 실행했는지 확인하세요.");
    for (let made = have; made < min; made += 1) await this.createDraft([{ productId: first.product.id, quantity: 1 }]);
    return this.orderCount("DRAFT");
  }

  async confirm(order: Pick<Order, "id" | "version">): Promise<Order> {
    return this.write(`orders/${order.id}/confirm/`, { version: order.version });
  }

  async ship(order: Pick<Order, "id" | "version">): Promise<Order> {
    return this.write(`orders/${order.id}/ship/`, { version: order.version });
  }

  // 2.0 I-4: 품목별 수량만 출고한다(나머지 예약은 유지). lines는 {주문 품목 id, 수량}이다.
  async shipPartial(order: Pick<Order, "id" | "version">, lines: { lineId: string; quantity: number }[]): Promise<Order> {
    return this.write(`orders/${order.id}/ship/`, {
      version: order.version,
      lines: lines.map(({ lineId, quantity }) => ({ line_id: lineId, quantity })),
    });
  }

  // 2.0 I-5: 출고된 주문(출고 완료, 일부 출고, 종결)의 출고분을 반품한다. 주문 상태는 그대로이고 실재고만 늘어난다. lines는 {주문 품목 id, 수량}이다.
  async returnOrder(
    order: Pick<Order, "id" | "version">,
    reason: "CHANGE_OF_MIND" | "DEFECT_DAMAGE" | "WRONG_DELIVERY" | "OTHER",
    lines: { lineId: string; quantity: number }[],
    note?: string,
  ): Promise<Order> {
    return this.write(`orders/${order.id}/return/`, {
      version: order.version,
      reason,
      ...(note === undefined ? {} : { note }),
      lines: lines.map(({ lineId, quantity }) => ({ line_id: lineId, quantity })),
    });
  }

  // 2.0 I-4: 일부 출고된 주문의 남은 예약을 풀고 종결한다(잔량 취소).
  async closeRemaining(order: Pick<Order, "id" | "version">, note?: string): Promise<Order> {
    return this.write(`orders/${order.id}/close-remaining/`, note === undefined ? { version: order.version } : { version: order.version, note });
  }

  // 1.0 기능 1: 확정 취소(영업/관리자)와 초안 삭제(영업/관리자).
  async cancel(order: Pick<Order, "id" | "version">, note?: string): Promise<Order> {
    return this.write(`orders/${order.id}/cancel/`, note === undefined ? { version: order.version } : { version: order.version, note });
  }

  // 1.0 기능 2: 상품 등록, 수정(이름, SKU, 사용 여부), 삭제(관리자).
  async registerProduct(sku: string, name: string, defaultPrice?: number): Promise<ProductRow> {
    return this.write("products/", defaultPrice === undefined ? { sku, name } : { sku, name, default_price: defaultPrice });
  }

  async updateProduct(
    productId: string,
    body: { sku?: string; name?: string; is_active?: boolean; default_price?: number | null; default_cost?: number | null; safety_stock?: number },
  ): Promise<ProductRow> {
    return this.write(`products/${productId}/`, body, "patch");
  }

  async deleteProduct(productId: string): Promise<{ id: string; sku: string }> {
    return this.write(`products/${productId}/`, {}, "delete");
  }

  // 1.0 기능 4: 거래처 등록, 수정(삭제는 없다. 사용 안 함으로 바꾼다), 이름으로 찾기.
  async registerCustomer(name: string, contactName = ""): Promise<CustomerRow> {
    return this.write("customers/", { name, contact_name: contactName });
  }

  async updateCustomer(customerId: string, body: { name?: string; contact_name?: string; contact_memo?: string; is_active?: boolean }): Promise<CustomerRow> {
    return this.write(`customers/${customerId}/`, body, "patch");
  }

  async customerByName(name: string): Promise<CustomerRow | null> {
    const rows = (await this.read<Page<CustomerRow>>(`customers/?q=${encodeURIComponent(name)}&page_size=100`)).results;
    return rows.find((row) => row.name === name) ?? null;
  }

  // 2.0 I-6: 공급처 이름으로 찾기와 사용 안 함으로 바꾸기(삭제는 없다), 발주 이름(번호)으로 찾기와 초안 삭제.
  async registerSupplier(name: string, contactName = ""): Promise<unknown> {
    return this.write("suppliers/", { name, contact_name: contactName });
  }

  async supplierByName(name: string): Promise<{ id: string; name: string; is_active: boolean } | null> {
    const rows = (await this.read<Page<{ id: string; name: string; is_active: boolean }>>(`suppliers/?q=${encodeURIComponent(name)}&page_size=100`)).results;
    return rows.find((row) => row.name === name) ?? null;
  }

  async deactivateSupplier(supplierId: string): Promise<unknown> {
    return this.write(`suppliers/${supplierId}/`, { is_active: false }, "patch");
  }

  async purchaseOrder(poId: string): Promise<PurchaseOrderBody> {
    return this.read(`purchase-orders/${poId}/`);
  }

  // 2.0 I-7: 공급처를 고르고 품목을 담은 초안을 만들고 확정한다(승인 없이 바로 발주됨). 입고는 화면으로 한다.
  async createOrderedPurchaseOrder(supplierId: string, lines: { productId: string; quantity: number; unitCost: number }[]): Promise<PurchaseOrderBody> {
    const draft = await this.write<PurchaseOrderBody>("purchase-orders/", {
      supplier_id: supplierId,
      lines: lines.map((line) => ({ product_id: line.productId, quantity: line.quantity, unit_cost: line.unitCost })),
    });
    return this.write<PurchaseOrderBody>(`purchase-orders/${draft.id}/submit/`, { version: draft.version });
  }

  // 2.0 I-8: 조직의 발주 승인 기준 금액(관리자만 바꾼다). 테스트가 직접 정하고 끝나면 원래 값으로 되돌린다(CI의 DB에는 값이 없다).
  async purchaseApprovalThreshold(): Promise<number | null> {
    return (await this.read<{ purchase_approval_threshold: number | null }>("settings/purchase-approval/")).purchase_approval_threshold;
  }

  async setPurchaseApprovalThreshold(value: number | null): Promise<unknown> {
    return this.write("settings/purchase-approval/", { purchase_approval_threshold: value }, "patch");
  }

  async createDraftPurchaseOrder(supplierId: string, lines: { productId: string; quantity: number; unitCost: number }[]): Promise<PurchaseOrderBody> {
    return this.write<PurchaseOrderBody>("purchase-orders/", {
      supplier_id: supplierId,
      lines: lines.map((line) => ({ product_id: line.productId, quantity: line.quantity, unit_cost: line.unitCost })),
    });
  }

  async submitPurchaseOrder(po: { id: string; version: number }): Promise<PurchaseOrderBody> {
    return this.write(`purchase-orders/${po.id}/submit/`, { version: po.version });
  }

  async rejectPurchaseOrder(po: { id: string; version: number }, note: string): Promise<PurchaseOrderBody> {
    return this.write<PurchaseOrderBody>(`purchase-orders/${po.id}/reject/`, { version: po.version, note });
  }

  async withdrawPurchaseOrder(po: { id: string; version: number }): Promise<PurchaseOrderBody> {
    return this.write(`purchase-orders/${po.id}/withdraw/`, { version: po.version });
  }

  async deletePurchaseOrderDraft(po: { id: string; version: number }): Promise<unknown> {
    return this.write(`purchase-orders/${po.id}/`, { version: po.version }, "delete");
  }

  async cancelPurchaseOrder(po: { id: string; version: number }): Promise<unknown> {
    return this.write(`purchase-orders/${po.id}/cancel/`, { version: po.version });
  }

  async deleteDraft(order: Pick<Order, "id" | "version">): Promise<{ id: string; order_no: string }> {
    return this.write(`orders/${order.id}/`, { version: order.version }, "delete");
  }
}

// 상품 하나를 실재고 0, 예약 0으로 되돌린다(테스트가 중간에 실패했을 때의 뒷정리).
// 예약된 확정 주문을 출고하고, 남은 판매 가능 수량은 주문 하나를 만들어 확정, 출고로 비운다.
// 입고 취소 API가 없어서 이 방법밖에 없다. 이미 0이면 아무것도 하지 않는다.
export async function drainProduct(clients: { sales: ApiClient; warehouse: ApiClient }, productId: string): Promise<void> {
  const { sales, warehouse } = clients;
  let balance = await warehouse.balanceOf(productId);
  if (balance.reserved > 0) {
    const orders = await warehouse.context.get(
      `/api/v1/organizations/${warehouse.orgId}/orders/?status=CONFIRMED,PARTIALLY_SHIPPED&page_size=100`,
    );
    const confirmed = ((await expectOk(orders, "확정 주문 목록")) as Page<{ id: string }>).results;
    for (const row of confirmed) {
      const detail = await warehouse.order(row.id);
      if (detail.lines.some((line) => line.product.id === productId)) await warehouse.ship(detail);
    }
    balance = await warehouse.balanceOf(productId);
  }
  if (balance.available > 0) {
    const draft = await sales.createDraft([{ productId, quantity: balance.available }]);
    await warehouse.ship(await sales.confirm(draft));
  }
}
