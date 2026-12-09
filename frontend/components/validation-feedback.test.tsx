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

describe("ValidationLive and useValidationFeedback", () => {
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
