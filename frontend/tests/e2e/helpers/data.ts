import type { ApiClient, Order, Product } from "./api";

// 스펙이 필요한 주문과 재고를 화면 밖(API)에서 만드는 헬퍼. 상품은 idleProducts 픽스처가 준 것을 쓰고, 뒷정리는 그 픽스처가 한다.

// 상품마다 같은 수량을 입고한다(창고 계정).
export async function stockUp(warehouse: ApiClient, products: Product[], quantity: number): Promise<void> {
  for (const product of products) await warehouse.receive(product.id, quantity);
}

// 초안을 만들고 확정까지 한다(영업 계정). 확정하면 그 수량이 예약된다.
export async function confirmedOrder(sales: ApiClient, lines: { productId: string; quantity: number }[]): Promise<Order> {
  return sales.confirm(await sales.createDraft(lines));
}

// 주문 상세의 제목(h1) 글자에서 주문 번호를 꺼낸다.
export function orderNoIn(text: string | null): string {
  const found = /SO-\d{4}-\d+/.exec(text ?? "")?.[0];
  if (!found) throw new Error(`주문 번호를 찾지 못했습니다: ${text}`);
  return found;
}
