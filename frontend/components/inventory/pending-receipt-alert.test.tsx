import { render } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import { PendingReceiptAlert } from "./pending-receipt-alert";

function draw(props: { sku: string | null; quantity: number | null }) {
  render(
    <PendingReceiptAlert {...props} sentAt={Date.UTC(2026, 11, 8, 5, 0, 0)} canRecheck checking={false} notSent={false} onRecheck={vi.fn()} />,
  );
  return document.querySelector("[data-slot='pending-receipt-alert']")!.textContent!;
}

test("the sentence names the receipt with its quantity: 「TWL-4001 입고 120개가 기록됐는지」", () => {
  expect(draw({ sku: "TWL-4001", quantity: 120 })).toContain("TWL-4001 입고 120개가 기록됐는지 아직 모릅니다");
});

test("an unknown quantity leaves no stray space: 「TWL-4001 입고가 기록됐는지」", () => {
  const text = draw({ sku: "TWL-4001", quantity: null });
  expect(text).toContain("TWL-4001 입고가 기록됐는지 아직 모릅니다");
  expect(text).not.toContain("입고 가");
});

test("an unknown SKU and quantity: 「입고가 기록됐는지」", () => {
  expect(draw({ sku: null, quantity: null })).toContain("입고가 기록됐는지 아직 모릅니다");
});
