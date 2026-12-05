import type { ComponentProps, MouseEvent, ReactNode } from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { Slot } from "radix-ui";
import { cn } from "@/lib/utils";
import { Spinner } from "./spinner";

// DESIGN Button: 높이 36px(터치 44px), 좌우 14px, button 14/20/500, radius-md.
// 테두리는 네 변형 모두 1px이다. 색만 바뀌므로 상태가 바뀌어도 크기가 흔들리지 않는다.
const buttonVariants = cva(
  [
    "inline-flex min-h-9 shrink-0 items-center justify-center gap-2 rounded-md border px-3.5",
    "cursor-pointer text-button whitespace-nowrap no-underline transition-colors focus-visible:focus-ring",
    "pointer-coarse:min-h-11 max-md:min-h-11",
    "disabled:cursor-not-allowed disabled:border-hairline disabled:bg-surface-1 disabled:text-disabled",
    "aria-busy:cursor-progress",
  ],
  {
    variants: {
      variant: {
        primary:
          "border-transparent bg-accent text-on-accent hover:bg-accent-hover hover:text-on-accent active:bg-accent-active aria-busy:bg-accent-active",
        secondary:
          "border-control bg-surface-2 text-default hover:border-control-hover hover:bg-surface-3 hover:text-default active:bg-surface-1 aria-busy:border-control aria-busy:bg-surface-2 aria-busy:text-muted",
        ghost:
          "border-transparent bg-transparent text-default hover:bg-surface-2 hover:text-default active:bg-surface-3 aria-busy:border-control aria-busy:bg-surface-2 aria-busy:text-muted",
        danger:
          "border-transparent bg-danger-solid text-on-accent hover:bg-danger-solid-hover hover:text-on-accent active:bg-danger-solid-active aria-busy:bg-danger-solid-active",
      },
      size: {
        default: "",
        // 아이콘만 있는 버튼. aria-label을 꼭 붙인다.
        icon: "w-9 px-0 pointer-coarse:w-11 max-md:w-11",
      },
    },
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
