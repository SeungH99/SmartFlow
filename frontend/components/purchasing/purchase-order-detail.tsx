"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft } from "lucide-react";
import { AccessState, CsrfAlert } from "@/components/access-state";
import { PageHead } from "@/components/app-shell/page-head";
import { useShell } from "@/components/app-shell/shell-context";
import { KoreaTime } from "@/components/data/time";
import { DirtyGuard, leaveTo } from "@/components/dirty-guard";
import { Icon } from "@/components/icon";
import { PendingOrderAlert } from "@/components/orders/pending-order-alert";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { InlineAlert } from "@/components/ui/alert";
import { StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DialogBody, DialogFooter, DialogHeader } from "@/components/ui/dialog";
import { Skeleton, SkeletonGroup } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useToast } from "@/components/ui/toast";
import { useNarrow } from "@/components/use-narrow";
import { ValidationLive, useValidationFeedback } from "@/components/validation-feedback";
import {
  InvalidInputAlert,
  KeyConflictAlert,
  NotSentAlert,
  RejectedAlert,
  RequestMeta,
  StorageBusyAlert,
  type InputProblem,
} from "@/components/write-alerts";
import { apiFetch } from "@/lib/api";
import { canApprovePurchasing, canWritePurchasing } from "@/lib/auth";
import { isPurchaseOrderStatus, parsePurchaseOrderDetail, parseSupplierPage, type PurchaseOrderDetail as Detail, type SupplierRef } from "@/lib/erp";
import { formatCount } from "@/lib/format";
import { receiptDoneHref } from "@/lib/inventory";
import { objectParticle, subjectParticle } from "@/lib/korean";
import { formatWon, vatCaption } from "@/lib/money";
import {
  activeSuppliersPath,
  hasPoErrors,
  historyContent,
  historyKindLabel,
  historyReceiptText,
  isNotReceivable,
  isPoChanged,
  noPoErrors,
  poClientErrors,
  poErrorCount,
  poLeaveSummary,
  poLinesAsNew,
  poLinesFromDetail,
  poMaxLines,
  poRequestBody,
  poServerErrors,
  purchaseOrderBadgeStatus,
  purchaseOrderDetailHref,
  purchaseOrderNewHref,
  purchaseOrderPath,
  purchaseOrdersListHref,
  receiptFromPoHref,
  rejectBody,
  takePoReceiptFlash,
  type PoErrors,
  type PoLine,
} from "@/lib/purchasing";
import { queryKey, ReadError, unwrapRead, useQueryScope } from "@/lib/query";
import { useWrite, type UseWrite, type WriteOutcome } from "@/lib/use-write";
import { PoLinesEditor } from "./po-lines-editor";
import { RejectDialog, type RejectConflict } from "./reject-dialog";

// ERP-S16 발주 작성·상세 (화면정의서 ERP-S16, SB-ERP-S16-1440-draft / -ordered / -cancelled / -closed / -409, SB-ERP-S16-390, DR-1 사용자 결정).
// 위에서 아래로 다섯 층이다: (1) 머리(발주 번호, 상태 배지, 주요 동작), (2) 상태 안내 줄, (3) 품목·대사 표(초안에서는 품목 편집기), (4) 연결된 입고, (5) 이력.
// I-6의 범위: 작성, 수정, 삭제, 발주 확정, 발주 취소(입고 0건), 잔량 종료. I-7은 머리의 [입고 등록](발주됨, 일부 입고에서 주 동작, S04를 연다, DR-3),
// 품목·대사 표의 입고 누계와 잔량, 연결된 입고 목록, 이력의 입고 행, 저장 뒤 한 번 보이는 입고 성공 알림을 더한다.
// I-8(발주 승인): 초안의 주 동작이 서버가 알려 준 필요 여부(requiresApproval)에 따라 [승인 요청] 또는 [발주 확정]이다(라벨만 서버 값을 따르고 화면은 계산하지 않는다).
// 승인 대기에서는 관리자에게 [반려](danger, 사유 대화상자) · [승인](accent, 확인 없이 한 번에), 작성 역할에게 [철회](보조)가 있고 안내 줄(info)이 요청자와 합계, 기준을 말한다.
// 반려는 종결이다: warning 안내에 사유가 보이고 [다시 작성]이 새 초안 편집기를 채운다. 승인 대기와 반려에는 대사 열과 연결된 입고 영역이 없다. 이력에 승인 요청, 승인(본인 승인), 반려가 더해진다.
// 읽기는 세 역할이고 쓰기는 관리자와 창고 담당이다(영업 담당에게는 쓰기 버튼이 없고 초안도 읽기 전용으로 보인다). 승인과 반려는 관리자만이다.
// 쓰기마다 useWrite 하나다(키, 보관한 요청, 분류, 한 번의 [결과 확인]은 훅이 쥔다). 409 PO_STATE_CONFLICT는 발주를 다시 읽고 알림으로 현재 상태를 말한다.

type WriteName = "create" | "update" | "submit" | "delete" | "cancel" | "close" | "approve" | "reject" | "withdraw";
const writeLabels: Record<WriteName, string> = {
  create: "발주 저장",
  update: "발주 저장",
  submit: "발주 확정",
  delete: "초안 삭제",
  cancel: "발주 취소",
  close: "잔량 종료",
  approve: "발주 승인",
  reject: "발주 반려",
  withdraw: "승인 요청 철회",
};
const keyVerbs: Record<WriteName, string> = { create: "저장", update: "저장", submit: "확정", delete: "삭제", cancel: "취소", close: "종료", approve: "승인", reject: "반려", withdraw: "철회" };
const statusSentences: Record<string, string> = {
  DRAFT: "아직 초안입니다.",
  PENDING_APPROVAL: "아직 승인 대기 중입니다.",
  REJECTED: "이미 반려됐습니다.",
  ORDERED: "이미 발주됐습니다.",
  PARTIALLY_RECEIVED: "이미 일부 입고됐습니다.",
  RECEIVED: "이미 입고가 끝났습니다.",
  CLOSED: "이미 잔량을 종료했습니다.",
  CANCELLED: "이미 취소됐습니다.",
};

export const purchaseOrderKey = (scope: { userId: string; orgId: string }, id: string) => queryKey(scope, "purchase-order", id);

// ---- 상세(/purchase-orders/{id}) ------------------------------------------------------------------------------------

