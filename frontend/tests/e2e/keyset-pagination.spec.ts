import { expect, test } from "./fixtures";
import { desktopViewport, expectNoHorizontalScroll, mobileViewport, orgBase } from "./helpers/ui";

// 키셋(cursor) 페이지네이션(이슈 #41, Decisions 143): 표 아래 "총 n건" + [이전] · [다음].
//   다음과 이전이 쪽을 오가고, 새로고침하면 같은 쪽이 열리며, 오래된 cursor 주소는 오류 없이 첫 쪽으로 돌아가고, 390px도 같은 모양이다.
// 한 쪽은 50행이므로 초안 주문이 51건 이상 있어야 한다. 모자라면 API로 모자란 만큼만 만든다(이미 있으면 만들지 않는다).

const draftList = `${orgBase}/orders?status=DRAFT`;
const orderLinks = (page: import("@playwright/test").Page) => page.locator("[data-order-link]");

async function orderNos(page: import("@playwright/test").Page): Promise<string[]> {
  return orderLinks(page).evaluateAll((links) => links.map((link) => link.getAttribute("data-order-link") ?? ""));
}

async function cursorOf(page: import("@playwright/test").Page): Promise<string | null> {
  return new URL(page.url()).searchParams.get("cursor");
}

test("키셋: 다음과 이전이 쪽을 오가고, 새로고침해도 같은 쪽이고, 맨 앞과 맨 끝에서 버튼이 꺼진다", async ({ pageAs, apiAs }) => {
  const total = await (await apiAs("sales")).ensureDrafts(51);
  const page = await pageAs("sales");
  await page.setViewportSize(desktopViewport);
  await page.goto(draftList);

  const totalText = `총 ${total.toLocaleString("en-US")}건`;
  const previous = page.getByRole("button", { name: "이전 페이지" });
  const next = page.getByRole("button", { name: "다음 페이지" });
  await expect(page.getByText(totalText)).toBeVisible();
  await expect(previous).toHaveAttribute("aria-disabled", "true");
  await expect(next).not.toHaveAttribute("aria-disabled", "true");
  // 쪽 번호와 범위 문구는 없다: 페이지 이동 막대의 버튼은 둘뿐이다.
  await expect(page.getByRole("navigation", { name: "페이지" }).getByRole("button")).toHaveText(["이전", "다음"]);

  const first = await orderNos(page);
  expect(first).toHaveLength(50);
  expect(await cursorOf(page)).toBeNull();

  // 다음: 주소에 cursor가 생기고 다른 50행(중복 없음)이 나온다. 총 건수는 그대로다.
  await next.click();
  await expect(page).toHaveURL(/[?&]cursor=[A-Za-z0-9_-]+/);
  await expect(orderLinks(page).first()).not.toHaveAttribute("data-order-link", first[0]);
  await expect(previous).not.toHaveAttribute("aria-disabled", "true");
  await expect(page.getByText(totalText)).toBeVisible();
  const second = await orderNos(page);
  expect(second.length).toBeGreaterThan(0);
  expect(second.filter((no) => first.includes(no))).toEqual([]);
  const secondUrl = page.url();

  // 새로고침: 같은 주소가 같은 쪽을 연다(서버가 cursor로 읽는다).
  await page.reload();
  expect(page.url()).toBe(secondUrl);
  await expect(orderLinks(page).first()).toHaveAttribute("data-order-link", second[0]);
  expect(await orderNos(page)).toEqual(second);
  await expect(page.getByText(totalText)).toBeVisible();

  // 이전: 처음 쪽과 같은 50행이 같은 순서로 돌아오고, 맨 앞이라 [이전]이 다시 꺼진다.
  await page.getByRole("button", { name: "이전 페이지" }).click();
  await expect(orderLinks(page).first()).toHaveAttribute("data-order-link", first[0]);
  expect(await orderNos(page)).toEqual(first);
  await expect(page.getByRole("button", { name: "이전 페이지" })).toHaveAttribute("aria-disabled", "true");

  // 끝까지 다음을 누르면 [다음]이 꺼지고 [이전]은 켜져 있다(쪽 수만큼만 누른다).
  const seen = new Set(first);
  for (let step = 0; step < Math.ceil(total / 50); step += 1) {
    if ((await next.getAttribute("aria-disabled")) === "true") break;
    const before = (await orderNos(page))[0];
    await next.click();
    await expect(orderLinks(page).first()).not.toHaveAttribute("data-order-link", before);
    for (const no of await orderNos(page)) {
      expect(seen.has(no), `${no}가 두 쪽에 나온다`).toBe(false);
      seen.add(no);
    }
  }
  await expect(next).toHaveAttribute("aria-disabled", "true");
  await expect(previous).not.toHaveAttribute("aria-disabled", "true");
  expect(seen.size).toBe(total);
});

