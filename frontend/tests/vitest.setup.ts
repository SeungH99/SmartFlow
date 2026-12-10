import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { cleanup } from "@testing-library/react";
import { compile } from "tailwindcss";
import { afterEach, expect } from "vitest";

// jsdom에 없는 브라우저 API. Radix가 위치 계산과 포인터 처리에 쓴다.
class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}
globalThis.ResizeObserver ??= ResizeObserverStub;
Element.prototype.hasPointerCapture ??= () => false;
Element.prototype.setPointerCapture ??= () => {};
Element.prototype.releasePointerCapture ??= () => {};
Element.prototype.scrollIntoView ??= () => {};

// 테스트가 그린 요소의 클래스가 모두 실제 CSS를 만드는지 확인한다. 테마에 없는 이름(끈 기본값, 오타,
// @theme에 더하지 않은 토큰)은 오류 없이 조용히 빠지므로 눈으로는 찾기 어렵다.
const require = createRequire(join(process.cwd(), "package.json"));
const appDirectory = join(process.cwd(), "app");
const compiler = await compile(readFileSync(join(appDirectory, "globals.css"), "utf8"), {
  base: appDirectory,
  loadStylesheet: async (id, base) => {
    const path = id === "tailwindcss" ? require.resolve("tailwindcss/index.css") : join(base, id);
    return { path, base: dirname(path), content: readFileSync(path, "utf8") };
  },
});
// build()는 지금까지 받은 클래스의 CSS를 모두 돌려준다. 새 클래스를 넣어도 결과가 그대로면 그 클래스는 CSS가 없다.
let css = compiler.build([]);
const checked = new Map<string, boolean>();
function makesCss(name: string) {
  if (!checked.has(name)) {
    const next = compiler.build([name]);
    checked.set(name, next !== css);
    css = next;
  }
  return checked.get(name);
}
// Tailwind 유틸리티가 아닌 이름은 검사하지 않는다.
// - Lucide가 svg에 붙이는 이름(lucide, lucide-search)
// - Recharts가 그래프 요소에 붙이는 이름(recharts-wrapper, recharts-responsive-container ...)
// - globals.css가 직접 정의한 전역 클래스(role-label, top-bar 등)
// - CSS 없이 상태만 전하는 표식(group, peer)
const globalClasses = new Set(
  [...readFileSync(join(appDirectory, "globals.css"), "utf8").matchAll(/\.([a-zA-Z][\w-]*)/g)].map(([, name]) => name),
);
const foreign = (name: string) =>
  name === "lucide" || name.startsWith("lucide-") || name.startsWith("recharts-") || globalClasses.has(name) || /^(?:group|peer)(?:\/|$)/.test(name);

afterEach(() => {
  const names = new Set<string>();
  for (const element of document.querySelectorAll("[class]")) {
    for (const name of element.classList) names.add(name);
  }
  cleanup();
  const dead = [...names].filter((name) => !foreign(name) && !makesCss(name));
  expect(dead, "CSS를 만들지 않는 클래스").toEqual([]);
});