export function PurchaseOrderDetailPage({ poId }: { poId: string }) {
  const { organization, userId } = useShell();
  const orgId = organization.id;
  const scope = useQueryScope();
  const query = useQuery({
    queryKey: purchaseOrderKey(scope, poId),
    queryFn: async ({ signal }) => unwrapRead(await apiFetch(purchaseOrderPath(orgId, poId), { signal }), parsePurchaseOrderDetail),
    refetchOnWindowFocus: false,
  });
  const failure = query.error instanceof ReadError ? query.error : query.isError ? new ReadError("unavailable") : null;

  if (failure?.problem?.status === 404 || failure?.problem?.status === 403) {
    return <AccessState kind={failure.problem.status === 404 ? "not-found" : "forbidden"} href={purchaseOrdersListHref(orgId)} linkLabel="발주 목록으로 돌아가기" />;
  }
  if (query.data) {
    return <PurchaseOrderView key={query.data.id} initial={query.data} orgId={orgId} userId={userId} reread={() => query.refetch()} />;
  }
  if (failure) {
    return (
      <div className="flex min-w-0 flex-col gap-4">
        <BackLink orgId={orgId} />
        <InlineAlert
          tone="danger"
          title="발주를 불러오지 못했습니다"
          meta={failure.problem?.requestId ? <RequestMeta requestId={failure.problem.requestId} /> : undefined}
          actions={
            <Button onClick={() => void query.refetch()} loading={query.isFetching} loadingLabel="불러오는 중">
              다시 시도
            </Button>
          }
        >
          잠시 뒤 다시 시도하세요.
        </InlineAlert>
      </div>
    );
  }
  return (
    <div className="flex min-w-0 flex-col gap-4" aria-busy="true">
      <BackLink orgId={orgId} />
      <SkeletonGroup label="발주를 불러오는 중입니다" className="grid gap-3">
        <Skeleton className="h-6 w-64" />
        <Skeleton className="h-4 w-40" />
        {Array.from({ length: 4 }, (_, index) => (
          <Skeleton key={index} className="h-9 w-full" />
        ))}
      </SkeletonGroup>
    </div>
  );
}

// ---- 새 발주(/purchase-orders/new, ?from={id}로 취소된 발주의 품목을 채운다) ---------------------------------------------------

export function PurchaseOrderNewPage({ fromId }: { fromId: string | null }) {
  const { organization, userId } = useShell();
  const orgId = organization.id;
  const scope = useQueryScope();
  const source = useQuery({
    queryKey: purchaseOrderKey(scope, `from-${fromId ?? ""}`),
    queryFn: async ({ signal }) => unwrapRead(await apiFetch(purchaseOrderPath(orgId, fromId ?? ""), { signal }), parsePurchaseOrderDetail),
    enabled: fromId !== null,
    refetchOnWindowFocus: false,
  });
  if (!canWritePurchasing(organization.role)) {
    return (
      <AccessState
        kind="forbidden"
        href={purchaseOrdersListHref(orgId)}
        linkLabel="발주 목록으로 돌아가기"
        message="발주 작성은 관리자와 창고 담당만 할 수 있습니다."
      />
    );
  }
  if (fromId !== null && source.isPending) {
    return (
      <div className="flex min-w-0 flex-col gap-4" aria-busy="true">
        <BackLink orgId={orgId} />
        <SkeletonGroup label="이전 발주를 불러오는 중입니다" className="grid gap-3">
          <Skeleton className="h-6 w-64" />
          <Skeleton className="h-9 w-full" />
        </SkeletonGroup>
      </div>
    );
  }
  // 이전 발주를 읽지 못하면 빈 초안으로 연다(작성은 막히지 않는다).
  return <PurchaseOrderView key="new" initial={null} copyOf={source.data ?? null} orgId={orgId} userId={userId} reread={() => undefined} />;
}

function BackLink({ orgId }: { orgId: string }) {
  return (
    <a href={purchaseOrdersListHref(orgId)} className="inline-flex min-h-5.5 items-center gap-1 self-start text-caption pointer-coarse:min-h-11 max-md:min-h-11">
      <Icon icon={ArrowLeft} />
      발주 목록
    </a>
  );
}

// ---- 한 발주 ------------------------------------------------------------------------------------------------------

type ConflictState = { label: string; current: { status: string; version: number }; requestId?: string; code?: string; status?: number };