test("키셋: 필터를 바꾸면 cursor가 주소에서 빠지고 첫 쪽을 읽는다", async ({ pageAs, apiAs }) => {
  await (await apiAs("sales")).ensureDrafts(51);
  const page = await pageAs("sales");
  await page.setViewportSize(desktopViewport);
  await page.goto(draftList);
  await page.getByRole("button", { name: "다음 페이지" }).click();
  await expect(page).toHaveURL(/[?&]cursor=/);

  await page.getByRole("radio", { name: "전체" }).click();
  await expect(page).not.toHaveURL(/cursor=/);
  await expect(page.getByRole("button", { name: "이전 페이지" })).toHaveAttribute("aria-disabled", "true");
});

test("키셋: 읽을 수 없는 cursor가 주소에 있으면 오류 화면 없이 cursor를 뺀 주소의 첫 쪽이 열린다", async ({ pageAs, apiAs }) => {
  await (await apiAs("sales")).ensureDrafts(51);
  const page = await pageAs("sales");
  await page.setViewportSize(desktopViewport);
  for (const cursor of ["AAAA", "eyJsIjoib3JkZXJzIn0", "not-a-cursor_-"]) {
    await page.goto(`${draftList}&cursor=${cursor}`);
    // 서버가 400을 받아 cursor를 뺀 주소로 보낸다: 상태 필터는 남는다.
    await expect(page).toHaveURL(new RegExp(`${orgBase}/orders\\?status=DRAFT$`));
    await expect(page.getByText("주문 목록을 불러오지 못했습니다")).toHaveCount(0);
    await expect(orderLinks(page)).toHaveCount(50);
    await expect(page.getByRole("button", { name: "이전 페이지" })).toHaveAttribute("aria-disabled", "true");
  }
  // 페이지 번호(page)는 더 이상 쓰지 않는다: 주소에 남아 있어도 첫 쪽이다.
  await page.goto(`${draftList}&page=3`);
  await expect(orderLinks(page)).toHaveCount(50);
  await expect(page.getByRole("button", { name: "이전 페이지" })).toHaveAttribute("aria-disabled", "true");
});

test("키셋: 390px에서도 총 건수와 이전, 다음이 같은 모양이고 버튼은 44px 이상이다", async ({ pageAs, apiAs }) => {
  const total = await (await apiAs("sales")).ensureDrafts(51);
  const page = await pageAs("sales");
  await page.setViewportSize(mobileViewport);
  await page.goto(draftList);
  await expect(page.getByText(`총 ${total.toLocaleString("en-US")}건`)).toBeVisible();
  const nav = page.getByRole("navigation", { name: "페이지" });
  await expect(nav.getByRole("button")).toHaveText(["이전", "다음"]);
  for (const name of ["이전 페이지", "다음 페이지"]) {
    const box = await nav.getByRole("button", { name }).boundingBox();
    expect(box?.height ?? 0, `${name} 높이`).toBeGreaterThanOrEqual(44);
    expect(box?.width ?? 0, `${name} 너비`).toBeGreaterThanOrEqual(44);
  }
  await nav.getByRole("button", { name: "다음 페이지" }).click();
  await expect(page).toHaveURL(/[?&]cursor=/);
  await expect(nav.getByRole("button", { name: "이전 페이지" })).not.toHaveAttribute("aria-disabled", "true");
  await expectNoHorizontalScroll(page);
});
