import type { BrowserContext, Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import { baseURL } from "./helpers/env";
import { orgBase } from "./helpers/ui";

// T17 라이트 테마(이슈 #43): 쿠키 theme을 서버가 쓰고 읽어 첫 응답부터 <html data-theme>이 정해진다.
// 색은 body의 배경(--bg-canvas)으로 확인한다. 라이트 canvas는 #f2f4f7, 다크 canvas는 #0a0d14다(tokens.css).
// 이 파일의 테스트는 로그인 없이 /login의 테마 아이콘 버튼으로 하고, 마지막 하나만 업무 화면의 사용자 메뉴를 쓴다.

const lightCanvas = "rgb(242, 244, 247)";
const darkCanvas = "rgb(10, 13, 20)";
const year = 365 * 24 * 60 * 60;

const canvas = (page: Page) => page.evaluate(() => getComputedStyle(document.body).backgroundColor);
const attribute = (page: Page) => page.evaluate(() => document.documentElement.getAttribute("data-theme"));
const themeCookie = async (context: BrowserContext) => (await context.cookies()).find((cookie) => cookie.name === "theme");

// 서버가 처음 보낸 HTML의 <html ...> 태그. 스크립트가 돌기 전이므로 브라우저의 첫 그림이 보는 값이다.
async function firstHtmlTag(page: Page, path = "/login", status = 200) {
  const response = await page.goto(path);
  expect(response?.status()).toBe(status);
  return (await response!.text()).match(/<html[^>]*>/)![0];
}

// 서버 액션의 POST 응답(Set-Cookie에 theme)을 기다리는 약속. 고르기 전에 만들고, 쿠키를 읽거나 이동하기 전에 기다린다.
function themeWritten(page: Page) {
  return page.waitForResponse(async (response) => response.request().method() === "POST" && /\btheme=/.test((await response.allHeaders())["set-cookie"] ?? ""));
}
const setCookieOf = async (written: ReturnType<typeof themeWritten>) => (await (await written).allHeaders())["set-cookie"];

// 테마 버튼 메뉴에서 고르고, 서버가 쿠키를 보낸 응답을 기다려 그 Set-Cookie 값을 돌려준다.
async function chooseTheme(page: Page, current: string, next: string) {
  const written = themeWritten(page);
  await page.getByRole("button", { name: `테마: ${current}` }).click();
  await page.getByRole("menuitemradio", { name: next }).click();
  return setCookieOf(written);
}

test.describe("라이트 테마와 쿠키 저장(T17)", () => {
  test("라이트를 고르면 새로고침 없이 바뀌고, 새로고침한 첫 응답 HTML에 이미 data-theme=light가 있다", async ({ page, context }) => {
    // 기기 설정이 다크여도(시스템 = 다크) 처음에는 속성이 없고 다크다.
    await page.emulateMedia({ colorScheme: "dark" });
    expect(await firstHtmlTag(page)).not.toContain("data-theme");
    expect(await canvas(page)).toBe(darkCanvas);

    // 서버 액션의 응답이 Set-Cookie를 보낸다(document.cookie를 쓰지 않는다): Max-Age 1년, Path=/, SameSite=Lax.
    const header = await chooseTheme(page, "시스템", "라이트");
    expect(header).toMatch(/\btheme=light\b/);
    expect(header).toMatch(new RegExp(`Max-Age=${year}`, "i"));
    expect(header).toMatch(/Path=\//i);
    expect(header).toMatch(/SameSite=lax/i);
    expect(header).not.toMatch(/\bSecure\b/i); // 로컬 Compose는 http다. 운영(HTTPS)에서만 Secure다(단위 테스트).

    // 전체 새로고침 없이 속성과 색이 바뀌고 메뉴의 라벨과 체크가 서버가 그린 값을 따른다.
    // 서버 액션이 끝나 새 화면이 들어온 뒤에도(낙관적 값이 아니라 서버가 그린 값으로) 같아야 한다.
    await page.waitForLoadState("networkidle");
    await expect(page.getByRole("button", { name: "테마: 라이트" })).toBeVisible();
    expect(await attribute(page)).toBe("light");
    expect(await canvas(page)).toBe(lightCanvas);
    await page.getByRole("button", { name: "테마: 라이트" }).click();
    await expect(page.getByRole("menuitemradio", { name: "라이트" })).toHaveAttribute("aria-checked", "true");
    await expect(page.getByRole("menuitemradio", { name: "시스템" })).toHaveAttribute("aria-checked", "false");
    await page.keyboard.press("Escape");

    const cookie = await themeCookie(context);
    expect(cookie).toMatchObject({ value: "light", path: "/", sameSite: "Lax", secure: false });
    expect(Math.abs(cookie!.expires - (Date.now() / 1000 + year))).toBeLessThan(24 * 60 * 60);

    // 새로고침: 서버가 처음 보낸 HTML에 속성이 이미 있고, 하이드레이션 뒤에도 같다.
    expect(await firstHtmlTag(page)).toContain('data-theme="light"');
    expect(await canvas(page)).toBe(lightCanvas);
    await expect(page.getByRole("button", { name: "테마: 라이트" })).toBeVisible();
  });

  test("첫 그림에 깜빡임이 없다: 스크립트를 끄고 쿠키만 보내도 첫 그림이 라이트다", async ({ browser }) => {
    const context = await browser.newContext({ javaScriptEnabled: false, colorScheme: "dark" });
    await context.addCookies([{ name: "theme", value: "light", url: baseURL }]);
    const page = await context.newPage();
    const response = await page.goto("/login");
    expect(await response!.text()).toMatch(/<html[^>]*data-theme="light"/);
    // JS가 없으므로 화면의 색은 서버가 보낸 HTML과 CSS만으로 정해진다.
    expect(await page.evaluate(() => getComputedStyle(document.body).backgroundColor)).toBe(lightCanvas);
    await context.close();
  });

  test("다크를 고르면 쿠키 dark를 쓰고, 기기 설정이 라이트여도 다크로 그린다", async ({ page, context }) => {
    await page.emulateMedia({ colorScheme: "light" });
    await firstHtmlTag(page);
    expect(await canvas(page)).toBe(lightCanvas);

    expect(await chooseTheme(page, "시스템", "다크")).toMatch(/\btheme=dark\b/);
    await expect(page.getByRole("button", { name: "테마: 다크" })).toBeVisible();
    expect((await themeCookie(context))?.value).toBe("dark");
    expect(await canvas(page)).toBe(darkCanvas);
    expect(await firstHtmlTag(page)).toContain('data-theme="dark"');
    expect(await canvas(page)).toBe(darkCanvas);
  });

  test("시스템을 고르면 쿠키를 지우고 속성이 빠지며 기기 설정을 따른다", async ({ page, context }) => {
    await context.addCookies([{ name: "theme", value: "light", url: baseURL }]);
    await page.emulateMedia({ colorScheme: "dark" });
    expect(await firstHtmlTag(page)).toContain('data-theme="light"');

    const header = await chooseTheme(page, "라이트", "시스템");
    expect(header).toMatch(/\btheme=;/);
    expect(header).toMatch(/Max-Age=0|Expires=Thu, 01 Jan 1970/i);
    await expect(page.getByRole("button", { name: "테마: 시스템" })).toBeVisible();

    expect(await attribute(page)).toBeNull();
    expect(await themeCookie(context)).toBeUndefined();
    expect(await canvas(page)).toBe(darkCanvas);
    expect(await firstHtmlTag(page)).not.toContain("data-theme");
    expect(await canvas(page)).toBe(darkCanvas);
  });

  test("쿠키가 없으면 기기의 밝은 설정(prefers-color-scheme: light)이 속성 없이 라이트 색을 만든다", async ({ page }) => {
    await page.emulateMedia({ colorScheme: "light" });
    expect(await firstHtmlTag(page)).not.toContain("data-theme");
    expect(await attribute(page)).toBeNull();
    expect(await canvas(page)).toBe(lightCanvas);
    // 기기 설정이 바뀌면 같은 페이지가 따라 바뀐다.
    await page.emulateMedia({ colorScheme: "dark" });
    expect(await canvas(page)).toBe(darkCanvas);
    // 브라우저 기본 컨트롤도 같은 쪽으로 그린다(color-scheme).
    expect(await page.evaluate(() => getComputedStyle(document.documentElement).colorScheme)).toBe("dark");
    await page.emulateMedia({ colorScheme: "light" });
    expect(await page.evaluate(() => getComputedStyle(document.documentElement).colorScheme)).toBe("light");
  });

  test("light와 dark 말고 다른 쿠키 값은 무시한다(속성 없음, 시스템)", async ({ page, context }) => {
    await page.emulateMedia({ colorScheme: "dark" });
    for (const value of ["blue", "Light", "system"]) {
      await context.addCookies([{ name: "theme", value, url: baseURL }]);
      expect(await firstHtmlTag(page), value).not.toContain("data-theme");
      expect(await canvas(page), value).toBe(darkCanvas);
      await expect(page.getByRole("button", { name: "테마: 시스템" }), value).toBeVisible();
    }
  });

  test("없는 주소(404 화면)에서도 테마 버튼이 서버 액션으로 쿠키를 쓰고 새로고침해도 남는다", async ({ page, context }) => {
    const response = await page.goto("/no-such-page");
    expect(response?.status()).toBe(404);
    expect(await attribute(page)).toBeNull();
    expect(await chooseTheme(page, "시스템", "라이트")).toMatch(/theme=light/);
    await expect.poll(() => attribute(page)).toBe("light");
    expect((await themeCookie(context))?.value).toBe("light");
    expect(await firstHtmlTag(page, "/no-such-page", 404)).toContain('data-theme="light"');
    expect(await canvas(page)).toBe(lightCanvas);
  });

  test("업무 화면의 사용자 메뉴도 같은 쿠키를 쓰고, 선택이 화면 이동 뒤에도 남는다", async ({ pageAs }) => {
    const page = await pageAs("admin");
    await page.emulateMedia({ colorScheme: "dark" });
    await page.goto(`${orgBase}/inventory`);
    const userMenu = page.locator("[data-slot='side-nav']").getByRole("button", { name: /^사용자 메뉴, / });
    const written = themeWritten(page);
    await userMenu.click();
    await page.getByRole("menuitemradio", { name: "라이트" }).click();
    expect(await setCookieOf(written)).toMatch(/\btheme=light\b/);
    await expect.poll(() => attribute(page)).toBe("light");
    expect(await canvas(page)).toBe(lightCanvas);

    await page.goto(`${orgBase}/orders`);
    expect(await attribute(page)).toBe("light");
    expect(await canvas(page)).toBe(lightCanvas);
    await userMenu.click();
    await expect(page.getByRole("menuitemradio", { name: "라이트" })).toHaveAttribute("aria-checked", "true");
    const cleared = themeWritten(page);
    await page.getByRole("menuitemradio", { name: "시스템" }).click();
    expect(await setCookieOf(cleared)).toMatch(/\btheme=;/);
    await expect.poll(() => attribute(page)).toBeNull();
  });
});
