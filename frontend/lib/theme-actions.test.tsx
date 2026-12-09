import { beforeEach, describe, expect, test, vi } from "vitest";

const store = vi.hoisted(() => ({ set: vi.fn(), delete: vi.fn() }));
const incoming = vi.hoisted(() => ({ forwardedProto: null as string | null }));
vi.mock("next/headers", () => ({
  cookies: async () => store,
  headers: async () => new Headers(incoming.forwardedProto ? { "x-forwarded-proto": incoming.forwardedProto } : {}),
}));

import { setTheme } from "./theme-actions";

beforeEach(() => {
  store.set.mockReset();
  store.delete.mockReset();
  incoming.forwardedProto = null;
  vi.unstubAllEnvs();
});

describe("setTheme", () => {
  test.each(["light", "dark"])("%s는 theme 쿠키를 Max-Age 1년, Path=/, SameSite=Lax로 쓴다", async (choice) => {
    await setTheme(choice);
    expect(store.set).toHaveBeenCalledExactlyOnceWith("theme", choice, {
      maxAge: 31_536_000, path: "/", sameSite: "lax", httpOnly: true, secure: false,
    });
    expect(store.delete).not.toHaveBeenCalled();
  });

  test("시스템은 쿠키를 지운다", async () => {
    await setTheme("system");
    expect(store.delete).toHaveBeenCalledExactlyOnceWith("theme");
    expect(store.set).not.toHaveBeenCalled();
  });

  test("light, dark, system이 아닌 값은 아무것도 바꾸지 않는다", async () => {
    for (const other of ["", "blue", "LIGHT", "light; Path=/", "__proto__"]) await setTheme(other);
    expect(store.set).not.toHaveBeenCalled();
    expect(store.delete).not.toHaveBeenCalled();
  });

  test("운영에서 HTTPS 요청이면 Secure를 붙이고, http로 연 로컬 스택에서는 붙이지 않는다", async () => {
    vi.stubEnv("NODE_ENV", "production");
    incoming.forwardedProto = "https";
    await setTheme("light");
    expect(store.set.mock.calls[0][2]).toMatchObject({ secure: true });

    incoming.forwardedProto = "http";
    await setTheme("dark");
    expect(store.set.mock.calls[1][2]).toMatchObject({ secure: false });
  });
});
