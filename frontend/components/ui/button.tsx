import type { ComponentProps, MouseEvent, ReactNode } from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { Slot } from "radix-ui";
import { cn } from "@/lib/utils";
import { Spinner } from "./spinner";

// DESIGN Button: 알약(rounded-btn), 높이 36px(터치 44px), 좌우 16px, button 14/20/500, 아이콘 16px, 간격 8px.
// 테두리는 1px 투명이다. 변형마다 색을 칠하지 않으므로 면의 밝기만 바뀌고 크기는 흔들리지 않는다.
// 움직임(press-motion)은 정밀 포인터에서만, 비활성과 제출 중과 글자 있는 ghost에는 없다(DESIGN Button).
// press-motion은 모든 포인터에서 색을 전환하고(터치 포함), 정밀 포인터에서만 transform을 그 목록에 더한다.
// transition-colors와 함께 쓰면 CSS에서 뒤에 오는 transition-colors가 이겨 transform이 전환되지 않으므로,
// 움직이는 버튼에는 transition-colors를 붙이지 않는다.
const buttonVariants = cva(
  [
    "inline-flex min-h-9 shrink-0 items-center justify-center gap-2 rounded-btn border border-transparent px-4",
    "cursor-pointer text-button whitespace-nowrap no-underline focus-visible:focus-ring",
    "pointer-coarse:min-h-11 max-md:min-h-11",
    "disabled:cursor-not-allowed disabled:bg-surface-2 disabled:text-disabled",
    "aria-busy:cursor-progress",
  ],
  {
    variants: {
      variant: {
        primary:
          "press-motion bg-accent text-on-accent hover:bg-accent-hover hover:text-on-accent active:bg-accent-active aria-busy:bg-accent-active aria-busy:text-on-accent",
        // tonal 버튼이다. 테두리 없이 면의 밝기로 보인다(V4, Decisions 77).
        secondary:
          "press-motion bg-surface-3 text-strong hover:bg-surface-4 hover:text-strong active:bg-surface-2 aria-busy:bg-surface-3 aria-busy:text-muted",
        // 라벨이 있으면 밑줄 있는 글자 버튼(면 없음, 움직임 없음), 아이콘만 있으면 compoundVariants가 둥근 조용한 버튼으로 바꾼다.
        // 밑줄 색은 border 역할(border-control)을 decoration-*에 쓸 수 없어 text 역할의 decoration-subtle이다.
        ghost:
          "bg-transparent px-2 text-default underline decoration-1 decoration-subtle underline-offset-4 hover:text-strong hover:decoration-current disabled:bg-transparent disabled:decoration-transparent aria-busy:bg-surface-3 aria-busy:text-muted",
        danger:
          "press-motion bg-danger-solid text-on-accent hover:bg-danger-solid-hover hover:text-on-accent active:bg-danger-solid-active aria-busy:bg-danger-solid-active aria-busy:text-on-accent",
      },
      size: {
        default: "",
        // 작은 버튼: 좌우 12px(ghost는 8px 그대로). 높이는 같다.
        sm: "px-3",
        // 아이콘만 있는 버튼. aria-label을 꼭 붙인다.
        icon: "w-9 px-0 pointer-coarse:w-11 max-md:w-11",
      },
    },
    compoundVariants: [
      { variant: "ghost", size: "sm", class: "px-2" },
      // 움직이지 않는 글자 버튼은 색만 전환한다.
      { variant: "ghost", size: ["default", "sm"], class: "transition-colors" },
      {
        variant: "ghost",
        size: "icon",
        class: "press-motion no-underline hover:bg-surface-2 active:bg-surface-3 px-0",
      },
    ],
    defaultVariants: { variant: "secondary", size: "default" },
  },
);

type ButtonProps = ComponentProps<"button"> &
  VariantProps<typeof buttonVariants> & {
    // 자식 요소(링크 등)를 버튼 모양으로 그린다. loading은 함께 쓰지 않는다.
    asChild?: boolean;
    // 제출 중. disabled와 달리 포커스가 남고, 같은 동작을 다시 누르지 못하게 막는다.
    loading?: boolean;
    // 제출 중에 보일 라벨("저장 중"). 주면 평소 라벨과 같은 칸에 겹쳐 두어, 라벨이 바뀌어도 버튼 폭이 그대로다.
    loadingLabel?: ReactNode;
  };

const labelCell = "col-start-1 row-start-1 inline-flex items-center justify-center gap-2";

function block(event: MouseEvent) {
  event.preventDefault();
}

// primary는 화면당 하나, danger는 입력 폐기에만 쓴다. 그래서 기본값은 secondary다.
// type을 주지 않으면 button이다. 기본 변형이 보조 동작이라, 폼 안에서 제출 버튼이 되지 않게 한다.
function Button({ className, variant, size, type, asChild = false, loading = false, loadingLabel, onClick, children, ...props }: ButtonProps) {
  const Comp = asChild ? Slot.Root : "button";
  return (
    <Comp
      data-slot="button"
      type={asChild ? type : (type ?? "button")}
      aria-busy={loading || undefined}
      aria-disabled={loading || undefined}
      onClick={loading ? block : onClick}
      className={cn(buttonVariants({ variant, size }), className)}
      {...props}
    >
      {asChild ? children : loadingLabel === undefined ? (
        <>
          {loading && <Spinner />}
          {children}
        </>
      ) : (
        <span className="grid">
          <span data-slot="button-label" aria-hidden={loading || undefined} className={cn(labelCell, loading && "invisible")}>
            {children}
          </span>
          <span data-slot="button-label" aria-hidden={!loading || undefined} className={cn(labelCell, !loading && "invisible")}>
            <Spinner />
            {loadingLabel}
          </span>
        </span>
      )}
    </Comp>
  );
}

export { Button, buttonVariants };
