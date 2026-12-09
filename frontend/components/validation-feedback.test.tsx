import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { act, render, renderHook } from "@testing-library/react";
import { compile } from "tailwindcss";
import { describe, expect, test } from "vitest";
import { watchShake } from "../tests/shake-watch";
import { ValidationLive, shakeFields, useValidationFeedback } from "./validation-feedback";

describe("shakeFields", () => {
  test("shakes the wrapper marked data-shake, or the field itself, and starts again on every call", () => {
    render(
      <>
        <div data-testid="wrap" data-shake>
          <input id="wrapped" />
        </div>
        <input id="bare" />
      </>,
    );
    const wrapped = watchShake(document.querySelector("[data-testid=wrap]")!);
    const bare = watchShake(document.getElementById("bare")!);
    const inner = watchShake(document.getElementById("wrapped")!);
    shakeFields(["wrapped", "bare", "missing"]);
    expect([wrapped.count(), bare.count(), inner.count()]).toEqual([1, 1, 0]);
    shakeFields(["wrapped"]);
    expect([wrapped.count(), bare.count()]).toEqual([2, 1]);
  });
});

// 브라우저가 보내는 애니메이션 알림. jsdom에는 AnimationEvent가 없어서 Event에 이름을 달아 보낸다.
const animationEvent = (type: "animationend" | "animationcancel") =>
  Object.assign(new Event(type, { bubbles: true }), { animationName: "motion-shake" });

describe("the class goes when the shake is over", () => {
  test("animationend and animationcancel take motion-shake off, so a display toggle or a motion setting change cannot replay it", () => {
    render(<input id="a" />);
    const field = document.getElementById("a")!;
    shakeFields(["a"]);
    expect(field.classList.contains("motion-shake")).toBe(true);
    field.dispatchEvent(animationEvent("animationend"));
    expect(field.classList.contains("motion-shake")).toBe(false);
    shakeFields(["a"]);
    expect(field.classList.contains("motion-shake")).toBe(true);
    field.dispatchEvent(animationEvent("animationcancel"));
    expect(field.classList.contains("motion-shake")).toBe(false);
  });

  test("another animation of the field or a child does not end the shake, and the next press shakes again", () => {
    render(
      <div id="a">
        <span id="child" />
      </div>,
    );
    const field = document.getElementById("a")!;
    shakeFields(["a"]);
    document.getElementById("child")!.dispatchEvent(animationEvent("animationend"));
    field.dispatchEvent(Object.assign(new Event("animationend"), { animationName: "other" }));
    expect(field.classList.contains("motion-shake")).toBe(true);
    const watch = watchShake(field);
    field.dispatchEvent(animationEvent("animationend"));
    shakeFields(["a"]);
    expect(watch.count()).toBe(1);
  });

  test("the late cancel of the animation a restart cut is ignored while the new one runs", () => {
    render(<input id="a" />);
    const field = document.getElementById("a")!;
    field.getAnimations = () => [{ animationName: "motion-shake", playState: "running" } as unknown as Animation];
    shakeFields(["a"]);
    shakeFields(["a"]);
    field.dispatchEvent(animationEvent("animationcancel"));
    expect(field.classList.contains("motion-shake")).toBe(true);
    // Nothing runs any more: the cancel is a real one.
    field.getAnimations = () => [];
    field.dispatchEvent(animationEvent("animationcancel"));
    expect(field.classList.contains("motion-shake")).toBe(false);
  });

  test("under reduced motion no animation ever starts, so the class is taken off at the next frame", async () => {
    render(<input id="a" />);
    const field = document.getElementById("a")!;
    field.getAnimations = () => [];
    shakeFields(["a"]);
    expect(field.classList.contains("motion-shake")).toBe(true);
    await new Promise((resolve) => requestAnimationFrame(() => resolve(null)));
    expect(field.classList.contains("motion-shake")).toBe(false);
  });
});

