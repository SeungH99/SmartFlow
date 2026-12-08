import { render } from "@testing-library/react";
import { expect, test } from "vitest";
import { KoreaTime } from "./time";

test("a UTC time is shown in Korea time and the datetime attribute has the +09:00 offset", () => {
  const { container } = render(<KoreaTime value="2026-12-03T05:20:12Z" />);
  const time = container.querySelector("time")!;
  expect(time.textContent).toBe("2026-12-03 14:20");
  expect(time.getAttribute("datetime")).toBe("2026-12-03T14:20:12+09:00");
});

test("list and seconds styles", () => {
  const list = render(<KoreaTime value="2026-12-03T05:20:12Z" style="list" />);
  expect(list.container.textContent).toBe("12-03 14:20");
  const seconds = render(<KoreaTime value="2026-12-03T05:20:12Z" style="seconds" />);
  expect(seconds.container.textContent).toBe("2026-12-03 14:20:12");
});

test("a value that is not a time with an offset is not drawn", () => {
  expect(render(<KoreaTime value="2026-12-03T05:20:12" />).container.innerHTML).toBe("");
  expect(render(<KoreaTime value="garbage" />).container.innerHTML).toBe("");
});
