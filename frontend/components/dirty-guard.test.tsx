import { useState } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { DirtyGuard, leaveTo } from "./dirty-guard";

const summary = "이 주문 초안의 수정 내용(품목 3개)";

function Screen({ dirty }: { dirty: boolean }) {
  return (
    <>
      <a href="/o/org-1/inventory">재고</a>
      <a href="/organizations?from=org-1&view=orders" data-org-switch="">조직 전환</a>
      <a href="#main">본문으로 건너뛰기</a>
      <a href="/docs" target="_blank">새 탭</a>
      <a href="https://example.com/">바깥 사이트</a>
      <DirtyGuard dirty={dirty} summary={summary} />
    </>
  );
}

function Toggle() {
  const [dirty, setDirty] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setDirty((value) => !value)}>입력 바꾸기</button>
      <Screen dirty={dirty} />
    </>
  );
}

// 링크 클릭이 가드를 지나 window까지 올라온 횟수다. 가드는 캡처 단계에서 막고 전파를 끊으므로, 막힌 클릭은 올라오지 못한다.
// jsdom은 이동을 구현하지 않으므로 여기서 이동 시도를 끊어 소음을 막는다.
function watchNavigation() {
  const reached: Element[] = [];
  const listener = (event: MouseEvent) => {
    const anchor = (event.target as Element | null)?.closest("a");
    if (anchor) reached.push(anchor);
    event.preventDefault();
  };
  window.addEventListener("click", listener);
  return { reached, stop: () => window.removeEventListener("click", listener) };
}

let navigation: ReturnType<typeof watchNavigation>;
beforeEach(() => {
  navigation = watchNavigation();
});
afterEach(() => navigation.stop());

test("입력이 없으면 아무것도 하지 않는다: 링크는 그대로 가고 대화상자도 센티널도 없다", async () => {
  const user = userEvent.setup();
  const push = vi.spyOn(window.history, "pushState");
  render(<Screen dirty={false} />);
  await user.click(screen.getByRole("link", { name: "재고" }));
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(push).not.toHaveBeenCalled();
  const unload = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(unload);
  expect(unload.defaultPrevented).toBe(false);
  push.mockRestore();
});

test("입력이 있으면 화면 안 링크 클릭을 막고 입력 폐기 확인을 연다", async () => {
  const user = userEvent.setup();
  render(<Screen dirty />);
  const link = screen.getByRole("link", { name: "재고" });
  await user.click(link);
  const dialog = await screen.findByRole("alertdialog");
  // 제목에 포커스, 문구는 G10과 장의 고정 틀
  expect(screen.getByRole("heading", { name: "저장하지 않은 입력을 버릴까요?" })).not.toBeNull();
  expect(document.activeElement).toBe(screen.getByRole("heading", { name: "저장하지 않은 입력을 버릴까요?" }));
  expect(dialog.textContent).toContain("이 화면을 떠나면 이 주문 초안의 수정 내용(품목 3개)이 사라집니다.");
  expect(screen.getByRole("button", { name: "계속 편집" })).not.toBeNull();
  expect(screen.getByRole("button", { name: "입력 버리고 이동" }).className).toContain("bg-danger-solid");
  // 링크는 가지 않았다.
  expect(navigation.reached).toEqual([]);
});

test("조직 전환 버튼은 조직 선택 문구로 막는다", async () => {
  const user = userEvent.setup();
  render(<Screen dirty />);
  await user.click(screen.getByRole("link", { name: "조직 전환" }));
  const dialog = await screen.findByRole("alertdialog");
  expect(dialog.textContent).toContain(
    "조직 선택으로 이동하면 이 주문 초안의 수정 내용(품목 3개)이 사라집니다. 이전 조직의 화면 데이터도 모두 지웁니다.",
  );
  expect(screen.getByRole("button", { name: "입력 버리고 이동" })).not.toBeNull();
});

