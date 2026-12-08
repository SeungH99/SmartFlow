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
  expect(names).toEqual(expect.arrayContaining(["border", "border-warning-border", "bg-warning-bg", "rounded-md", "px-4", "py-3", "gap-x-3"]));
  // 격자: 16px 아이콘 열 + 본문 열.
  expect(names).toContain("grid-cols-[1rem_minmax(0,1fr)]");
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

test("제목은 body-strong과 상태색, 본문은 body, 메타는 caption과 muted, 동작은 mt-2 gap-2다", () => {
  render(
    <InlineAlert tone="danger" title="재고가 부족합니다." meta="요청 ID 01HZX" actions={<button type="button">다시 시도</button>}>
      판매 가능 수량을 다시 확인하세요.
    </InlineAlert>,
  );
  const alert = screen.getByRole("alert");
  expect(screen.getByText("재고가 부족합니다.").className.split(/\s+/)).toEqual(expect.arrayContaining(["text-body-strong", "text-danger-text"]));
  expect(alert.className.split(/\s+/)).toContain("text-body");
  expect(screen.getByText("요청 ID 01HZX").className.split(/\s+/)).toEqual(expect.arrayContaining(["text-caption", "text-muted"]));
  const actions = screen.getByRole("button", { name: "다시 시도" }).parentElement!;
  expect(actions.className.split(/\s+/)).toEqual(expect.arrayContaining(["mt-2", "gap-2"]));
});

test("아이콘은 첫 줄(22px)의 가운데에 놓인다", () => {
  render(<InlineAlert tone="info" title="안내" />);
  const wrapper = screen.getByRole("status").querySelector("svg")!.parentElement!;
  expect(wrapper.className.split(/\s+/)).toEqual(expect.arrayContaining(["flex", "h-5.5", "items-center"]));
});

test("쓰기 실패를 알리는 warning도 role=alert이고 포커스를 받을 수 있다", () => {
  // DESIGN 쓰기 결과: 409 상태 충돌과 503 결과 미확정은 warning이고 포커스를 알림으로 보낸다.
  render(<InlineAlert tone="warning" title="결과를 아직 확인하지 못했습니다" />);
  const alert = screen.getByRole("alert");
  expect(alert.getAttribute("tabindex")).toBe("-1");
  alert.focus();
  expect(document.activeElement).toBe(alert);
});

test("톤마다 아이콘 모양이 다르다(시안: danger는 원 안의 X, warning은 삼각형)", () => {
  const shapes = (["danger", "warning", "info", "success"] as const).map((tone) => {
    const { container, unmount } = render(<InlineAlert tone={tone} title="알림" />);
    const classes = container.querySelector("svg")!.getAttribute("class")!;
    unmount();
    return classes;
  });
  expect(shapes[0]).toContain("lucide-circle-x");
  expect(shapes[1]).toContain("lucide-triangle-alert");
  expect(new Set(shapes.map((classes) => classes.match(/lucide-[a-z-]+/)![0])).size).toBe(4);
});