function PurchaseOrderView({
  initial,
  copyOf,
  orgId,
  userId,
  reread,
}: {
  // null: 새 발주(아직 저장하지 않았다).
  initial: Detail | null;
  copyOf?: Detail | null;
  orgId: string;
  userId: string;
  reread: () => unknown;
}) {
  const { organization } = useShell();
  const canWrite = canWritePurchasing(organization.role);
  const canApprove = canApprovePurchasing(organization.role);
  const scope = useQueryScope();
  const client = useQueryClient();
  const toast = useToast();
  const narrow = useNarrow();
  const formId = useId();

  // 서버가 마지막으로 확인한 발주. 쓰기 성공과 다시 읽기가 이 값을 바꾸고, 입력은 그 값에서 다시 시작한다(version이 키).
  const [po, setPo] = useState<Detail | null>(initial);
  const editable = canWrite && (po === null || po.status === "DRAFT");

  // ---- 입력 ----
  const seedLines = useMemo(() => (po ? poLinesFromDetail(po.lines) : copyOf ? poLinesAsNew(copyOf.lines) : []), [po?.version, copyOf?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const [lines, setLines] = useState<PoLine[]>(seedLines);
  const [supplierId, setSupplierId] = useState<string | null>(po?.supplier.id ?? null);
  const [errors, setErrors] = useState<PoErrors>(noPoErrors);
  const [submitted, setSubmitted] = useState(false);
  const validation = useValidationFeedback();
  const supplierSelectId = useId();
  const supplierErrorId = useId();

  // 사용 중인 공급처(선택 칸). 이미 붙은 공급처가 꺼졌어도 선택지에 남는다.
  const suppliers = useQuery({
    queryKey: queryKey(scope, "supplier-picker"),
    queryFn: async ({ signal }) => unwrapRead(await apiFetch(activeSuppliersPath(orgId), { signal }), parseSupplierPage),
    enabled: editable,
    refetchOnWindowFocus: false,
  });
  const supplierOptions: SupplierRef[] = useMemo(() => {
    const rows: SupplierRef[] = (suppliers.data?.results ?? []).map((row) => ({ id: row.id, name: row.name, isActive: row.isActive }));
    for (const extra of [po?.supplier, copyOf?.supplier]) {
      if (extra && extra.id === supplierId && !rows.some((row) => row.id === extra.id)) rows.push(extra);
    }
    return rows;
  }, [suppliers.data, po?.supplier, copyOf?.supplier, supplierId]);
  // 이전 발주의 공급처로 채운다(사용 중일 때만: 꺼진 공급처는 새 발주에 고를 수 없다).
  const copiedSupplier = useRef(false);
  useEffect(() => {
    if (copiedSupplier.current || po !== null || !copyOf || !suppliers.data) return;
    copiedSupplier.current = true;
    if (suppliers.data.results.some((row) => row.id === copyOf.supplier.id)) setSupplierId(copyOf.supplier.id);
  }, [po, copyOf, suppliers.data]);

  // ---- 쓰기 ----
  const target = po?.id ?? "none";
  const writes: Record<WriteName, UseWrite> = {
    create: useWrite({ action: "po-create" }),
    update: useWrite({ action: "po-update", target }),
    submit: useWrite({ action: "po-submit", target }),
    delete: useWrite({ action: "po-delete", target }),
    cancel: useWrite({ action: "po-cancel", target }),
    close: useWrite({ action: "po-close", target }),
    approve: useWrite({ action: "po-approve", target }),
    reject: useWrite({ action: "po-reject", target }),
    withdraw: useWrite({ action: "po-withdraw", target }),
  };
  const names = Object.keys(writes) as WriteName[];
  // 결과를 보여 줄 쓰기: 가장 최근에 결과를 낸 것(여럿이 동시에 있지는 않다: 하나가 잠그면 화면이 다른 쓰기를 막는다).
  const [lastName, setLastName] = useState<WriteName | null>(null);
  const shownName = names.find((name) => writes[name].state.status === "unconfirmed" || writes[name].state.status === "sending") ?? lastName;
  const shown = shownName ? writes[shownName] : null;
  const state = shown?.state;
  const outcome = state?.outcome;
  const kind = outcome?.classification.kind;
  const locked = names.some((name) => writes[name].locked);
  const sending = names.find((name) => writes[name].state.status === "sending" && writes[name].state.phase !== "recheck") ?? null;
  const checking = shownName !== null && state?.status === "sending" && state.phase === "recheck";
  const unconfirmed = shown !== null && (state?.status === "unconfirmed" || checking);
  const lastPending = useRef(state?.pending);
  if (state?.pending) lastPending.current = state.pending;
  const pendingInfo = state?.pending ?? lastPending.current;
  const [href, setHref] = useState<string | null>(null);
  const [conflict, setConflict] = useState<ConflictState | null>(null);
  const alertRef = useRef<HTMLDivElement>(null);
  const [dialog, setDialog] = useState<"delete" | "cancel" | "close" | null>(null);
  // 반려 대화상자(사유 입력). 서버가 /note를 400으로 돌려주면 그 문장이, 409면 지금 상태가 대화상자 안에 보인다.
  const [rejectOpen, setRejectOpen] = useState(false);
  const [rejectError, setRejectError] = useState<string | null>(null);
  const [rejectConflict, setRejectConflict] = useState<RejectConflict | null>(null);
  const rejectButtonRef = useRef<HTMLButtonElement>(null);
  // S04에서 입고를 저장하고 돌아오면 한 번 보이는 성공 알림(서버 값). 읽으면 브라우저에서 지운다.
  const [receiptFlash, setReceiptFlash] = useState<ReturnType<typeof takePoReceiptFlash>>(null);
  const flashRef = useRef<HTMLDivElement>(null);
  const initialId = initial?.id;
  useEffect(() => {
    if (!initialId) return;
    const note = takePoReceiptFlash(window.sessionStorage, { userId, orgId, purchaseOrderId: initialId, now: Date.now() });
    if (note) setReceiptFlash(note);
  }, [initialId, userId, orgId]);
  useEffect(() => {
    if (receiptFlash) flashRef.current?.focus();
  }, [receiptFlash]);

  useEffect(() => {
    if (href) leaveTo(href);
  }, [href]);

  const outcomeKey = outcome;
  useEffect(() => {
    if (!outcomeKey) return;
    if (["storage-busy", "not-sent", "rejected", "business-conflict", "key-conflict", "unconfirmed"].includes(outcomeKey.classification.kind)) {
      alertRef.current?.focus();
    }
  }, [outcomeKey]);

  function applyDetail(next: Detail) {
    client.setQueryData(purchaseOrderKey(scope, next.id), next);
    setPo(next);
    setLines(poLinesFromDetail(next.lines));
    setSupplierId(next.supplier.id);
    setErrors(noPoErrors);
    setSubmitted(false);
    validation.clear();
  }

  async function handle(name: WriteName, result: WriteOutcome | null) {
    if (!result) return;
    setLastName(name);
    const resultKind = result.classification.kind;
    if (resultKind === "success") {
      const detail = parsePurchaseOrderDetail(result.data);
      if (name === "create") {
        // 2xx를 읽을 수 없어도 서버는 답했다: 만들어 낸 번호 없이 목록으로 간다.
        setHref(detail ? purchaseOrderDetailHref(orgId, detail.id) : purchaseOrdersListHref(orgId));
        return;
      }
      if (name === "delete") {
        setHref(purchaseOrdersListHref(orgId));
        return;
      }
      if (detail) {
        applyDetail(detail);
        toast(
          name === "update"
            ? "초안을 저장했습니다"
            : name === "submit"
              ? detail.status === "PENDING_APPROVAL"
                ? "승인을 요청했습니다"
                : "발주를 확정했습니다"
              : name === "approve"
                ? "발주를 승인했습니다"
                : name === "reject"
                  ? "발주를 반려했습니다"
                  : name === "withdraw"
                    ? "승인 요청을 철회했습니다"
                    : name === "cancel"
                      ? "발주를 취소했습니다"
                      : "잔량을 종료했습니다",
        );
      }
      setConflict(null);
      setDialog(null);
      setRejectOpen(false);
      return;
    }
    if (result.problem?.code === "PO_STATE_CONFLICT") {
      // 다른 곳에서 먼저 바꿨다: 발주를 다시 읽고 현재 상태를 말한다. 저장하지 않은 수정은 버려진다(최신 내용으로 바뀐다).
      setDialog(null);
      const fresh = await client.fetchQuery({
        queryKey: purchaseOrderKey(scope, po?.id ?? ""),
        queryFn: async ({ signal }) => unwrapRead(await apiFetch(purchaseOrderPath(orgId, po?.id ?? ""), { signal }), parsePurchaseOrderDetail),
        staleTime: 0,
      }).catch(() => null);
      const current = result.problem.stateConflict;
      if (fresh) applyDetail(fresh);
      if (name === "reject") {
        // 반려 대화상자 안에서 알린다(SB-ERP-S16-1440-reject 4번): 대화상자를 닫으면 상세가 최신 값으로 보인다.
        setRejectConflict({
          status: fresh?.status ?? current?.currentStatus ?? "",
          version: fresh?.version ?? current?.currentVersion ?? 0,
          requestId: result.requestId,
          code: result.problem.code,
          httpStatus: result.problem.status,
        });
        return;
      }
      setRejectOpen(false);
      setConflict({
        label: writeLabels[name],
        current: { status: fresh?.status ?? current?.currentStatus ?? "", version: fresh?.version ?? current?.currentVersion ?? 0 },
        requestId: result.requestId,
        code: result.problem.code,
        status: result.problem.status,
      });
      return;
    }
    if (name === "reject" && resultKind === "invalid-input" && result.problem?.code === "INVALID_INPUT") {
      setRejectError(result.problem.errors.find((error) => error.field === "/note")?.message ?? result.problem.detail ?? result.problem.title ?? null);
      return;
    }
    if (resultKind === "invalid-input" && result.problem?.code === "INVALID_INPUT") {
      setDialog(null);
      const found = poServerErrors(result.problem.errors, lines);
      if (!hasPoErrors(found)) {
        const fallback = result.problem.detail || result.problem.title;
        if (fallback) found.other.push(fallback);
      }
      setErrors(found);
      if (found.supplier) document.getElementById(supplierSelectId)?.focus();
      else {
        const first = lines.find((line) => found.quantities[line.key] !== undefined || found.costs[line.key] !== undefined);
        if (first) document.getElementById(found.quantities[first.key] !== undefined ? `po-quantity-${first.key}` : `po-cost-${first.key}`)?.focus();
      }
      return;
    }
    setDialog(null);
    // 반려 요청의 결과를 모르거나 보내지 못했다: 대화상자를 닫고 위의 알림이 말한다(입력을 잠그고 [결과 확인]이 한 번 확인한다).
    setRejectOpen(false);
  }

  // 저장과 확정에 앞선 화면 검사: 공급처, 품목, 수량, 단가. 하나라도 있으면 아무것도 보내지 않고 누른 버튼에 포커스를 둔다(#56).
  function check(): boolean {
    setSubmitted(true);
    const found = poClientErrors(supplierId, lines);
    setErrors(found);
    if (hasPoErrors(found)) {
      const blocked: string[] = [];
      if (found.supplier) blocked.push(supplierSelectId);
      for (const line of lines) {
        if (found.quantities[line.key] !== undefined) blocked.push(`po-quantity-${line.key}`);
        if (found.costs[line.key] !== undefined) blocked.push(`po-cost-${line.key}`);
      }
      validation.fail(problemSentence(found, lines), blocked, poErrorCount(found));
      return false;
    }
    validation.clear();
    return true;
  }

  async function save() {
    if (locked || !check() || !supplierId) return;
    setConflict(null);
    if (po === null) await handle("create", await writes.create.submit(poRequestBody(supplierId, lines)));
    else await handle("update", await writes.update.submit(poRequestBody(supplierId, lines, po.version)));
  }

  async function submitOrder() {
    if (locked || po === null) return;
    setConflict(null);
    await handle("submit", await writes.submit.submit({ version: po.version }));
  }

  async function decide(name: "approve" | "withdraw") {
    if (locked || po === null) return;
    setConflict(null);
    await handle(name, await writes[name].submit({ version: po.version }));
  }

  async function reject(note: string) {
    if (locked || po === null) return;
    setConflict(null);
    setRejectError(null);
    await handle("reject", await writes.reject.submit(rejectBody(po.version, note)));
  }

  async function confirmDialog(name: "delete" | "cancel" | "close") {
    if (locked || po === null) return;
    setConflict(null);
    await handle(name, await writes[name].submit({ version: po.version }));
  }

  async function recheck() {
    if (!shownName || !shown) return;
    await handle(shownName, await shown.recheck());
  }

  const changed = po === null ? lines.length > 0 || supplierId !== null : isPoChanged(po, supplierId, lines);
  const dirty = editable && changed && !unconfirmed;
  const sendingSave = sending === "create" || sending === "update";

  // 입력을 고치면 그 칸의 서버 문장을 지운다. 저장을 시도한 뒤에는 화면 검사가 남은 문제를 따라간다.
  function editedLine(key: string) {
    setErrors((previous) => {
      if (previous.quantities[key] === undefined && previous.costs[key] === undefined) return previous;
      const quantities = { ...previous.quantities };
      const costs = { ...previous.costs };
      delete quantities[key];
      delete costs[key];
      return { ...previous, quantities, costs };
    });
  }

  const problems: InputProblem[] = useMemo(() => problemList(errors, lines, { supplier: supplierSelectId }), [errors, lines, supplierSelectId]);
  const showSummary = problems.length >= 2 && submitted;

  // ---- 그리기 ----
  const title = po ? (
    <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
      <span>
        발주 <span className="font-mono">{po.poNo}</span>
      </span>
      <StatusBadge status={purchaseOrderBadgeStatus(po.status)} />
    </span>
  ) : (
    "발주 작성"
  );

  const primary = editable ? (
    po === null ? (
      <Button type="submit" form={formId} variant="primary" loading={sendingSave} loadingLabel="저장 중" disabled={unconfirmed} className="min-w-30 max-md:min-w-36">
        초안 저장
      </Button>
    ) : changed ? (
      <>
        <Button
          type="button"
          onClick={() => {
            setLines(poLinesFromDetail(po.lines));
            setSupplierId(po.supplier.id);
            setErrors(noPoErrors);
            setSubmitted(false);
            validation.clear();
          }}
          disabled={locked}
        >
          수정 취소
        </Button>
        <Button type="submit" form={formId} variant="primary" loading={sendingSave} loadingLabel="저장 중" disabled={unconfirmed} className="min-w-30">
          초안 저장
        </Button>
      </>
    ) : (
      <>
        <Button type="button" variant="danger" onClick={() => setDialog("delete")} disabled={locked}>
          초안 삭제
        </Button>
        {/* 라벨만 서버가 알려 준 필요 여부를 따른다. 확정할지 승인을 기다릴지는 submit이 서버에서 판정한다(2절). */}
        <Button type="button" variant="primary" onClick={() => void submitOrder()} loading={sending === "submit"} loadingLabel={po.requiresApproval ? "요청 중" : "확정 중"} disabled={unconfirmed} className="min-w-30">
          {po.requiresApproval ? "승인 요청" : "발주 확정"}
        </Button>
      </>
    )
  ) : canWrite && po && (po.status === "ORDERED" || po.status === "PARTIALLY_RECEIVED") ? (
    <>
      {po.status === "ORDERED" ? (
        <Button type="button" variant="danger" onClick={() => setDialog("cancel")} disabled={locked}>
          발주 취소
        </Button>
      ) : (
        <Button type="button" onClick={() => setDialog("close")} disabled={locked}>
          잔량 종료
        </Button>
      )}
      {/* 품목 행마다 버튼을 두지 않고 이 버튼 하나가 S04의 발주 품목 선택을 연다(DR-3). */}
      <Button type="button" variant="primary" onClick={() => setHref(receiptFromPoHref(orgId, po.id))} disabled={locked || href !== null}>
        입고 등록
      </Button>
    </>
  ) : po?.status === "PENDING_APPROVAL" && (canApprove || canWrite) ? (
    <>
      {/* 작성 역할의 [철회]는 보조다. 관리자는 [반려] · [승인]을 보고, 자기가 요청한 발주일 때만 [철회]도 본다(승인과 철회가 겹치면 서버가 한쪽만 통과시킨다). */}
      {canWrite && (!canApprove || po.submittedBy?.userId === userId) && (
        <Button type="button" onClick={() => void decide("withdraw")} loading={sending === "withdraw"} loadingLabel="철회 중" disabled={locked} className="max-md:min-w-0 max-md:flex-1">
          철회
        </Button>
      )}
      {canApprove && (
        <>
          <Button ref={rejectButtonRef} type="button" variant="danger" onClick={() => { setRejectError(null); setRejectConflict(null); setRejectOpen(true); }} disabled={locked} className="max-md:min-w-0 max-md:flex-1">
            반려
          </Button>
          <Button type="button" variant="primary" onClick={() => void decide("approve")} loading={sending === "approve"} loadingLabel="승인 중" disabled={locked} className="min-w-24 max-md:min-w-0 max-md:flex-1">
            승인
          </Button>
        </>
      )}
    </>
  ) : canWrite && (po?.status === "CANCELLED" || po?.status === "REJECTED") ? (
    <Button asChild variant="primary" className="max-md:min-w-0 max-md:flex-1">
      <a href={purchaseOrderNewHref(orgId, po.id)}>다시 작성</a>
    </Button>
  ) : undefined;

  const actions = primary ? (
    <div data-bottom-bar className="bottom-bar flex items-center gap-2 max-md:justify-between">
      {editable && po !== null && changed && (
        <span className="hidden text-caption text-muted max-md:inline">저장 후 확정할 수 있습니다</span>
      )}
      {primary}
    </div>
  ) : undefined;

  return (
    <div className="flex min-w-0 max-w-items flex-col gap-6 max-md:gap-4">
      <DirtyGuard dirty={dirty} leaving={href !== null} summary={poLeaveSummary(lines.length)} />
      <BackLink orgId={orgId} />
      <PageHead title={title} sticky actions={actions} />

      <div className="flex min-w-0 flex-col gap-4">
        {po && editable && (
          <p className="text-caption text-muted">
            {changed ? "저장하지 않은 수정이 있습니다 · " : "저장됨 · "}
            {`버전 ${po.version} · `}
            <KoreaTime value={po.updatedAt} style="list" />
            {changed && " · 확정은 마지막으로 저장한 버전에서 진행됩니다"}
          </p>
        )}
        {po && !editable && <StatusLine po={po} />}

        {receiptFlash && (
          <InlineAlert ref={flashRef} tabIndex={-1} tone="success" data-slot="po-receipt-saved" title={`${receiptFlash.sku} ${formatCount(receiptFlash.quantity)}개를 입고했습니다`}>
            {receiptFlash.receiptNo ? `${receiptFlash.receiptNo} · ` : ""}
            {`이 품목의 잔량은 ${formatCount(receiptFlash.remaining)}개입니다. `}
            {receiptFlash.status === "RECEIVED" ? "모든 품목을 입고해 발주가 입고 완료됐습니다." : "발주는 일부 입고 상태입니다."}
          </InlineAlert>
        )}
        {conflict && <ConflictAlert conflict={conflict} alertRef={alertRef} onShow={() => document.getElementById("page-title")?.focus()} />}
        {state?.status === "settled" && kind === "csrf-failed" && <CsrfAlert onResubmit={() => void save()} loading={false} />}
        {showSummary && kind !== "invalid-input" && <InvalidInputAlert problems={problems} local onGo={(id) => document.getElementById(id)?.focus()} />}
        {kind === "invalid-input" && problems.length > 0 && (
          <InvalidInputAlert problems={problems} requestId={outcome?.requestId} onGo={(id) => document.getElementById(id)?.focus()} />
        )}
        {state?.status === "settled" && kind === "storage-busy" && <StorageBusyAlert alertRef={alertRef} label={shownName ? writeLabels[shownName] : ""} requestId={outcome?.requestId} order={shownName !== "create" && shownName !== "update"} />}
        {state?.status === "settled" && kind === "not-sent" && <NotSentAlert alertRef={alertRef} label={shownName ? writeLabels[shownName] : ""} order={shownName !== "create" && shownName !== "update"} />}
        {state?.status === "settled" && (kind === "rejected" || (kind === "business-conflict" && outcome?.problem?.code !== "PO_STATE_CONFLICT")) && (
          <RejectedAlert alertRef={alertRef} detail={outcome?.problem?.detail} requestId={outcome?.requestId} code={outcome?.problem?.code} status={outcome?.problem?.status} />
        )}
        {(state?.status === "settled" || state?.status === "unconfirmed") && kind === "key-conflict" && shownName && (
          <KeyConflictAlert
            alertRef={alertRef}
            label={writeLabels[shownName]}
            verb={keyVerbs[shownName]}
            href={purchaseOrdersListHref(orgId)}
            requestId={outcome?.requestId}
            code={outcome?.problem?.code}
            status={outcome?.problem?.status}
          />
        )}
        {unconfirmed && kind !== "key-conflict" && pendingInfo && shownName && (
          <PendingOrderAlert
            alertRef={alertRef}
            label={writeLabels[shownName]}
            sentAt={pendingInfo.sentAt}
            requestId={pendingInfo.requestId}
            canRecheck={pendingInfo.canRecheck}
            checking={checking}
            notSent={kind === "not-sent"}
            onRecheck={() => void recheck()}
            locked={{
              open: "결과를 확인할 때까지 이 발주는 고칠 수 없습니다. [결과 확인]으로 한 번 확인할 수 있습니다.",
              used: "결과 확인은 한 번 썼고, 이 발주는 계속 고칠 수 없습니다. 요청 ID를 관리자에게 알려 주세요.",
            }}
          />
        )}

        {po && (po.status === "CANCELLED" || po.status === "CLOSED") && <TerminalNote po={po} />}
        {po && po.status === "PENDING_APPROVAL" && <PendingNote po={po} canApprove={canApprove} />}
        {po && po.status === "REJECTED" && <RejectedNote po={po} />}

        {editable ? (
          <form
            id={formId}
            noValidate
            aria-busy={sendingSave || href !== null || undefined}
            onSubmit={(event) => {
              event.preventDefault();
              void save();
            }}
            className="flex min-w-0 flex-col gap-6"
          >
            <div className="flex max-w-96 flex-col gap-2" data-shake>
              <label htmlFor={supplierSelectId} className="text-label text-muted">
                공급처 <span className="ml-1 font-normal text-subtle">필수</span>
              </label>
              <div className="relative">
                <select
                  id={supplierSelectId}
                  value={supplierId ?? ""}
                  disabled={locked || href !== null}
                  aria-invalid={errors.supplier ? true : undefined}
                  aria-describedby={errors.supplier ? supplierErrorId : undefined}
                  onChange={(event) => {
                    setSupplierId(event.target.value || null);
                    setErrors((previous) => ({ ...previous, supplier: null }));
                  }}
                  className="min-h-9 w-full appearance-none rounded-sm border border-control bg-surface-1 pr-8 pl-3 text-body text-default transition-colors hover:border-control-hover focus-visible:border-control-hover focus-visible:focus-ring aria-invalid:border-invalid disabled:border-hairline disabled:bg-canvas disabled:text-disabled pointer-coarse:min-h-11 max-md:min-h-11 max-md:text-panel-title"
                >
                  <option value="">공급처를 고르세요</option>
                  {supplierOptions.map((option) => (
                    <option key={option.id} value={option.id}>
                      {option.name}
                    </option>
                  ))}
                </select>
                <SelectChevron />
              </div>
              {errors.supplier && (
                <p id={supplierErrorId} className="text-caption text-danger-text">
                  {errors.supplier}
                </p>
              )}
              {suppliers.isError && <p className="text-caption text-danger-text">공급처 목록을 불러오지 못했습니다. 화면을 다시 열어 주세요.</p>}
              {suppliers.data && suppliers.data.count === 0 && (
                <p className="text-caption text-muted">
                  사용 중인 공급처가 없습니다. <a href={`/o/${encodeURIComponent(orgId)}/suppliers`}>공급처 화면</a>에서 먼저 등록하세요.
                </p>
              )}
            </div>
            <PoLinesEditor
              lines={lines}
              onChange={setLines}
              errors={errors}
              locked={locked || href !== null}
              onEdit={editedLine}
              approvalNote={po && !changed && po.requiresApproval === false && po.approvalThreshold !== null ? "승인 기준 이하라 승인 없이 발주됩니다" : undefined}
            />
            <p role="status" aria-live="polite" className="sr-only">
              {sendingSave || href !== null ? "초안을 저장하는 중입니다" : ""}
            </p>
            <ValidationLive announcement={validation.announcement} />
          </form>
        ) : po ? (
          <ReadOnlyBody po={po} narrow={narrow} />
        ) : null}
      </div>

      {po && !editable && (
        <>
          <ReceiptsSection po={po} orgId={orgId} />
          <HistorySection po={po} orgId={orgId} narrow={narrow} />
        </>
      )}

      {po && canApprove && (
        <RejectDialog
          open={rejectOpen}
          po={po}
          sending={sending === "reject"}
          serverError={rejectError}
          conflict={rejectConflict}
          onSubmit={(note) => void reject(note)}
          onOpenChange={(next) => {
            setRejectOpen(next);
            if (!next) {
              setRejectError(null);
              setRejectConflict(null);
            }
          }}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            rejectButtonRef.current?.focus();
          }}
        />
      )}

      {po && dialog && (
        <ConfirmDialog
          kind={dialog}
          po={po}
          sending={sending === dialog}
          onCancel={() => setDialog(null)}
          onConfirm={() => void confirmDialog(dialog)}
        />
      )}
    </div>
  );
}

