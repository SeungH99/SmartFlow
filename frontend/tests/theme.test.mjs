import assert from "node:assert/strict";
import { test } from "node:test";
import {
  choiceFromCookie, isThemeChoice, themeChoices, themeCookieMaxAge, themeCookieName, themeCookieOptions, themeFromCookie,
} from "../lib/theme.ts";

// 테마 쿠키 값 규칙(open-items T17 R2): light와 dark만 인정하고, 없거나 다른 값은 속성 없음(시스템)이다.

test("쿠키 값별 data-theme: light, dark는 그대로, 없음과 다른 값은 속성 없음", () => {
  assert.equal(themeFromCookie("light"), "light");
  assert.equal(themeFromCookie("dark"), "dark");
  assert.equal(themeFromCookie(undefined), undefined);
  for (const other of ["", "system", "Light", "DARK", "light ", "blue", "0", "undefined"]) {
    assert.equal(themeFromCookie(other), undefined, JSON.stringify(other));
  }
});

test("메뉴에 보이는 선택은 쿠키 값에서 시스템, 다크, 라이트로 구해진다", () => {
  assert.equal(choiceFromCookie("light"), "light");
  assert.equal(choiceFromCookie("dark"), "dark");
  assert.equal(choiceFromCookie(undefined), "system");
  assert.equal(choiceFromCookie("system"), "system");
  assert.equal(choiceFromCookie("blue"), "system");
  assert.deepEqual(themeChoices.map(({ value, label }) => [value, label]), [["system", "시스템"], ["dark", "다크"], ["light", "라이트"]]);
  assert.equal(isThemeChoice("light") && isThemeChoice("dark") && isThemeChoice("system"), true);
  assert.equal(isThemeChoice("blue") || isThemeChoice(undefined) || isThemeChoice(1), false);
});

test("쿠키 이름은 theme이고 수명은 1년(31536000초)이다", () => {
  assert.equal(themeCookieName, "theme");
  assert.equal(themeCookieMaxAge, 31_536_000);
});

test("쿠키 속성: Max-Age 1년, Path=/, SameSite=Lax, 운영(HTTPS)에서만 Secure", () => {
  const base = { maxAge: 31_536_000, path: "/", sameSite: "lax", httpOnly: true };
  assert.deepEqual(themeCookieOptions({ production: false, forwardedProto: null }), { ...base, secure: false });
  assert.deepEqual(themeCookieOptions({ production: true, forwardedProto: "https" }), { ...base, secure: true });
  // 헤더가 없으면(게이트웨이를 거치지 않은 직접 접속) 운영에서는 Secure다.
  assert.equal(themeCookieOptions({ production: true, forwardedProto: null }).secure, true);
  // 로컬 Compose: NODE_ENV=production이지만 게이트웨이가 http로 열렸다고 알린다. Secure를 붙이면 브라우저가 쿠키를 버린다.
  assert.equal(themeCookieOptions({ production: true, forwardedProto: "http" }).secure, false);
  assert.equal(themeCookieOptions({ production: true, forwardedProto: "HTTP, https" }).secure, false);
  assert.equal(themeCookieOptions({ production: false, forwardedProto: "https" }).secure, false);
});
