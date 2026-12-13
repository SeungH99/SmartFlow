"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type ReactNode, type Ref } from "react";
import { useInfiniteQuery } from "@tanstack/react-query";
import { RotateCw, X } from "lucide-react";
import { availableRoutes } from "@/components/app-shell/nav-model";
import { SupportInfo } from "@/components/access-state";
import { KoreaTime } from "@/components/data/time";
import { PendingValue } from "@/components/data/pending-value";
import { Quantity } from "@/components/data/quantity";
import { Icon } from "@/components/icon";
import { InlineAlert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { Skeleton, SkeletonGroup } from "@/components/ui/skeleton";
import { useToast } from "@/components/ui/toast";
import { BusyRegion } from "@/components/data/busy-region";
import { apiFetch } from "@/lib/api";
import { parseStockMovementPage, type StockAdjustment, type StockBalance, type StockMovement } from "@/lib/erp";
import { formatCount } from "@/lib/format";
import { adjustReasonLabels, mergeMovements, movementTypeLabels, readFailureCause, stockMovementsPath } from "@/lib/inventory";
import { queryKey, ReadError, unwrapRead, useQueryScope } from "@/lib/query";
import { cn } from "@/lib/utils";
import { AdjustDialog } from "./adjust-dialog";

// ERP-S03 history panel (DESIGN HistoryPanel, SB S03 sheets). One body, two frames:
//   docked  from 1024px: a column at the right of the page, 440px from 1280px and 360px from 1024px. It is not modal,
//           it carries data-history-open (the shell folds the navigation to the rail while it is open at 1024-1279px),
//           and the focus is not trapped. From 1280px the attribute also lifts <main>'s content-max so the panel can stick to the
//           window's edge (Decisions 144): the screen that draws the panel must cap its own content column (inventory-screen does).
//   sheet   below 1024px: the Sheet drawer on the right, min(440px, 100%) wide, modal, the focus is trapped, Esc closes.
// Opening moves the focus to the panel title. Closing hands it to `onRestoreFocus` (the row's history button).

export type PanelMode = "wide" | "narrow" | "sheet";

const wideQuery = "(min-width: 1280px)";
const dockedQuery = "(min-width: 1024px)";

function subscribeMode(notify: () => void) {
  if (typeof window.matchMedia !== "function") return () => {};
  const lists = [window.matchMedia(wideQuery), window.matchMedia(dockedQuery)];
  for (const list of lists) list.addEventListener("change", notify);
  return () => {
    for (const list of lists) list.removeEventListener("change", notify);
  };
}

export function currentPanelMode(): PanelMode {
  if (typeof window.matchMedia !== "function") return "wide";
  if (window.matchMedia(wideQuery).matches) return "wide";
  return window.matchMedia(dockedQuery).matches ? "narrow" : "sheet";
}

// The panel is closed while the server renders, so the server value is never shown.
export function usePanelMode(): PanelMode {
  return useSyncExternalStore(subscribeMode, currentPanelMode, () => "wide");
}

export type HistoryPanelProps = {
  // false keeps the Sheet mounted for its exit motion; the docked column is simply not drawn.
  open: boolean;
  // The row the panel is about: its numbers are what the list shows (the summary does not read the server again).
  row: StockBalance;
  // The row has a receipt whose result is not known (PendingValue on its sellable and on-hand numbers).
  pending?: "checking" | "unconfirmed";
  orgId: string;
  mode: PanelMode;
  // Bumped each time the person opens or switches the panel, so the title takes the focus again.
  focusToken: number;
  onClose: () => void;
  // Called after the Sheet closed: put the focus back on the row's history button.
  onRestoreFocus: () => void;
  // 1.0 기능 3: [재고 조정] at the head of the panel (ADMIN and WAREHOUSE only; the server checks the role again). `baseAt` is when the
  // list was read from the server (the dialog's 기준 시각). `onAdjusted` tells the screen the server confirmed an adjustment.
  canAdjust?: boolean;
  baseAt?: number;
  onAdjusted?: (adjustment: StockAdjustment | null, productId: string) => void;
  // The server said the on-hand the dialog saw is old (409 STOCK_CHANGED): the screen sets the list and this panel to the server's numbers.
  onStockChanged?: (productId: string, current: { onHand: number; reserved: number } | null) => void;
};

export function HistoryPanel({ open, row, pending, orgId, mode, focusToken, onClose, onRestoreFocus, canAdjust = false, baseAt = 0, onAdjusted, onStockChanged }: HistoryPanelProps) {
  const titleRef = useRef<HTMLHeadingElement>(null);
  const docked = mode !== "sheet";

  // Whether the docked panel was already open at the last focus move.
  const wasOpen = useRef(false);
  useEffect(() => {
    if (docked && open) {
      // Just opened: the panel is still sliding in from beyond the right edge. Without preventScroll the browser scrolls the
      // page sideways to show the title and the whole screen jumps left and back (issue #54). Switching rows while it is
      // already open keeps the normal focus, so a title above the viewport is scrolled back into view.
      titleRef.current?.focus(wasOpen.current ? undefined : { preventScroll: true });
    }
    wasOpen.current = docked && open;
  }, [docked, open, focusToken]);

  if (!docked) {
    return (
      <Sheet open={open} onOpenChange={(next) => { if (!next) onClose(); }}>
        <SheetContent
          side="right"
          aria-describedby={undefined}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            onRestoreFocus();
          }}
        >
          <PanelBody
            row={row}
            pending={pending}
            orgId={orgId}
            narrow={false}
            title={<SheetTitle className="text-panel-title text-strong">재고 변경 이력</SheetTitle>}
            onClose={onClose}
            canAdjust={canAdjust}
            baseAt={baseAt}
            onAdjusted={onAdjusted}
            onStockChanged={onStockChanged}
          />
        </SheetContent>
      </Sheet>
    );
  }

  if (!open) return null;
  return (
    <aside
      data-slot="history-panel"
      data-history-open=""
      aria-labelledby="history-title"
      className={cn(
        // Edge to edge in the page column: the page padding is taken back, so the panel reaches the top, the bottom and the
        // right edge like the sheet. It stays in view while the list scrolls. ml-auto: when the window is wider than the
        // table column and the panel (above 1680px) the gap between them is canvas and the panel keeps the window's edge.
        "motion-drawer-right sticky top-0 -my-6 -mr-6 ml-auto flex h-dvh shrink-0 flex-col border-l border-panel bg-surface-1 max-md:-my-4 max-md:-mr-4",
        mode === "wide" ? "w-panel" : "w-panel-narrow",
      )}
    >
      <PanelBody
        row={row}
        pending={pending}
        orgId={orgId}
        narrow={mode === "narrow"}
        title={
          <h2 ref={titleRef} id="history-title" tabIndex={-1} className="text-panel-title text-strong">
            재고 변경 이력
          </h2>
        }
        onClose={onClose}
        canAdjust={canAdjust}
        baseAt={baseAt}
        onAdjusted={onAdjusted}
        onStockChanged={onStockChanged}
      />
    </aside>
  );
}