// 「공급처 필수」 칸의 화살표는 장식이다(필터 막대의 선택 상자와 같다).
export function SelectChevron() {
  return (
    <svg aria-hidden="true" viewBox="0 0 16 16" width="16" height="16" className="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-muted" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
      <path d="M4 6l4 4 4-4" />
    </svg>
  );
}

function problemSentence(errors: PoErrors, lines: readonly PoLine[]): string {
  return problemList(errors, lines, { supplier: "" })
    .map((problem) => `${problem.label}: ${problem.message}`)
    .join(". ");
}

function problemList(errors: PoErrors, lines: readonly PoLine[], ids: { supplier: string }): InputProblem[] {
  const list: InputProblem[] = [];
  if (errors.supplier) list.push({ label: "공급처", message: errors.supplier, fieldId: ids.supplier || undefined });
  if (errors.list) list.push({ label: "품목", message: errors.list });
  for (const line of lines) {
    if (errors.quantities[line.key] !== undefined) list.push({ label: `${line.sku} 수량`, message: errors.quantities[line.key], fieldId: `po-quantity-${line.key}` });
    if (errors.costs[line.key] !== undefined) list.push({ label: `${line.sku} 단가`, message: errors.costs[line.key], fieldId: `po-cost-${line.key}` });
  }
  for (const message of errors.other) list.push({ label: "발주", message });
  return list;
}

