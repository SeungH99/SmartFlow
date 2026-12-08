import { beforeEach, describe, expect, test, vi } from "vitest";

const next = vi.hoisted(() => ({
  cookies: vi.fn(),
  redirect: vi.fn((path: string) => {
    throw new Error(`redirect:${path}`);
  }),
  notFound: vi.fn(() => {
    throw new Error("not-found");
  }),
}));
vi.mock("next/headers", () => ({ cookies: next.cookies }));
vi.mock("next/navigation", () => ({ redirect: next.redirect, notFound: next.notFound }));
const auth = vi.hoisted(() => ({ readSession: vi.fn() }));
vi.mock("@/lib/auth", () => auth);

import { getWorkspaceMembership } from "./server-session";

const organizations = [
  { id: "org-1", name: "한빛리빙(가상)", role: "WAREHOUSE" },
  { id: "org-2", name: "누리생활상사(가상)", role: "SALES" },
];

beforeEach(() => {
  next.cookies.mockReset().mockResolvedValue({ get: () => ({ value: "abc" }) });
  next.redirect.mockClear();
  next.notFound.mockClear();
  auth.readSession.mockReset();
});

describe("getWorkspaceMembership(레이아웃이 쓴다)", () => {
  test("쿠키를 넘겨 세션을 읽고 소속과 사용자 이름을 돌려준다", async () => {
    auth.readSession.mockResolvedValue({ status: "active", userId: "u-1", displayName: "박도윤", organizations });
    const membership = await getWorkspaceMembership("org-1");
    expect(auth.readSession).toHaveBeenCalledWith(expect.objectContaining({ cookie: "sessionid=abc" }));
    expect(membership).toEqual({ organization: organizations[0], canSwitch: true, userId: "u-1", displayName: "박도윤" });
  });

  test("소속이 하나면 조직 전환이 없다", async () => {
    auth.readSession.mockResolvedValue({ status: "active", userId: "u-1", displayName: "박도윤", organizations: [organizations[0]] });
    expect((await getWorkspaceMembership("org-1"))?.canSwitch).toBe(false);
  });

  test("현재 조직의 소속이 아니면 404다", async () => {
    auth.readSession.mockResolvedValue({ status: "active", userId: "u-1", displayName: "박도윤", organizations });
    await expect(getWorkspaceMembership("org-9")).rejects.toThrow("not-found");
  });

  test("세션이 없으면 로그인으로 보낸다", async () => {
    auth.readSession.mockResolvedValue({ status: "signed-out" });
    await expect(getWorkspaceMembership("org-1")).rejects.toThrow("redirect:/login");
  });

  test("세션을 읽지 못하면 null이다(셸 없이 다시 불러오기 화면)", async () => {
    auth.readSession.mockResolvedValue({ status: "unavailable" });
    expect(await getWorkspaceMembership("org-1")).toBeNull();
  });
});
