"use client";

import { useCallback, useLayoutEffect, useRef, type ComponentProps } from "react";
import { ToggleGroup as ToggleGroupPrimitive } from "radix-ui";
import { cn } from "@/lib/utils";

// DESIGN FilterBar: 세그먼트는 Radix ToggleGroup type="single"이다. 묶음 전체가 Tab 한 번이고 화살표로 이동한다.
// 선택 상태의 role과 aria 값은 Radix가 붙인다(항목은 role="radio", aria-checked).
// 선택된 항목을 다시 누르면 Radix는 값을 ""로 바꾼다. "전체"가 있는 필터는 onValueChange에서 빈 값을 무시한다.
//
// 모양(Decisions 77, 80, 91, 97, 98): 트랙은 bg-surface-2 알약이고 선택된 칸은 ink 알약(bg-inverse + text-on-inverse)이다.
// 다른 칸을 고르면 알약이 새 칸으로 dur-control, ease-move로 미끄러진다. 라벨 색은 전환하지 않는다.
// 그래서 칸마다 선택된 모습의 라벨(ink 층)을 한 층 더 그리고, 알약 모양으로 잘라 그 영역만 보인다.
// 알약의 자리는 root의 --seg-x, --seg-w(등록한 길이 속성이라 transition이 된다)이고 칸의 자리는 칸의 --item-x다.
// 자리는 JS가 잰다. 이 속성들은 globals.css의 segment-track, segment-ink가 읽는다.
// reduced-motion에서는 dur-control이 0ms라 알약이 즉시 옮겨 간다.
const itemSlot = "[data-slot='toggle-group-item']";

// 알약의 자리를 칸의 실제 위치에서 읽어 CSS 변수로 넘긴다. 처음 그릴 때와 크기가 바뀔 때는 transition 없이 놓는다.
function placeInk(root: HTMLElement, animate: boolean) {
  if (!animate) root.setAttribute("data-instant", "");
  let selected: HTMLElement | null = null;
  for (const item of root.querySelectorAll<HTMLElement>(itemSlot)) {
    item.style.setProperty("--item-x", `${item.offsetLeft}px`);
    if (item.getAttribute("data-state") === "on") selected = item;
  }
  // 선택이 없으면 폭만 0으로 접는다. 위치는 그대로 둬서 다음 선택이 그 자리에서 펼쳐진다.
  if (selected) root.style.setProperty("--seg-x", `${selected.offsetLeft}px`);
  root.style.setProperty("--seg-w", selected ? `${selected.offsetWidth}px` : "0px");
  root.setAttribute("data-ready", "");
  if (!animate) {
    // 바뀐 값을 transition 없이 확정한 뒤 transition을 되살린다.
    void root.offsetWidth;
    root.removeAttribute("data-instant");
  }
}

function ToggleGroup({ className, ref, ...props }: ComponentProps<typeof ToggleGroupPrimitive.Root>) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const setRef = useCallback(
    (node: HTMLDivElement | null) => {
      rootRef.current = node;
      if (typeof ref === "function") ref(node);
      else if (ref) ref.current = node;
    },
    [ref],
  );

  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    placeInk(root, false);
    // 선택(data-state)이 바뀌거나 칸이 늘고 줄면 새 자리로 미끄러진다.
    const mutations = new MutationObserver(() => placeInk(root, true));
    mutations.observe(root, { attributes: true, attributeFilter: ["data-state"], childList: true, subtree: true });
    // 폭이 바뀌면(768px 경계, 서체 로드) 칸의 자리가 달라진다. 이때는 미끄러지지 않고 바로 놓는다.
    const sizes = new ResizeObserver(() => placeInk(root, false));
    sizes.observe(root);
    return () => {
      mutations.disconnect();
      sizes.disconnect();
    };
  }, []);

  return (
    <ToggleGroupPrimitive.Root
      ref={setRef}
      data-slot="toggle-group"
      className={cn(
        // 트랙: 알약, 안쪽 간격 2px(segment-track), 테두리 1px border-hairline, 면 bg-surface-2.
        // 포커스 링이 트랙 밖으로 조금 나오므로 overflow를 자르지 않는다(Decisions 97).
        "group/segment segment-track inline-flex rounded-btn border border-hairline bg-surface-2",
        // 768px 미만(Decisions 80): 묶음이 전체 폭이고 칸이 폭을 똑같이 나눈다.
        "max-md:flex max-md:w-full",
        className,
      )}
      {...props}
    />
  );
}

// 칸의 라벨은 두 번 그려진다(원래 라벨과 ink 층의 복사본). 그래서 children은 글자와 숫자만 받는다.
// 요소를 받으면 id, ref, 이벤트 핸들러, 상태가 복사본에도 중복된다. asChild도 같은 이유로 막는다(자식 하나를 칸으로 바꾸는 방식이라
// ink 층을 넣을 자리가 없다). 아이콘이 필요하면 이 컴포넌트에 prop을 더해 안에서 같은 모양을 두 번 그린다.
type ToggleGroupItemProps = Omit<ComponentProps<typeof ToggleGroupPrimitive.Item>, "asChild" | "children"> & {
  children: string | number;
};

function ToggleGroupItem({ className, children, ...props }: ToggleGroupItemProps) {
  return (
    <ToggleGroupPrimitive.Item
      data-slot="toggle-group-item"
      className={cn(
        "group/item relative inline-flex min-h-7.5 cursor-pointer items-center justify-center rounded-btn bg-transparent px-3 text-label whitespace-nowrap text-muted",
        "transition-colors",
        // 선택되지 않은 칸의 hover. 선택된 칸은 ink 층이 덮는다.
        "enabled:data-[state=off]:hover:bg-surface-3 enabled:data-[state=off]:hover:text-strong",
        "focus-visible:focus-ring",
        // JS가 자리를 재기 전(서버 HTML, 하이드레이션 전)에는 ink 층이 비어 있어 선택된 칸을 면으로 보인다.
        "group-not-data-ready/segment:data-[state=on]:bg-inverse group-not-data-ready/segment:data-[state=on]:text-on-inverse",
        "disabled:cursor-not-allowed disabled:text-disabled",
        "pointer-coarse:min-h-9.5 max-md:min-h-9.5 max-md:flex-1 max-md:px-2",
        className,
      )}
      {...props}
    >
      {children}
      {/* 선택된 모습의 라벨. 알약 영역만 보이고(segment-ink), 보조 기술은 읽지 않는다. */}
      <span
        aria-hidden="true"
        data-slot="toggle-group-item-ink"
        className="segment-ink pointer-events-none absolute inset-0 inline-flex items-center justify-center rounded-btn bg-inverse text-on-inverse group-disabled/item:bg-surface-3 group-disabled/item:text-disabled"
      >
        {children}
      </span>
    </ToggleGroupPrimitive.Item>
  );
}

export { ToggleGroup, ToggleGroupItem };
