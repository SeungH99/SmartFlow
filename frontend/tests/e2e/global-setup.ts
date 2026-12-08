import { request } from "@playwright/test";
import { ApiClient } from "./helpers/api";
import { baseURL } from "./helpers/env";

// 테스트를 시작하기 전에 스택과 시드 계정이 있는지 확인해, 없을 때 원인이 보이는 메시지로 멈춘다.
export default async function globalSetup(): Promise<void> {
  const probe = await request.newContext({ baseURL });
  try {
    const ready = await probe.get("/api/v1/health/ready/").catch(() => null);
    if (!ready?.ok()) {
      throw new Error(
        `${baseURL}의 스택이 준비되지 않았습니다. docker compose up --build --detach --wait 로 먼저 띄우세요.`,
      );
    }
  } finally {
    await probe.dispose();
  }
  try {
    await (await ApiClient.login("admin")).dispose();
  } catch (error) {
    throw new Error(
      "시드 계정(admin-a)으로 로그인하지 못했습니다. docker compose exec -T backend python manage.py seed_demo 를 실행했는지, " +
        `비밀번호(E2E_DEMO_PASSWORD 또는 .env의 DEMO_PASSWORD)가 맞는지 확인하세요. 원인: ${(error as Error).message}`,
    );
  }
}