// 상태 줄(머리 아래 둘째 줄, 읽기 전용): 「버전 5 · 발주 12-11 14:05」와 공급처 줄.
function StatusLine({ po }: { po: Detail }) {
  // 입고가 있으면 마지막 입고 시각이다(SB-ERP-S16-1440-partial: 「마지막 입고 12-10 16:22」, -received: 「입고 완료 12-09 11:08」). 종결과 취소가 우선한다.
  const lastReceipt = po.receipts[0]?.receivedAt;
  const receiving = lastReceipt !== undefined && (po.status === "PARTIALLY_RECEIVED" || po.status === "RECEIVED");
  // 승인 대기는 요청 시각, 반려는 반려 시각이다(SB-ERP-S16-1440-pending, -rejected 「버전 4 · 승인 요청 12-11 17:40」). 승인한 발주는 승인 시각이 발주 시각이다.
  const at =
    po.status === "REJECTED"
      ? (po.rejectedAt ?? po.createdAt)
      : po.status === "PENDING_APPROVAL"
        ? (po.submittedAt ?? po.createdAt)
        : (po.closedAt ?? po.cancelledAt ?? (receiving ? lastReceipt : null) ?? po.orderedAt ?? po.createdAt);
  const word =
    po.status === "REJECTED"
      ? "반려"
      : po.status === "PENDING_APPROVAL"
        ? "승인 요청"
        : po.closedAt ? "종결" : po.cancelledAt ? "취소" : receiving ? (po.status === "RECEIVED" ? "입고 완료" : "마지막 입고") : po.orderedAt ? "발주" : "작성";
  return (
    <div className="flex flex-col gap-1">
      <p className="text-caption text-muted">
        {`버전 ${po.version} · ${word} `}
        <KoreaTime value={at} style="list" />
      </p>
      <p className="text-body text-default" data-slot="po-supplier">
        <span className="text-label text-muted">공급처</span> <span className="ml-2 text-strong">{po.supplier.name}</span>
      </p>
    </div>
  );
}

