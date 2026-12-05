import { render, screen } from "@testing-library/react";
import { expect, test } from "vitest";
import { InlineAlert } from "./alert";

test("오류는 role=alert이고 포커스를 받을 수 있다", () => {
  render(<InlineAlert tone="danger" id="login-error" title="계정과 비밀번호를 확인하세요." />);
  const alert = screen.getByRole("alert");
  expect(alert.getAttribute("tabindex")).toBe("-1");
  expect(alert.id).toBe("login-error");
  alert.focus();
  expect(document.activeElement).toBe(alert);
  expect(alert.textContent).toBe("계정과 비밀번호를 확인하세요.");
});

test("성공과 안내는 role=status이고 탭 순서에 들지 않는다", () => {
  render(
    <>
      <InlineAlert tone="success" title="입고를 저장했습니다." />
      <InlineAlert tone="info" title="주문 목록을 다시 읽었습니다." />
    </>,
  );
  const regions = screen.getAllByRole("status");
  expect(regions).toHaveLength(2);
  for (const region of regions) expect(region.hasAttribute("tabindex")).toBe(false);
});

test("틴트 면과 테두리, 아이콘을 쓰고 왼쪽 세로줄은 없다", () => {
  render(<InlineAlert tone="warning" title="결과를 확인하지 못했습니다." />);
  const names = screen.getByRole("alert").className.split(/\s+/);
  expect(names).toEqual(expect.arrayContaining(["border", "border-warning-border", "bg-warning-bg", "rounded-md"]));
  expect(names.some((name) => name.startsWith("border-l"))).toBe(false);
  const svg = screen.getByRole("alert").querySelector("svg")!;
  expect(svg.getAttribute("width")).toBe("16");
  expect(svg.getAttribute("aria-hidden")).toBe("true");
});

test("제목, 본문, 동작, 보조 정보를 차례로 보여 준다", () => {
  render(
    <InlineAlert tone="danger" title="재고가 부족합니다." meta="요청 ID 01HZX" actions={<button type="button">다시 시도</button>}>
      판매 가능 수량을 다시 확인하세요.
    </InlineAlert>,
  );
  const alert = screen.getByRole("alert");
  expect(alert.textContent).toBe("재고가 부족합니다.판매 가능 수량을 다시 확인하세요.다시 시도요청 ID 01HZX");
  expect(screen.getByText("재고가 부족합니다.").className).toContain("text-danger-text");
  expect(screen.getByText("요청 ID 01HZX").className).toContain("text-muted");
});

test("쓰기 실패를 알리는 warning도 role=alert이고 포커스를 받을 수 있다", () => {
  // DESIGN 쓰기 결과: 409 상태 충돌과 503 결과 미확정은 warning이고 포커스를 알림으로 보낸다.
  render(<InlineAlert tone="warning" title="결과를 아직 확인하지 못했습니다" />);
  const alert = screen.getByRole("alert");
  expect(alert.getAttribute("tabindex")).toBe("-1");
  alert.focus();
  expect(document.activeElement).toBe(alert);
});
