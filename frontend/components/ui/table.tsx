import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";

// DESIGN DataTable: 가로 스크롤 래퍼는 tabindex="0", role="region", aria-label을 가져서 키보드로 스크롤할 수 있고
// 포커스 링이 보인다. 그래서 label은 필수다.
// 머리글 고정(sticky)의 기준은 이 래퍼다. overflow-x만 주어도 브라우저가 세로를 auto로 바꾸기 때문이다.
// 그래서 래퍼가 세로로도 스크롤해야 머리글이 남는다. 화면이 className으로 래퍼의 높이를 정한다(max-h-*, flex 높이).
function Table({ label, className, ...props }: ComponentProps<"table"> & { label: string }) {
  return (
    <div
      data-slot="table-scroll"
      role="region"
      aria-label={label}
      tabIndex={0}
      className={cn("overflow-auto rounded-md border border-panel bg-surface-1 focus-visible:focus-ring", className)}
    >
      <table data-slot="table" className="w-full border-separate border-spacing-0 text-body" {...props} />
    </div>
  );
}

function TableHeader(props: ComponentProps<"thead">) {
  return <thead data-slot="table-header" {...props} />;
}

function TableBody({ className, ...props }: ComponentProps<"tbody">) {
  return <tbody data-slot="table-body" className={cn("[&>tr:last-child>td]:border-b-0", className)} {...props} />;
}

// 구분은 border-hairline, hover는 bg-surface-2, 선택한 행(aria-selected)은 bg-surface-3이다. 지브라 줄무늬는 없다.
function TableRow({ className, ...props }: ComponentProps<"tr">) {
  return (
    <tr
      data-slot="table-row"
      className={cn("transition-colors hover:bg-surface-2 aria-selected:bg-surface-3", className)}
      {...props}
    />
  );
}

// 머리글은 스크롤해도 고정된다(z-sticky).
function TableHead({ className, ...props }: ComponentProps<"th">) {
  return (
    <th
      data-slot="table-head"
      scope="col"
      className={cn(
        "sticky top-0 z-sticky h-9 border-b border-panel bg-surface-2 px-3 text-left text-label whitespace-nowrap text-muted",
        className,
      )}
      {...props}
    />
  );
}

// 행 높이 44px(row-default), 좌우 12px(cell-x).
function TableCell({ className, ...props }: ComponentProps<"td">) {
  return (
    <td
      data-slot="table-cell"
      className={cn("h-11 border-b border-hairline px-3 whitespace-nowrap", className)}
      {...props}
    />
  );
}

export { Table, TableBody, TableCell, TableHead, TableHeader, TableRow };