// 승인 대기의 상태 안내 줄(DR-1 2층, info). 관리자에게는 요청자와 합계, 기준을 말하고 작성자에게는 기다리는 중이라는 안내다. 숫자와 행위자는 서버 값이다.
function PendingNote({ po, canApprove }: { po: Detail; canApprove: boolean }) {
  const requester = po.submittedBy?.displayName ?? "누군가";
  if (!canApprove) {
    return (
      <InlineAlert tone="info" title="승인 대기 중입니다" data-slot="po-pending-note">
        {po.submittedAt && <KoreaTime value={po.submittedAt} style="list" />}에 승인을 요청했습니다. 승인자가 처리하기 전에는 품목과 단가를 고칠 수 없습니다. 고치려면 [철회]로 초안으로 되돌리세요.
      </InlineAlert>
    );
  }
  // 390px(SB-ERP-S16-390-approval)은 합계 금액을 빼고 「합계가 승인 기준 N원을 넘었습니다.」로 줄인다.
  const threshold = po.approvalThreshold;
  return (
    <InlineAlert tone="info" title="승인 요청을 기다리고 있습니다" data-slot="po-pending-note">
      {requester}{subjectParticle(requester)} {po.submittedAt && <KoreaTime value={po.submittedAt} style="list" />}에 승인을 요청했습니다.
      {threshold !== null && (
        <>
          <span className="max-md:hidden">{` 합계 ${formatCount(po.totalAmount)}원이 승인 기준 ${formatCount(threshold)}원을 넘었습니다.`}</span>
          <span className="md:hidden">{` 합계가 승인 기준 ${formatCount(threshold)}원을 넘었습니다.`}</span>
        </>
      )}
      <span className="max-md:hidden"> 승인하면 바로 발주됩니다.</span>
    </InlineAlert>
  );
}

// 반려의 안내(warning): 사유는 사용자가 쓴 글이라 줄바꿈 없이 한 문단으로 읽는다.
function RejectedNote({ po }: { po: Detail }) {
  const rejecter = po.rejectedBy?.displayName ?? "누군가";
  return (
    <InlineAlert tone="warning" title="반려됐습니다" data-slot="po-rejected-note">
      {rejecter}{subjectParticle(rejecter)} {po.rejectedAt && <KoreaTime value={po.rejectedAt} style="list" />}에 반려했습니다. {po.rejectNote ? `사유: ${po.rejectNote}${/[.!?]$/.test(po.rejectNote) ? "" : "."} ` : ""}확인 후 다시 작성하세요.
    </InlineAlert>
  );
}

// 상태 안내 줄(DR-1 2층): 취소됨과 종결에만 있다(info). 행위자와 시각은 서버 값이다.
function TerminalNote({ po }: { po: Detail }) {
  if (po.status === "CANCELLED") {
    const cancelledBy = po.cancelledBy?.displayName ?? "누군가";
    return (
      <InlineAlert tone="info" title="취소된 발주입니다" data-slot="po-terminal-note">
        {cancelledBy}{subjectParticle(cancelledBy)} {po.cancelledAt && <KoreaTime value={po.cancelledAt} style="list" />}에 취소했습니다. 입고가 하나도 없어 취소할 수 있었습니다.
      </InlineAlert>
    );
  }
  const remaining = po.lines.reduce((sum, line) => sum + line.remainingQuantity, 0);
  const closedBy = po.closedBy?.displayName ?? "누군가";
  return (
    <InlineAlert tone="info" title="잔량을 종료했습니다" data-slot="po-terminal-note">
      {closedBy}{subjectParticle(closedBy)} {po.closedAt && <KoreaTime value={po.closedAt} style="list" />}에 잔량 종료를 눌렀습니다. 남은 수량 {formatCount(remaining)}개는 입고하지 않습니다. 입고한 내역은 아래에 그대로 남아 있습니다.
    </InlineAlert>
  );
}

