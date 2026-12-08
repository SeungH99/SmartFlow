import { cookies } from "next/headers";
import { apiFetch, type ApiResult } from "@/lib/api";

// A read the server component makes for a page's first rows (D20): the same API as the browser, with the person's session
// cookie passed on and the backend's internal address as the origin. The result is the plain ApiResult; the page decides
// what a failure looks like (the screen starts in its list error state, G16).
export async function serverRead(path: string): Promise<ApiResult> {
  const origin = process.env.BACKEND_INTERNAL_URL ?? "http://127.0.0.1:8000";
  const session = (await cookies()).get("sessionid");
  const cookie = session ? `sessionid=${encodeURIComponent(session.value)}` : undefined;
  return apiFetch(path, { origin, headers: cookie ? { Cookie: cookie } : undefined });
}
