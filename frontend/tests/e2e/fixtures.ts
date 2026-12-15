import { test as base, expect, type BrowserContext, type Page } from "@playwright/test";
import { ApiClient, drainProduct, type Product } from "./helpers/api";
import type { Role } from "./helpers/env";
import { loginViaUi } from "./helpers/ui";

// 모든 E2E 파일이 가져다 쓰는 테스트 객체. 세 가지를 제공한다.
//
//   apiAs(role)           역할 계정으로 로그인한 API 클라이언트(테스트가 끝나면 닫는다).
//   pageAs(role, {via})   역할 계정으로 로그인한 새 브라우저 컨텍스트의 페이지. 역할마다 쿠키가 따로다.
//                         via "api"(기본)는 API로 로그인한 세션을 넘겨 빠르고, "ui"는 로그인 화면을 거친다.
//   idleProducts(n)       실재고와 예약이 모두 0인 상품 n개. 테스트가 끝나면 남은 재고와 예약을 비운다.
//   cspGuard(자동)        모든 테스트에 걸린다. 테스트가 연 어느 페이지에서든 CSP 위반이 콘솔에 찍히거나 securitypolicyviolation
//                         이벤트가 오면 그 테스트를 실패시킨다(frontend/proxy.ts의 nonce CSP가 화면을 막지 않는지 보는 감시).
//
// 테스트끼리 순서나 시각에 기대지 않는다. 각 테스트가 idleProducts로 자기 상품을 받아 쓰고 0으로 돌려놓는다.
// 설정에서 workers를 1로 두므로 같은 상품을 두 테스트가 동시에 잡지 않는다.

type Fixtures = {
  apiAs: (role: Role) => Promise<ApiClient>;
  pageAs: (role: Role, options?: { via?: "api" | "ui" }) => Promise<Page>;
  idleProducts: (count: number) => Promise<Product[]>;
  cspGuard: void;
};

// 컨텍스트의 모든 페이지에서 CSP 위반을 모은다. 브라우저는 위반을 콘솔 오류("Refused to ... Content Security Policy ...")로 찍고,
// 초기화 스크립트는 securitypolicyviolation 이벤트도 같은 콘솔로 보낸다. 초기화 스크립트는 CSP의 제한을 받지 않는다.
const cspMessage = /Content Security Policy|securitypolicyviolation/i;
const watched = new WeakSet<BrowserContext>();

async function watchCsp(context: BrowserContext, violations: string[]): Promise<void> {
  if (watched.has(context)) return;
  watched.add(context);
  context.on("console", (message) => {
    if (cspMessage.test(message.text())) violations.push(`${message.location().url || "(페이지)"} ${message.text()}`);
  });
  await context.addInitScript(() => {
    document.addEventListener("securitypolicyviolation", (event) => {
      console.error(`securitypolicyviolation: ${event.violatedDirective} ${event.blockedURI}`);
    });
  });
}

export const test = base.extend<Fixtures>({
  // 기본 컨텍스트(page 픽스처)와 browser.newContext로 직접 연 컨텍스트, pageAs가 만든 컨텍스트를 모두 감시한다.
  cspGuard: [async ({ browser, context }, use) => {
    const violations: string[] = [];
    await watchCsp(context, violations);
    const newContext = browser.newContext.bind(browser);
    browser.newContext = async (options) => {
      const created = await newContext(options);
      await watchCsp(created, violations);
      return created;
    };
    try {
      await use();
    } finally {
      browser.newContext = newContext;
    }
    expect(violations, "CSP 위반이 있다. proxy.ts의 정책이 이 화면의 스크립트나 스타일을 막았다").toEqual([]);
  }, { auto: true }],

  apiAs: async ({}, use) => {
    const clients = new Map<Role, ApiClient>();
    await use(async (role) => {
      let client = clients.get(role);
      if (!client) {
        client = await ApiClient.login(role);
        clients.set(role, client);
      }
      return client;
    });
    await Promise.all([...clients.values()].map((client) => client.dispose()));
  },

  pageAs: async ({ browser, apiAs }, use) => {
    const contexts: { close: () => Promise<void> }[] = [];
    await use(async (role, options) => {
      const via = options?.via ?? "api";
      const context = await browser.newContext(
        via === "api" ? { storageState: await (await apiAs(role)).storageState() } : {},
      );
      contexts.push(context);
      const page = await context.newPage();
      if (via === "ui") await loginViaUi(page, role);
      return page;
    });
    await Promise.all(contexts.map((context) => context.close()));
  },

  idleProducts: async ({ apiAs }, use) => {
    const claimed: Product[] = [];
    await use(async (count) => {
      const products = await (await apiAs("warehouse")).idleProducts(count);
      claimed.push(...products);
      return products;
    });
    // 뒷정리: 테스트가 실패해 재고나 예약이 남았으면 비운다. 정상 종료면 읽기 몇 번뿐이다.
    if (claimed.length > 0) {
      const clients = { sales: await apiAs("sales"), warehouse: await apiAs("warehouse") };
      // 한 상품의 뒷정리가 실패해도 나머지는 계속 비우고, 오류는 모아서 한꺼번에 던진다.
      const errors: unknown[] = [];
      for (const product of claimed) {
        try {
          await drainProduct(clients, product.id);
        } catch (error) {
          errors.push(error);
        }
      }
      if (errors.length > 0) throw new AggregateError(errors, `상품 ${errors.length}개의 뒷정리에 실패했습니다.`);
    }
  },
});

export { expect };
