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

const active = { status: "active", userId: "u-1", displayName: "박도윤", mustChangePassword: false, inactiveOrganizationIds: [] as string[] };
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
    auth.readSession.mockResolvedValue({ ...active, organizations });
    const membership = await getWorkspaceMembership("org-1");
    expect(auth.readSession).toHaveBeenCalledWith(expect.objectContaining({ cookie: "sessionid=abc" }));
    expect(membership).toEqual({ organization: organizations[0], canSwitch: true, userId: "u-1", displayName: "박도윤" });
  });

  test("소속이 하나면 조직 전환이 없다", async () => {
    auth.readSession.mockResolvedValue({ ...active, organizations: [organizations[0]] });
    expect((await getWorkspaceMembership("org-1"))?.canSwitch).toBe(false);
  });

  test("현재 조직의 소속이 아니면 404다", async () => {
    auth.readSession.mockResolvedValue({ ...active, organizations });
    await expect(getWorkspaceMembership("org-9")).rejects.toThrow("not-found");
  });

  test("소속이 비활성인 조직은 404가 아니다: null이고 레이아웃이 「이 조직에 접근할 수 없습니다」를 그린다(D4)", async () => {
    auth.readSession.mockResolvedValue({ ...active, organizations: [organizations[1]], inactiveOrganizationIds: ["org-1"] });
    expect(await getWorkspaceMembership("org-1")).toBeNull();
    expect(next.notFound).not.toHaveBeenCalled();
    // 그 사용자가 소속인 다른 조직은 그대로 열린다.
    expect((await getWorkspaceMembership("org-2"))?.organization).toEqual(organizations[1]);
  });

  test("임시 비밀번호 사용자는 어느 조직 주소든 비밀번호 변경 화면으로 보낸다(D7)", async () => {
    auth.readSession.mockResolvedValue({ ...active, organizations, mustChangePassword: true });
    await expect(getWorkspaceMembership("org-1")).rejects.toThrow("redirect:/password");
    await expect(getWorkspaceMembership("org-9")).rejects.toThrow("redirect:/password");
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
