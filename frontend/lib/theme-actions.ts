"use server";

import { cookies, headers } from "next/headers";
import { isThemeChoice, themeCookieName, themeCookieOptions } from "./theme";

// 테마 쿠키를 쓰고 지우는 서버 액션이다. Set-Cookie는 이 응답이 보낸다(document.cookie를 쓰지 않는다).
// "light"와 "dark"는 1년짜리 쿠키로 저장하고, "system"은 쿠키를 지운다. 그 밖의 값은 아무것도 바꾸지 않는다.
// 쿠키를 바꾼 서버 액션은 Next가 현재 화면을 새로 그려 돌려주므로 루트 레이아웃의 <html data-theme>이 따라 바뀐다.
export async function setTheme(choice: string): Promise<void> {
  if (!isThemeChoice(choice)) return;
  const store = await cookies();
  if (choice === "system") {
    store.delete(themeCookieName);
    return;
  }
  const forwardedProto = (await headers()).get("x-forwarded-proto");
  store.set(themeCookieName, choice, themeCookieOptions({ production: process.env.NODE_ENV === "production", forwardedProto }));
}
