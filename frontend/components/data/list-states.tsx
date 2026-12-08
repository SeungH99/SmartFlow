"use client";

import type { ReactNode } from "react";
import { RotateCw } from "lucide-react";
import { SupportInfo } from "@/components/access-state";
import { Icon } from "@/components/icon";
import { Button } from "@/components/ui/button";
import { InlineAlert } from "@/components/ui/alert";
import { Skeleton, SkeletonGroup } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { cn } from "@/lib/utils";
import type { Instant } from "@/lib/format";
import { ReadError } from "@/lib/query";
import { KoreaTime } from "./time";
import { tableAboveFooter } from "./pagination";

// The four list states of DESIGN (상태 패턴 / 목록). Each screen passes its own words; the shapes are shared.
//   ListLoading    first load or a reload past 300ms: a skeleton in the real column widths
//   ListEmpty      nothing exists yet (first empty)
//   ListNoResults  the filter matches nothing, with 필터 초기화
//   ListError      the read failed: a danger InlineAlert (not an EmptyState, Decisions 125) with 다시 시도

export type SkeletonColumn = {
  // The real column head, so the head does not jump when the rows arrive. An icon-only column gets a hidden name.
  header: ReactNode;
  // Width of the bar in px, inside the real column width.
  width: number;
  align?: "left" | "right";
  // A second, shorter bar under the first (product name and SKU share one column).
  subWidth?: number;
};

type ListLoadingProps = {
  // aria-label of the scrolling region.
  tableLabel: string;
  columns: readonly SkeletonColumn[];
  // 9 rows of 44px by default (SB S03 skeleton). 0 draws the head only (the first 300ms of a first load).
  rows?: number;
  // The hidden status sentence ("목록을 불러오는 중입니다"). false leaves it out when the screen already announces the
  // loading in its status line, so it is not read twice.
  label?: string | false;
  // A bar pair where the pager sits. Leave it off when the real pager stays on screen.
  foot?: boolean;
};

export function ListLoading({ tableLabel, columns, rows = 9, label, foot = true }: ListLoadingProps) {
  const table = (
    <Table label={tableLabel} aria-busy="true" className={foot ? tableAboveFooter : undefined}>
      <TableHeader>
        <TableRow className="hover:bg-transparent">
          {columns.map((column, index) => (
            <TableHead key={index} className={column.align === "right" ? "num" : undefined}>
              {column.header}
            </TableHead>
          ))}
        </TableRow>
      </TableHeader>
      <TableBody>
        {Array.from({ length: rows }, (_, row) => (
          <TableRow key={row} className="hover:bg-transparent">
            {columns.map((column, index) => (
              <TableCell key={index}>
                <Skeleton style={{ width: column.width }} className={cn(column.align === "right" && "ml-auto")} />
                {column.subWidth !== undefined && <Skeleton style={{ width: column.subWidth }} className="mt-1 h-2.5" />}
              </TableCell>
            ))}
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
  const footer = foot && (
    <div
      aria-hidden="true"
      className="flex items-center justify-between gap-3 rounded-b-md border border-panel bg-surface-1 px-3 py-2"
    >
      <Skeleton className="w-24" />
      <Skeleton className="w-45" />
    </div>
  );
  // The status sentence is its own live region next to the table. It does not wrap the table: a live region that
  // holds the whole table would read the column heads out as well.
  return (
    <div data-slot="list-loading" className="min-w-0">
      {label !== false && <SkeletonGroup label={label} />}
      {table}
      {footer}
    </div>
  );
}

// EmptyState: left aligned, title (16/24 500 strong), text (muted), and the next action for the role. 48px above
// and below. No centring and no illustration. A button inside is secondary, and none is drawn when the page head
// already has the same action (Decisions 124): then `description` points at it and `children` stays empty.
type ListEmptyProps = {
  title: string;
  description?: ReactNode;
  children?: ReactNode;
};

export function ListEmpty({ title, description, children }: ListEmptyProps) {
  return (
    <div
      data-slot="list-empty"
      className="flex flex-col items-start gap-2 rounded-md border border-panel bg-surface-1 px-6 py-12"
    >
      <p className="text-panel-title text-strong">{title}</p>
      {description && <p className="max-w-[52ch] text-muted">{description}</p>}
      {children && <div className="mt-2 flex gap-2">{children}</div>}
    </div>
  );
}

// The filter matches nothing. `summary` says which filter and how many there are in all ("상태: 출고 완료 · 9건 중 0건").
// [필터 초기화] is drawn only when `onReset` is given: a list that is already at its first filter has nothing to reset,
// and the screen shows its role-specific first-empty text instead (Decisions 51). The screen moves the focus after a reset.
export function ListNoResults({ title, summary, onReset }: { title: string; summary?: ReactNode; onReset?: () => void }) {
  return (
    <ListEmpty title={title} description={summary}>
      {onReset && <Button onClick={onReset}>필터 초기화</Button>}
    </ListEmpty>
  );
}

// The read failed. A danger alert in the place of the table: the title says what failed, the text says the cause and
// what is kept (organization and filter), the meta line carries the request ID and the time to the second. The error
// code and status are inside the closed 지원 정보 (Decisions 121). [다시 시도] keeps the focus when it fails again; on
// success the screen moves the focus to the list title (Decisions 52).
type ListErrorProps = {
  title: string;
  description: ReactNode;
  // What the query threw. A ReadError carries the request ID and the code.
  error?: unknown;
  // When it failed, e.g. the query's errorUpdatedAt.
  occurredAt?: Instant;
  onRetry: () => void;
  retrying?: boolean;
};

export function ListError({ title, description, error, occurredAt, onRetry, retrying = false }: ListErrorProps) {
  const problem = error instanceof ReadError ? error.problem : undefined;
  const requestId = problem?.requestId;
  const hasTime = occurredAt !== undefined;
  const meta =
    requestId || hasTime || problem ? (
      <>
        {requestId && (
          <span>
            요청 ID <span className="font-mono text-mono-sm">{requestId}</span>
          </span>
        )}
        {requestId && hasTime && " · "}
        {hasTime && <KoreaTime value={occurredAt} style="seconds" />}
        {problem && <SupportInfo code={problem.code} status={problem.status} />}
      </>
    ) : undefined;
  return (
    <InlineAlert
      tone="danger"
      title={title}
      meta={meta}
      actions={
        <Button onClick={onRetry} loading={retrying}>
          <Icon icon={RotateCw} />
          다시 시도
        </Button>
      }
    >
      {description}
    </InlineAlert>
  );
}
