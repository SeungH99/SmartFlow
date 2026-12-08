import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, test, vi } from "vitest";

const jar = vi.hoisted(() => ({ value: undefined as string | undefined }));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: (name: string) => (name === "theme" && jar.value !== undefined ? { name, value: jar.value } : undefined) }),
}));
vi.mock("./fonts", () => ({
  familjenGrotesk: { variable: "font-a" }, ibmPlexMono: { variable: "font-b" }, pretendard: { variable: "font-c" },
}));
vi.mock("./globals.css", () => ({}));
vi.mock("@/lib/theme-actions", () => ({ setTheme: vi.fn() }));

import RootLayout from "./layout";

// 서버가 그리는 첫 HTML이다. 브라우저는 이 문자열의 <html> 태그를 읽고 첫 그림부터 테마 색을 쓴다(인라인 스크립트 없음).
async function firstHtml() {
  return renderToStaticMarkup(await RootLayout({ children: <p>본문</p> }));
}
const htmlTag = (markup: string) => markup.match(/<html[^>]*>/)![0];

beforeEach(() => {
  jar.value = undefined;
});

describe("루트 레이아웃의 data-theme", () => {
  test.each(["light", "dark"])("쿠키 theme=%s이면 <html data-theme>이 처음부터 그 값이다", async (value) => {
    jar.value = value;
    expect(htmlTag(await firstHtml())).toContain(`data-theme="${value}"`);
  });

  test.each([undefined, "", "system", "Light", "blue"])("쿠키가 %j이면 속성이 없다(시스템, 기기 설정을 따른다)", async (value) => {
    jar.value = value;
    expect(htmlTag(await firstHtml())).not.toContain("data-theme");
  });

  test("lang과 글꼴 변수는 그대로이고 인라인 스크립트가 없다", async () => {
    jar.value = "light";
    const markup = await firstHtml();
    expect(htmlTag(markup)).toContain('lang="ko"');
    expect(htmlTag(markup)).toContain("font-a font-b font-c");
    expect(markup).not.toContain("<script");
    expect(markup).toContain("본문");
  });
});