describe("ValidationLive and useValidationFeedback", () => {
  test("sync follows the NUMBER of problems: same count with new wording is silent, a count change reads once, zero clears silently", () => {
    const { result } = renderHook(() => useValidationFeedback());
    act(() => result.current.fail("1행 수량: 수량을 입력하세요. 2행 수량: 수량을 입력하세요.", [], 2));
    const afterFail = result.current.announcement;
    // What the press just read: nothing more.
    act(() => result.current.sync("1행 수량: 수량을 입력하세요. 2행 수량: 수량을 입력하세요.", 2));
    expect(result.current.announcement).toBe(afterFail);
    // The same two problems in new words (empty -> "0"): no new reading, the node stays as it is.
    act(() => result.current.sync("1행 수량: 1개 이상으로 입력하세요. 2행 수량: 수량을 입력하세요.", 2));
    expect(result.current.announcement).toBe(afterFail);
    // One problem fewer: one new reading.
    act(() => result.current.sync("2행 수량: 수량을 입력하세요.", 1));
    expect(result.current.announcement).toEqual({ message: "2행 수량: 수량을 입력하세요.", token: afterFail.token + 1, count: 1 });
    // One more again: one new reading.
    const afterOne = result.current.announcement;
    act(() => result.current.sync("a b c", 3));
    expect(result.current.announcement).toEqual({ message: "a b c", token: afterOne.token + 1, count: 3 });
    // Zero: cleared, the token stays (no new node, so nothing is read).
    const afterThree = result.current.announcement;
    act(() => result.current.sync("", 0));
    expect(result.current.announcement).toEqual({ message: "", token: afterThree.token, count: 0 });
    const cleared = result.current.announcement;
    act(() => result.current.clear());
    expect(result.current.announcement).toBe(cleared);
  });

  test("an assertive, atomic line (not a status) that is always on the page and holds the message of the last failure", () => {
    const { result } = renderHook(() => useValidationFeedback());
    const view = render(<ValidationLive announcement={result.current.announcement} />);
    const line = () => view.container.querySelector<HTMLElement>("[aria-live]")!;
    expect(line().getAttribute("aria-live")).toBe("assertive");
    expect(line().getAttribute("aria-atomic")).toBe("true");
    expect(line().getAttribute("role")).toBeNull();
    expect(line().textContent).toBe("");

    act(() => result.current.fail("수량: 수량을 입력하세요.", []));
    view.rerender(<ValidationLive announcement={result.current.announcement} />);
    const first = line().firstElementChild;
    expect(line().textContent).toBe("수량: 수량을 입력하세요.");

    // The same words again are a new node (a screen reader reads a new node).
    act(() => result.current.fail("수량: 수량을 입력하세요.", []));
    view.rerender(<ValidationLive announcement={result.current.announcement} />);
    expect(line().firstElementChild).not.toBe(first);

    act(() => result.current.clear());
    view.rerender(<ValidationLive announcement={result.current.announcement} />);
    expect(line().textContent).toBe("");
  });
});

describe("prefers-reduced-motion", () => {
  test("the shake is only given to people who allow motion: the compiled CSS has no animation outside no-preference", async () => {
    const require = createRequire(join(process.cwd(), "package.json"));
    const appDirectory = join(process.cwd(), "app");
    const compiler = await compile(readFileSync(join(appDirectory, "globals.css"), "utf8"), {
      base: appDirectory,
      loadStylesheet: async (id, base) => {
        const path = id === "tailwindcss" ? require.resolve("tailwindcss/index.css") : join(base, id);
        return { path, base: dirname(path), content: readFileSync(path, "utf8") };
      },
    });
    const css = compiler.build(["motion-shake"]).replace(/\s+/g, " ");
    // Every rule that sets the animation sits inside the no-preference query, so reduce gets none (only the red border and the text).
    const rules = [...css.matchAll(/\.motion-shake \{[^}]*\}/g)];
    expect(rules).toHaveLength(1);
    const before = css.slice(0, rules[0].index);
    expect(before.lastIndexOf("@media (prefers-reduced-motion: no-preference) {")).toBeGreaterThan(before.lastIndexOf("}"));
    expect(rules[0][0]).toBe(".motion-shake { animation: motion-shake var(--dur-overlay) var(--ease-move); }");
    // 300ms and 0, -4, 4, -3, 3, 0 px from the tokens.
    const tokens = readFileSync(join(process.cwd(), "app", "tokens.css"), "utf8");
    expect(tokens).toMatch(/--dur-overlay: 300ms;/);
    expect(tokens).toMatch(/--shift-shake: 4px;/);
  });
});