test("해시 링크, 새 탭, 보조키 클릭은 이탈이 아니라 막지 않는다. 바깥 사이트는 막는다", async () => {
  const user = userEvent.setup();
  render(<Screen dirty />);
  await user.click(screen.getByRole("link", { name: "본문으로 건너뛰기" }));
  await user.click(screen.getByRole("link", { name: "새 탭" }));
  await user.keyboard("{Control>}");
  await user.click(screen.getByRole("link", { name: "재고" }));
  await user.keyboard("{/Control}");
  expect(screen.queryByRole("alertdialog")).toBeNull();
  await user.click(screen.getByRole("link", { name: "바깥 사이트" }));
  expect(await screen.findByRole("alertdialog")).not.toBeNull();
});

test("계속 편집은 닫고 누른 링크로 포커스를 돌려준다", async () => {
  const user = userEvent.setup();
  render(<Screen dirty />);
  const link = screen.getByRole("link", { name: "재고" });
  await user.click(link);
  await user.click(await screen.findByRole("button", { name: "계속 편집" }));
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(document.activeElement).toBe(link);
  expect(navigation.reached).toEqual([]);
});

test("Esc도 계속 편집과 같고, 바깥(scrim)을 눌러도 닫히지 않는다", async () => {
  const user = userEvent.setup({ pointerEventsCheck: 0 });
  render(<Screen dirty />);
  const link = screen.getByRole("link", { name: "재고" });
  await user.click(link);
  await screen.findByRole("alertdialog");
  await user.click(document.body);
  expect(screen.queryByRole("alertdialog")).not.toBeNull();
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(document.activeElement).toBe(link);
});

test("입력 버리고 이동은 눌렀던 링크를 그대로 이어서 누른다(가드는 두 번 막지 않는다)", async () => {
  const user = userEvent.setup();
  render(<Screen dirty />);
  await user.click(screen.getByRole("link", { name: "재고" }));
  await user.click(await screen.findByRole("button", { name: "입력 버리고 이동" }));
  expect(screen.queryByRole("alertdialog")).toBeNull();
  // 첫 클릭은 막혔고, 이어서 누른 클릭만 가드를 지나갔다.
  expect(navigation.reached.map((anchor) => anchor.textContent)).toEqual(["재고"]);
});

test("beforeunload는 브라우저 기본 경고를 쓴다. 이동을 확인한 뒤에는 경고하지 않는다", async () => {
  const user = userEvent.setup();
  render(<Screen dirty />);
  const unload = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(unload);
  expect(unload.defaultPrevented).toBe(true);

  await user.click(screen.getByRole("link", { name: "재고" }));
  await user.click(await screen.findByRole("button", { name: "입력 버리고 이동" }));
  const after = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(after);
  expect(after.defaultPrevented).toBe(false);
});

test("뒤로 가기: 입력이 생기면 센티널을 쌓고, 뒤로 가면 다시 쌓고 묻는다", async () => {
  const push = vi.spyOn(window.history, "pushState");
  const go = vi.spyOn(window.history, "go").mockImplementation(() => {});
  const user = userEvent.setup();
  render(<Screen dirty />);
  expect(push).toHaveBeenCalledTimes(1);
  expect(push.mock.calls[0][0]).toEqual({ smartflowDirtyGuard: true });

  act(() => void window.dispatchEvent(new PopStateEvent("popstate")));
  expect(await screen.findByRole("alertdialog")).not.toBeNull();
  // 센티널이 다시 쌓여 화면에 머문다.
  expect(push).toHaveBeenCalledTimes(2);
  expect(screen.getByRole("alertdialog").textContent).toContain("이 화면을 떠나면 이 주문 초안의 수정 내용(품목 3개)이 사라집니다.");

  // 계속 편집: 그대로 머문다.
  await user.click(screen.getByRole("button", { name: "계속 편집" }));
  expect(go).not.toHaveBeenCalled();

  // 다시 뒤로 가서 버리고 이동: 센티널과 원래 기록, 두 칸을 건넌다.
  act(() => void window.dispatchEvent(new PopStateEvent("popstate")));
  await user.click(await screen.findByRole("button", { name: "입력 버리고 이동" }));
  expect(go).toHaveBeenCalledWith(-2);
  push.mockRestore();
  go.mockRestore();
});