function ConflictAlert({ conflict, alertRef, onShow }: { conflict: ConflictState; alertRef: React.Ref<HTMLDivElement>; onShow: () => void }) {
  const sentence = statusSentences[conflict.current.status] ?? "다른 곳에서 고쳐 버전이 달라졌습니다.";
  return (
    <InlineAlert
      ref={alertRef}
      tone="warning"
      data-slot="po-state-conflict-alert"
      title="다른 사람이 이 발주를 먼저 바꿨습니다"
      meta={<RequestMeta requestId={conflict.requestId} code={conflict.code} status={conflict.status} />}
      actions={<Button onClick={onShow}>최신 상태 보기</Button>}
    >
      <span className="inline-flex flex-wrap items-center gap-x-2">
        <span>현재 상태</span>
        {isBadge(conflict.current.status) && <StatusBadge status={purchaseOrderBadgeStatus(conflict.current.status)} />}
        <span>{`· 버전 ${conflict.current.version}`}</span>
      </span>
      <br />
      {`${sentence} 최신 상태를 다시 읽었습니다. ${conflict.label} 요청은 적용되지 않았습니다.`}
    </InlineAlert>
  );
}

function isBadge(status: string): status is Detail["status"] {
  return isPurchaseOrderStatus(status);
}

// 품목·대사 표(DR-1 3층, 읽기). 취소된 발주는 대사 대상이 아니라 입고 누계와 잔량 열이 없다. 숫자는 서버 값이다.
function ReadOnlyBody({ po, narrow }: { po: Detail; narrow: boolean }) {
  // 취소된 발주와 승인 대기, 반려된 발주는 대사 대상이 아니라 입고 누계와 잔량 열이 없다.
  const reconcile = !isNotReceivable(po.status);
  return (
    <section data-slot="po-lines" aria-labelledby="po-lines-title" className="flex min-w-0 flex-col gap-3">
      <h2 id="po-lines-title" className="text-section-title text-strong">{`품목 ${po.lines.length}개`}</h2>
      {narrow ? (
        <ul className="m-0 flex list-none flex-col gap-3 p-0">
          {po.lines.map((line) => (
            <li key={line.id} className="flex flex-col gap-1 rounded-md border border-panel bg-surface-1 p-3">
              <span className="font-mono text-mono text-strong">{line.product.sku}</span>
              <span className="text-body text-default">{line.product.name}</span>
              <span className="text-caption text-muted">
                {`발주 ${formatCount(line.quantity)}`}
                {reconcile && ` · 입고 ${formatCount(line.receivedQuantity)} · 잔량 ${formatCount(line.remainingQuantity)}`}
                {` · 단가 ${formatWon(line.unitCost)}`}
              </span>
              <span className="num text-body text-strong">{formatWon(line.lineAmount)}</span>
            </li>
          ))}
        </ul>
      ) : (
        <Table label="발주 품목">
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              <TableHead className="w-10" scope="col">#</TableHead>
              <TableHead scope="col">SKU</TableHead>
              <TableHead className="w-2/5" scope="col">상품</TableHead>
              <TableHead className="num" scope="col">발주</TableHead>
              {reconcile && <TableHead className="num" scope="col">입고 누계</TableHead>}
              {reconcile && <TableHead className="num" scope="col">잔량</TableHead>}
              <TableHead className="num" scope="col">단가</TableHead>
              <TableHead className="num" scope="col">금액</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {po.lines.map((line, index) => (
              <TableRow key={line.id} className="hover:bg-transparent">
                <TableCell className="text-muted">{index + 1}</TableCell>
                <TableCell className="font-mono text-mono-sm text-strong">{line.product.sku}</TableCell>
                <TableCell className="max-w-0 truncate" title={line.product.name}>{line.product.name}</TableCell>
                <TableCell className="num">{formatCount(line.quantity)}</TableCell>
                {reconcile && <TableCell className="num">{formatCount(line.receivedQuantity)}</TableCell>}
                {reconcile && (
                  <TableCell className={`num ${line.remainingQuantity === 0 ? "text-muted" : ""}`}>{formatCount(line.remainingQuantity)}</TableCell>
                )}
                <TableCell className="num">{formatWon(line.unitCost)}</TableCell>
                <TableCell className="num">{formatWon(line.lineAmount)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
      <div className="flex flex-col items-end gap-1 max-md:items-start" data-slot="po-total">
        <p className="flex items-baseline gap-3">
          <span className="text-label text-muted">합계</span>
          <span className="num text-num-key text-strong">{formatWon(po.totalAmount)}</span>
        </p>
        <p className="text-caption text-subtle">서버가 계산한 값 · {vatCaption}</p>
      </div>
    </section>
  );
}

// 연결된 입고(DR-1 4층, SB-ERP-S16-1440-partial 6번): 이 발주의 품목에 연결된 입고를 최근 순으로 보인다. 입고 번호는 재고 이력(S03)의 그 상품 이력으로 가는 링크이고,
// 입고 단가가 발주 단가와 다르면 숫자 옆에 차이를 text-muted로 알린다(정보용, 1-E). 숫자는 모두 서버 값이다. 390px에는 이 표가 없고 이력의 입고 행이 같은 정보를 준다(SB-ERP-S16-390-receiving).
function ReceiptsSection({ po, orgId }: { po: Detail; orgId: string }) {
  const rows = po.receipts;
  // 승인 대기와 반려된 발주에는 입고가 있을 수 없어 이 층을 그리지 않는다(SB-ERP-S16-1440-pending 8번).
  if (po.status === "PENDING_APPROVAL" || po.status === "REJECTED") return null;
  return (
    <section data-slot="po-receipts" aria-labelledby="po-receipts-title" className="flex min-w-0 flex-col gap-3 max-md:hidden">
      <h2 id="po-receipts-title" className="flex items-baseline gap-3 text-section-title text-strong">
        연결된 입고
        {rows.length > 0 && <span className="text-label font-normal text-muted">{`${formatCount(rows.length)}건`}</span>}
      </h2>
      {rows.length === 0 ? (
        <p className="text-muted">아직 연결된 입고가 없습니다.</p>
      ) : (
        <Table label="연결된 입고">
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              <TableHead className="w-44" scope="col">입고 번호</TableHead>
              <TableHead className="w-36" scope="col">일시</TableHead>
              <TableHead className="w-28" scope="col">입고자</TableHead>
              <TableHead className="w-2/5" scope="col">상품</TableHead>
              <TableHead className="num" scope="col">수량</TableHead>
              <TableHead className="num" scope="col">입고 단가</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((row) => (
              <TableRow key={row.id} className="hover:bg-transparent">
                <TableCell className="font-mono text-mono-sm">
                  <a href={receiptDoneHref(orgId, row.product.sku, row.product.id)}>{row.receiptNo}</a>
                </TableCell>
                <TableCell className="text-muted">
                  <KoreaTime value={row.receivedAt} style="list" />
                </TableCell>
                <TableCell>{row.receivedBy?.displayName ?? "-"}</TableCell>
                <TableCell className="max-w-0 truncate" title={`${row.product.sku} ${row.product.name}`}>
                  <span className="font-mono text-mono-sm text-strong">{row.product.sku}</span> <span className="text-muted">{row.product.name}</span>
                </TableCell>
                <TableCell className="num">{formatCount(row.quantity)}</TableCell>
                <TableCell className="num">
                  {formatWon(row.unitCost)}
                  {row.unitCostDifference !== 0 && (
                    <span className="ml-2 text-caption text-muted" aria-label={`발주 단가와의 차이 ${row.unitCostDifference > 0 ? "+" : ""}${formatCount(row.unitCostDifference)}원`}>
                      {`(${row.unitCostDifference > 0 ? "+" : "-"}${formatCount(Math.abs(row.unitCostDifference))})`}
                    </span>
                  )}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </section>
  );
}

// 이력(DR-1 5층): 서버가 시각 오름차순으로 준 사건을 최근 순으로 쓴다. 열: 일시 · 구분 · 행위자 · 내용.
function HistorySection({ po, orgId, narrow }: { po: Detail; orgId: string; narrow: boolean }) {
  const rows = [...po.history].reverse();
  const productIdOf = (sku: string) => po.lines.find((line) => line.product.sku === sku)?.product.id ?? "";
  // 입고 완료가 된 발주에서는 가장 늦은 입고 행 끝에 「잔량 0, 입고 완료」를 붙인다(SB-ERP-S16-1440-received 6번).
  const lastReceivedIndex = rows.findIndex((event) => event.kind === "RECEIVED");
  return (
    <section data-slot="po-history" aria-labelledby="po-history-title" className="flex min-w-0 flex-col gap-3">
      <h2 id="po-history-title" className="text-section-title text-strong">이력</h2>
      {narrow ? (
        // 390px: 두 줄 목록이다(SB-ERP-S16-390-receiving). 첫 줄은 「구분 · 행위자 · 내용」, 둘째 줄은 일시이고 입고 번호는 앞을 줄여 쓴다.
        <ul className="m-0 flex list-none flex-col p-0">
          {rows.map((event, index) => (
            <li key={`${event.kind}-${index}`} className="flex flex-col gap-1 border-b border-hairline py-3 last:border-b-0">
              <p className="[overflow-wrap:anywhere]">
                <span className="text-body-strong text-strong">{historyKindLabel(event.kind)}</span>
                <span className="text-muted">
                  {event.by ? ` · ${event.by.displayName}` : ""}
                  {event.selfApproved ? " · 본인 승인" : ""}
                  {" · "}
                  {event.kind === "RECEIVED" && event.receipt ? (
                    <>
                      <a
                        className="font-mono text-mono-sm"
                        href={receiptDoneHref(orgId, event.receipt.sku, productIdOf(event.receipt.sku))}
                        aria-label={event.receipt.receiptNo}
                      >
                        {`RC-…${event.receipt.receiptNo.slice(-6)}`}
                      </a>
                      {` · ${historyReceiptText(event.receipt)}`}
                      {po.status === "RECEIVED" && index === lastReceivedIndex && " → 잔량 0, 입고 완료"}
                    </>
                  ) : (
                    historyContent(event, po)
                  )}
                </span>
              </p>
              <p className="text-caption text-muted">
                <KoreaTime value={event.at} style="list" />
              </p>
            </li>
          ))}
        </ul>
      ) : (
      <Table label="발주 이력">
        <TableHeader>
          <TableRow className="hover:bg-transparent">
            <TableHead className="w-40" scope="col">일시</TableHead>
            <TableHead className="w-28" scope="col">구분</TableHead>
            <TableHead className="w-40 max-md:hidden" scope="col">행위자</TableHead>
            <TableHead scope="col">내용</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((event, index) => (
            <TableRow key={`${event.kind}-${index}`} className="hover:bg-transparent">
              <TableCell className="text-muted">
                <KoreaTime value={event.at} style="list" />
              </TableCell>
              <TableCell className="text-strong">{historyKindLabel(event.kind)}</TableCell>
              <TableCell className="max-md:hidden">
                {event.by?.displayName ?? "-"}
                {event.selfApproved && <span className="ml-1 text-caption text-muted">· 본인 승인</span>}
              </TableCell>
              <TableCell>
                <span className="md:hidden text-muted">{event.by ? `${event.by.displayName} · ` : ""}</span>
                {event.kind === "RECEIVED" && event.receipt ? (
                  <>
                    <a className="font-mono text-mono-sm" href={receiptDoneHref(orgId, event.receipt.sku, productIdOf(event.receipt.sku))}>
                      {event.receipt.receiptNo}
                    </a>
                    {` · ${historyReceiptText(event.receipt)}`}
                    {po.status === "RECEIVED" && index === lastReceivedIndex && " → 잔량 0, 입고 완료"}
                  </>
                ) : (
                  historyContent(event, po)
                )}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      )}
    </section>
  );
}

const dialogWords = {
  delete: { title: (no: string) => `초안 ${no}${objectParticle(no)} 삭제할까요?`, body: "삭제한 초안은 되살릴 수 없습니다. 입력한 품목이 모두 사라집니다. 재고에는 영향이 없습니다.", confirm: "초안 삭제", busy: "삭제 중", variant: "danger" as const },
  cancel: { title: (no: string) => `발주 ${no}${objectParticle(no)} 취소할까요?`, body: "입고가 하나도 없어 취소할 수 있습니다. 취소한 발주는 되살릴 수 없고, 같은 품목으로 새 발주를 다시 작성할 수 있습니다.", confirm: "발주 취소", busy: "취소 중", variant: "danger" as const },
  close: { title: (no: string) => `발주 ${no}의 잔량을 종료할까요?`, body: "남은 수량은 입고하지 않기로 하고 발주를 종결합니다. 입고한 내역은 그대로 남고 되돌릴 수 없습니다.", confirm: "잔량 종료", busy: "종료 중", variant: "primary" as const },
};

// 초안 삭제, 발주 취소, 잔량 종료의 확인(AlertDialog, 390px도 같은 알림 대화상자). 열면 포커스는 [돌아가기]다.
function ConfirmDialog({ kind, po, sending, onCancel, onConfirm }: { kind: "delete" | "cancel" | "close"; po: Detail; sending: boolean; onCancel: () => void; onConfirm: () => void }) {
  const words = dialogWords[kind];
  const back = useRef<HTMLButtonElement>(null);
  return (
    <AlertDialog open onOpenChange={(open) => !open && !sending && onCancel()}>
      <AlertDialogContent
        data-slot="po-confirm-dialog"
        aria-busy={sending || undefined}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          back.current?.focus();
        }}
        onEscapeKeyDown={(event) => {
          if (sending) event.preventDefault();
        }}
      >
        <DialogHeader>
          <AlertDialogTitle>{words.title(po.poNo)}</AlertDialogTitle>
        </DialogHeader>
        <DialogBody>
          <AlertDialogDescription>{words.body}</AlertDialogDescription>
        </DialogBody>
        <DialogFooter>
          <AlertDialogCancel ref={back} aria-disabled={sending || undefined} onClick={(event) => sending && event.preventDefault()}>
            돌아가기
          </AlertDialogCancel>
          <Button variant={words.variant} onClick={() => !sending && onConfirm()} loading={sending} loadingLabel={words.busy} className="min-w-28">
            {words.confirm}
          </Button>
        </DialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

export { poMaxLines };