type PanelBodyProps = {
  row: StockBalance;
  pending?: "checking" | "unconfirmed";
  orgId: string;
  narrow: boolean;
  title: ReactNode;
  onClose: () => void;
  canAdjust: boolean;
  baseAt: number;
  onAdjusted?: (adjustment: StockAdjustment | null, productId: string) => void;
  onStockChanged?: (productId: string, current: { onHand: number; reserved: number } | null) => void;
};

function PanelBody({ row, pending, orgId, narrow, title, onClose, canAdjust, baseAt, onAdjusted, onStockChanged }: PanelBodyProps) {
  const pad = narrow ? "p-4" : "p-6";
  const { product } = row;
  const history = useHistory(orgId, product.id);
  // The adjust dialog: opened by [재고 조정], remade (token) each time it opens so it starts empty with the current server numbers.
  const [adjust, setAdjust] = useState<{ open: boolean; token: number } | null>(null);
  const adjustButton = useRef<HTMLButtonElement>(null);
  // The server says this product is not in this organization (or is gone): nothing about it is shown, not even the
  // SKU, name and numbers the list had (DESIGN HistoryPanel: 404 shows no object information).
  const hidden = history.error instanceof ReadError && history.error.problem?.status === 404;
  return (
    <>
      <div className={cn("flex items-start justify-between gap-3 border-b border-hairline", pad)}>
        <div className="min-w-0">
          {title}
          {!hidden && (
            <p className="mt-1 break-words">
              <span className="font-mono text-mono text-strong">{product.sku}</span>{" "}
              <span className="text-muted">{product.name}</span>
            </p>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {canAdjust && !hidden && (
            <Button
              ref={adjustButton}
              size="sm"
              data-slot="adjust-button"
              onClick={() => setAdjust((current) => ({ open: true, token: (current?.token ?? 0) + 1 }))}
            >
              재고 조정
            </Button>
          )}
          <Button variant="ghost" size="icon" aria-label="이력 패널 닫기" onClick={onClose}>
            <Icon icon={X} />
          </Button>
        </div>
      </div>
      {adjust && canAdjust && (
        <AdjustDialog
          key={adjust.token}
          open={adjust.open}
          onOpenChange={(next) => setAdjust((current) => (current ? { ...current, open: next } : current))}
          row={row}
          baseAt={baseAt}
          onAdjusted={(adjustment) => {
            setAdjust((current) => (current ? { ...current, open: false } : current));
            onAdjusted?.(adjustment, product.id);
          }}
          onStockChanged={(current) => onStockChanged?.(product.id, current)}
          onCloseAutoFocus={(event) => {
            // The focus goes back to [재고 조정] (SB-ERP-S03-1440-adjust 2번).
            event.preventDefault();
            adjustButton.current?.focus();
          }}
        />
      )}
      <div className={cn("flex min-h-0 flex-1 flex-col gap-4 overflow-auto", pad)}>
        {hidden ? (
          <div data-slot="history-not-found" className="grid gap-1">
            <p className="text-body-strong text-strong">이력을 찾을 수 없습니다</p>
            <p className="text-muted">목록으로 돌아가 다시 확인하세요.</p>
          </div>
        ) : (
          <>
            <Summary row={row} pending={pending} />
            {/* A new product starts a new list: the key resets the loaded count and the focus bookkeeping. */}
            <HistoryList key={product.id} history={history} orgId={orgId} narrow={narrow} canAdjust={canAdjust} />
          </>
        )}
      </div>
    </>
  );
}

// 판매 가능 · 실재고 · 예약. Only the sellable number is large (Decisions 117, the reference sentence). With an unconfirmed
// receipt the numbers it can change carry the same PendingValue as the table, with the last confirmed value.
function Summary({ row, pending }: { row: StockBalance; pending?: "checking" | "unconfirmed" }) {
  const cell = "p-3 border-r border-hairline last:border-r-0";
  return (
    <dl data-slot="history-summary" className="m-0 grid grid-cols-[1.5fr_1fr_1fr] rounded-md border border-hairline">
      <div className={cell}>
        <dt className="text-caption text-subtle">판매 가능</dt>
        <dd className="m-0 min-h-7 text-right">
          {pending ? (
            <PendingValue lastConfirmed={row.available} state={pending} />
          ) : (
            <Quantity value={row.available} size="large" tone="strong" />
          )}
        </dd>
      </div>
      <div className={cell}>
        <dt className="text-caption text-subtle">실재고</dt>
        <dd className="m-0 min-h-7 text-right leading-7">
          {pending ? <PendingValue lastConfirmed={row.onHand} state={pending} /> : <Quantity value={row.onHand} tone="muted" />}
        </dd>
      </div>
      <div className={cell}>
        <dt className="text-caption text-subtle">예약</dt>
        <dd className="m-0 min-h-7 text-right leading-7">
          <Quantity value={row.reserved} tone="muted" />
        </dd>
      </div>
    </dl>
  );
}

const skeletonRows = 5;

function HistorySkeleton() {
  return (
    <SkeletonGroup label="이력을 불러오는 중입니다" className="grid gap-3">
      {Array.from({ length: skeletonRows }, (_, index) => (
        <div key={index} className="grid gap-1 border-b border-hairline pb-3">
          <Skeleton className="w-32" />
          <Skeleton className="h-2.5 w-24" />
        </div>
      ))}
    </SkeletonGroup>
  );
}

// The history of one product, read 20 rows at a time in the browser (G12). A page that was read stays; [더 보기] reads the next from the
// response's next_cursor, passed on as received (Decisions 143, 48).
function useHistory(orgId: string, productId: string) {
  const scope = useQueryScope();
  return useInfiniteQuery({
    queryKey: queryKey(scope, "stock-movements", productId),
    initialPageParam: null as string | null,
    queryFn: async ({ pageParam, signal }) =>
      unwrapRead(await apiFetch(stockMovementsPath(orgId, productId, pageParam), { signal }), parseStockMovementPage),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
}

type History = ReturnType<typeof useHistory>;

function HistoryList({ history, orgId, narrow, canAdjust }: { history: History; orgId: string; narrow: boolean; canAdjust: boolean }) {
  const toast = useToast();

  const rows = mergeMovements((history.data?.pages ?? []).map((page) => page.results));
  const [loadedMore, setLoadedMore] = useState(false);
  const [focusId, setFocusId] = useState<string | null>(null);
  const items = useRef(new Map<string, HTMLLIElement>());

  // A new item takes the focus once it is in the list.
  useEffect(() => {
    if (focusId === null) return;
    items.current.get(focusId)?.focus();
    setFocusId(null);
  }, [focusId, rows.length]);

  const loadMore = useCallback(async () => {
    const before = new Set(rows.map((row) => row.id));
    const result = await history.fetchNextPage();
    if (result.isError || !result.data) return;
    const added = mergeMovements(result.data.pages.map((page) => page.results)).filter((row) => !before.has(row.id));
    setLoadedMore(true);
    if (added.length === 0) return;
    toast(`이력 ${formatCount(added.length)}건을 더 불러왔습니다`);
    setFocusId(added[0].id);
  }, [history, rows, toast]);

  const error = history.error instanceof ReadError ? history.error : null;
  const first = history.isError && !history.data;

  if (first) {
    return (
      <InlineAlert
        tone="danger"
        title="이력을 불러오지 못했습니다"
        meta={
          <>
            {error?.problem?.requestId && (
              <span>
                요청 ID <span className="font-mono text-mono-sm">{error.problem.requestId}</span>
              </span>
            )}
            {error?.problem?.requestId && " · "}
            <KoreaTime value={history.errorUpdatedAt} style="seconds" />
            {error?.problem && <SupportInfo code={error.problem.code} status={error.problem.status} />}
          </>
        }
        actions={
          <Button onClick={() => void history.refetch()} loading={history.isFetching} loadingLabel="불러오는 중">
            <Icon icon={RotateCw} />
            다시 시도
          </Button>
        }
      >
        {`${readFailureCause(error?.kind ?? "unavailable")} 재고 수량은 표와 위 요약 그대로입니다.`}
      </InlineAlert>
    );
  }

  return (
    <>
      <BusyRegion busy={history.isPending} fallback={<HistorySkeleton />}>
        {history.data && rows.length === 0 && (
          <div data-slot="history-empty" className="grid gap-1">
            <p className="text-body-strong text-strong">변경 이력이 없습니다</p>
            <p className="text-muted">입고, 확정, 출고가 기록되면 여기에 표시됩니다.</p>
          </div>
        )}
        {rows.length > 0 && (
          <div>
            <HistoryHead narrow={narrow} />
            <ul data-slot="history-list" className="m-0 list-none p-0">
              {rows.map((movement) => (
                <HistoryItem
                  key={movement.id}
                  movement={movement}
                  orgId={orgId}
                  narrow={narrow}
                  itemRef={(node) => {
                    if (node) items.current.set(movement.id, node);
                    else items.current.delete(movement.id);
                  }}
                />
              ))}
            </ul>
          </div>
        )}
      </BusyRegion>
      {history.isFetchNextPageError && (
        <InlineAlert
          tone="danger"
          title="이력을 더 불러오지 못했습니다"
          actions={
            <Button onClick={() => void loadMore()} loading={history.isFetchingNextPage} loadingLabel="불러오는 중">
              <Icon icon={RotateCw} />
              다시 시도
            </Button>
          }
        >
          {`${readFailureCause(error?.kind ?? "unavailable")} 이미 불러온 이력은 그대로입니다.`}
        </InlineAlert>
      )}
      {history.hasNextPage && !history.isFetchNextPageError && (
        <div className="self-start">
          <Button onClick={() => void loadMore()} loading={history.isFetchingNextPage} loadingLabel="불러오는 중">
            이전 이력 더 보기
          </Button>
        </div>
      )}
      {rows.length > 0 && !history.hasNextPage && loadedMore && (
        <p role="status" className="text-muted">모든 이력을 표시했습니다</p>
      )}
      {/* ADMIN and WAREHOUSE have [재고 조정] (1.0 기능 3), so for them the line points there; the others still ask the administrator.
          The adjust chapters do not redraw this line: the wording for the roles that can adjust is Claude's. */}
      <p className="text-muted">
        {canAdjust ? "수량이 실제와 다르면 [재고 조정]으로 맞추세요." : "수량을 잘못 입력했다면 관리자에게 알려 주세요."}
      </p>
    </>
  );
}

// Two number columns of 64px (wide) or 56px (the 360px panel), the type and number take the rest.
function columns(narrow: boolean) {
  return narrow ? "grid-cols-[minmax(0,1fr)_56px_56px] gap-x-3" : "grid-cols-[minmax(0,1fr)_64px_64px] gap-x-4";
}

// The one head line names the two number columns, so "실재고" and "예약" are not repeated in every item (Decisions 81).
function HistoryHead({ narrow }: { narrow: boolean }) {
  return (
    <div
      aria-hidden="true"
      className={cn("grid items-center border-b border-panel pb-2 text-label text-muted", columns(narrow))}
    >
      <span>구분 · 번호</span>
      <span className="text-right">실재고</span>
      <span className="text-right">예약</span>
    </div>
  );
}

// The reference: an order is a link to its detail (S07; plain text until that page exists, availableRoutes.orderDetail), a receipt shows its number and is not a link (the sheet). A
// receipt number the server did not give is left out, nothing is made up.
function Reference({ movement, orgId }: { movement: StockMovement; orgId: string }) {
  const { source } = movement;
  if (source.type === "SALES_ORDER" && !availableRoutes.orderDetail) {
    return <span className="font-mono text-mono-sm whitespace-nowrap text-default">{source.returnNo ?? source.orderNo}</span>;
  }
  if (source.type === "SALES_ORDER") {
    // A return shows its number (the link leads to the order that holds the return's record, 2.0 I-5); the other rows show the order number.
    return (
      <a
        href={`/o/${encodeURIComponent(orgId)}/orders/${encodeURIComponent(source.orderId)}`}
        title={source.returnNo ? `주문 ${source.orderNo}` : undefined}
        className="font-mono text-mono-sm whitespace-nowrap text-link underline decoration-1 underline-offset-4 hover:text-link-hover"
      >
        {source.returnNo ?? source.orderNo}
      </a>
    );
  }
  if (source.type === "ADJUST") return <span className="text-default">{adjustReasonLabels[source.reason]}</span>;
  return source.receiptNo ? (
    <span className="font-mono text-mono-sm whitespace-nowrap text-default">{source.receiptNo}</span>
  ) : null;
}

function HistoryItem({
  movement,
  orgId,
  narrow,
  itemRef,
}: {
  movement: StockMovement;
  orgId: string;
  narrow: boolean;
  itemRef: Ref<HTMLLIElement>;
}) {
  const { source } = movement;
  const hasReference = source.type === "SALES_ORDER" || source.type === "ADJUST" || Boolean(source.receiptNo);
  return (
    <li
      ref={itemRef}
      tabIndex={-1}
      data-movement-id={movement.id}
      className={cn("grid items-center gap-y-1 border-b border-hairline py-3 focus-visible:focus-ring", columns(narrow))}
    >
      <span className="min-w-0">
        <b className="font-medium text-strong">{movementTypeLabels[movement.type]}</b>
        {hasReference && (
          <>
            {" · "}
            <Reference movement={movement} orgId={orgId} />
          </>
        )}
      </span>
      <Quantity value={movement.onHandDelta} delta srLabel="실재고" />
      <Quantity value={movement.reservedDelta} delta srLabel="예약" />
      <span className="col-span-full text-caption text-subtle">
        {movement.actor.displayName} · <KoreaTime value={movement.occurredAt} style="detail" />
      </span>
      {source.type === "ADJUST" && source.note && (
        <span data-slot="adjust-note" className="col-span-full break-words text-caption text-muted">
          {`메모: ${source.note}`}
        </span>
      )}
    </li>
  );
}
