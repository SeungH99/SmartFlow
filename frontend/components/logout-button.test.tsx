import { render, screen } from "@testing-library/react";
import { expect, test } from "vitest";
import { LogoutButton } from "./logout-button";

test("로그아웃 버튼은 진행 라벨을 겹쳐 두어 폭이 바뀌지 않는다", () => {
  render(<LogoutButton />);
  const button = screen.getByRole("button", { name: "로그아웃" });
  expect(button.getAttribute("type")).toBe("button");
  expect([...button.querySelectorAll("[data-slot='button-label']")].map((cell) => cell.textContent)).toEqual(["로그아웃", "로그아웃 중"]);
  // 감싼 요소는 globals.css의 전역 클래스를 쓴다. Tailwind 유틸리티가 아니어도 죽은 클래스로 보지 않는다.
  expect(button.parentElement!.className).toBe("logout-control");
});