test("입력이 없어지면 쌓아 둔 센티널을 걷어 낸다. 다시 입력이 생기면 다시 쌓는다", async () => {
  const push = vi.spyOn(window.history, "pushState");
  const back = vi.spyOn(window.history, "back").mockImplementation(() => {});
  const user = userEvent.setup();
  render(<Toggle />);
  expect(push).not.toHaveBeenCalled();

  await user.click(screen.getByRole("button", { name: "입력 바꾸기" }));
  expect(push).toHaveBeenCalledTimes(1);
  expect(back).not.toHaveBeenCalled();

  await user.click(screen.getByRole("button", { name: "입력 바꾸기" }));
  expect(back).toHaveBeenCalledTimes(1);
  // 입력이 없으니 뒤로 가기도 막지 않는다.
  act(() => void window.dispatchEvent(new PopStateEvent("popstate")));
  expect(screen.queryByRole("alertdialog")).toBeNull();

  await user.click(screen.getByRole("button", { name: "입력 바꾸기" }));
  expect(push).toHaveBeenCalledTimes(2);
  push.mockRestore();
  back.mockRestore();
});

test("입력이 없을 때 popstate와 클릭은 아무 일도 일으키지 않는다", async () => {
  render(<Screen dirty={false} />);
  fireEvent(window, new PopStateEvent("popstate"));
  expect(screen.queryByRole("alertdialog")).toBeNull();
});

test.each([
  ["이 주문 초안의 수정 내용(품목 3개)", "이 화면을 떠나면 이 주문 초안의 수정 내용(품목 3개)이 사라집니다."],
  ["입력 중인 입고(TWL-4080-GY · 120개)", "이 화면을 떠나면 입력 중인 입고(TWL-4080-GY · 120개)가 사라집니다."],
  ["입고 등록에 입력한 내용", "이 화면을 떠나면 입고 등록에 입력한 내용이 사라집니다."],
])("대화상자 본문의 조사는 괄호 앞 낱말의 받침으로 고른다: %s", async (words, sentence) => {
  const user = userEvent.setup();
  render(
    <>
      <a href="/o/org-1/inventory">재고</a>
      <DirtyGuard dirty summary={words} />
    </>,
  );
  await user.click(screen.getByRole("link", { name: "재고" }));
  expect((await screen.findByRole("alertdialog")).textContent).toContain(sentence);
});

test("leaving: 이동을 시작한 화면은 센티널을 새로 쌓지 않는다", () => {
  const push = vi.spyOn(window.history, "pushState");
  const { rerender } = render(<DirtyGuard dirty={false} leaving summary={summary} />);
  rerender(<DirtyGuard dirty leaving summary={summary} />);
  expect(push).not.toHaveBeenCalled();
  push.mockRestore();
});

test("leaveTo: 센티널이 현재 기록이면 뒤로 가서 걷어 낸 뒤에 한 번만 이동한다", async () => {
  const assign = vi.fn();
  vi.stubGlobal("location", { ...window.location, assign });
  const back = vi.spyOn(window.history, "back");
  render(<DirtyGuard dirty summary={summary} />);
  expect(window.history.state?.smartflowDirtyGuard).toBeTruthy();
  leaveTo("/o/org-1/inventory?sku=A");
  expect(assign).not.toHaveBeenCalled();
  await vi.waitFor(() => expect(assign).toHaveBeenCalledTimes(1));
  expect(back).toHaveBeenCalledTimes(1);
  expect(assign).toHaveBeenCalledWith("/o/org-1/inventory?sku=A");
  back.mockRestore();
  vi.unstubAllGlobals();
});

test("leaveTo: 센티널이 없으면 바로 이동한다", () => {
  const assign = vi.fn();
  vi.stubGlobal("location", { ...window.location, assign });
  window.history.replaceState(null, "");
  leaveTo("/x");
  expect(assign).toHaveBeenCalledWith("/x");
  vi.unstubAllGlobals();
});
