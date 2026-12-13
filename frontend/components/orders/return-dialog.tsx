"use client";

import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { CircleAlert, X } from "lucide-react";
import { Quantity } from "@/components/data/quantity";
import { Icon } from "@/components/icon";
import { RequestMeta } from "@/components/write-alerts";
import { useNarrow } from "@/components/use-narrow";
import { InlineAlert } from "@/components/ui/alert";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Radio, RadioGroup } from "@/components/ui/radio";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ValidationLive, shakeFields, useValidationFeedback } from "@/components/validation-feedback";
import type { OrderDetail as Order } from "@/lib/erp";
import { formatCount } from "@/lib/format";
import {
  checkReturnReason,
  cleanReturnInput,
  initialReturnValues,
  planReturn,
  returnLeaveSentence,
  returnLeaveSummary,
  returnMessages,
  returnNoteMaxLength,
  returnReasonLabels,
  returnReasonOptions,
  returnRequestBody,
  returnableOf,
  type ReturnReasonValue,
  type ReturnRow,
} from "@/lib/returns";
import { cn } from "@/lib/utils";
import { StateConflictPanel, type StateConflictView } from "./cancel-dialog";

// ERP-S17 반품 등록(2.0 I-5, 화면정의서 ERP-S17, SB-ERP-S17-1440 / -390, SB-09-1 입력 폐기, 계획 7절, 7-B~7-G).
// ERP-S07의 출고된 주문(SHIPPED, PARTIALLY_SHIPPED, CLOSED)에서 ADMIN과 WAREHOUSE가 [반품 등록]으로 연다. 768px 이상은 대화상자(최대 560px), 그보다 좁으면 닫기 버튼과
// 아래쪽 [돌아가기]·[반품 등록] 바가 있는 전체 화면 시트다(품목은 표 대신 카드). 열면 포커스는 [돌아가기]다(안전한 버튼, Pass 6). scrim을 눌러도 닫히지 않는다.
// 품목마다 「반품 수량」 칸이 있고 기본값은 0, 최대는 「가능」(= 출고 - 이미 반품)이다. 칸은 inputmode=numeric이고 stepper가 없고 Enter는 제출이 아니다(Decisions 191).
// 가능이 0인 품목은 칸을 잠그고 「-」로 표에 남긴다. 사유는 필수 라디오(고객 변심, 불량·파손, 오배송, 기타)이고 메모는 선택이다(「기타」면 필수).
// 확인 요약 「재고 +n개 · 품목 m개」는 서버가 확인하기 전의 값이라 요약 상자 안에서만 쓴다(확인 전 숫자를 크게 그리지 않는다).
// [반품 등록]은 합계가 0이어도 disabled가 아니다: 누르면 첫 수량 칸으로 포커스가 가고 「반품할 수량을 입력하세요」를 보인다(#56). 가능 수량을 넘는 칸, 사유 미선택, 기타인데
// 메모가 빈 것도 서버로 보내지 않고 첫 오류 칸으로 포커스를 옮긴다.
// 서버가 먼저 반품한 사람이 있다고 알리면(409 RETURN_EXCEEDS_RETURNABLE이나 같은 주문의 ORDER_STATE_CONFLICT) 대화상자는 열어 둔 채 주문을 다시 읽고(입력값은 그대로, 넘는
// 칸은 오류) 맨 위에 warning 알림을 보인다(페이지의 훅이 notice를 준다). 입력이 있는데 닫으면 입력 폐기 확인(AlertDialog)을 거친다. 요청이 날아가는 동안은 닫을 수 없다.
// 버튼을 누른 뒤의 일(쓰기의 응답, 결과 미확정, 오류)은 여기가 아니라 훅(return-order.tsx)과 페이지가 그린다.

export type ReturnNotice = { token: number; sentence: string; requestId?: string; code?: string; status?: number };

export type ReturnDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  // 페이지가 가진 최신 주문(409 뒤에는 다시 읽은 주문). 품목과 수량은 이것에서 읽는다.
  order: Order;
  // 쓰기가 날아가는 중이다: 대화상자를 닫을 수 없고 입력과 버튼이 잠긴다.
  sending: boolean;
  // 다른 쓰기가 이 쓰기를 막고 있다(결과 미확정, 다른 탭): [반품 등록]이 disabled다.
  blocked: boolean;
  // 먼저 반품한 사람이 있다는 서버의 답. token이 바뀔 때마다 warning 알림을 보이고 넘는 칸을 오류로 보인다.
  notice: ReturnNotice | null;
  // 주문이 더는 반품할 수 있는 상태가 아니다(ORDER_STATE_CONFLICT의 현재 상태): 본문이 알림으로 바뀌고 [반품 등록]은 disabled다.
  conflict: StateConflictView | null;
  // [반품 등록]. 요청 본문(version, reason, note, lines)을 넘기고 페이지가 그대로 보낸다.
  onConfirm: (body: ReturnType<typeof returnRequestBody>) => void;
  onCloseAutoFocus: (event: Event) => void;
};

export function returnRowsOf(order: Order): ReturnRow[] {
  return order.lines.map((line) => ({
    id: line.id,
    sku: line.product.sku,
    name: line.product.name,
    shipped: line.shippedQuantity,
    returned: line.returnedQuantity,
  }));
}

function FieldError({ id, children }: { id: string; children: string }) {
  return (
    <p id={id} className="m-0 flex items-start gap-1 text-caption text-danger-text">
      <span className="flex h-4.5 items-center">
        <Icon icon={CircleAlert} />
      </span>
      {children}
    </p>
  );
}

const required = <span className="ml-1 font-normal text-subtle">필수</span>;
const optional = <span className="ml-1 font-normal text-subtle">선택</span>;

export function ReturnDialog({ open, onOpenChange, order, sending, blocked, notice, conflict, onConfirm, onCloseAutoFocus }: ReturnDialogProps) {
  const narrow = useNarrow();
  const idPrefix = useId();
  const back = useRef<HTMLButtonElement>(null);
  const validation = useValidationFeedback();
  const [values, setValues] = useState<Record<string, string>>({});
  const [reason, setReason] = useState<ReturnReasonValue | null>(null);
  const [note, setNote] = useState("");
  // [반품 등록]을 누른 적이 있다: 그 뒤에는 칸 아래 오류가 입력을 따라간다.
  const [submitted, setSubmitted] = useState(false);
  const [discardOpen, setDiscardOpen] = useState(false);
  const shownNotice = useRef<number | null>(null);

  const rows = returnRowsOf(order);
  const plan = planReturn(rows, values);
  const reasonErrors = checkReturnReason(reason, note);
  const total = plan.total;
  const dirty = total > 0 || reason !== null || note.trim() !== "";

  // 열 때마다 빈 입력으로 시작한다(수량 0, 사유 없음, 메모 없음).
  useEffect(() => {
    if (!open) return;
    setValues(initialReturnValues(returnRowsOf(order)));
    setReason(null);
    setNote("");
    setSubmitted(false);
    setDiscardOpen(false);
    validation.clear();
    shownNotice.current = null;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // 먼저 반품한 사람이 있다는 답: 입력값은 그대로 두고 넘는 칸을 오류로 보인다.
  useEffect(() => {
    if (!open || !notice || shownNotice.current === notice.token) return;
    shownNotice.current = notice.token;
    setSubmitted(true);
  }, [notice, open]);

  const quantityId = (rowId: string) => `${idPrefix}-return-qty-${rowId}`;
  const reasonId = `${idPrefix}-return-reason`;
  const noteId = `${idPrefix}-return-note`;
  const showNeedOne = submitted && plan.empty;
  const reasonError = submitted ? reasonErrors.reason : undefined;
  const noteError = submitted ? reasonErrors.note : undefined;
  const errors = submitted ? plan.errors : {};

  function requestClose() {
    if (sending) return;
    if (dirty && !conflict) {
      setDiscardOpen(true);
      return;
    }
    onOpenChange(false);
  }

  function type(rowId: string, text: string) {
    setValues((previous) => ({ ...previous, [rowId]: cleanReturnInput(text) }));
  }

  function focusField(id: string) {
    document.getElementById(id)?.focus();
  }

  function confirm() {
    if (sending || blocked || conflict) return;
    setSubmitted(true);
    const current = planReturn(rows, values);
    const problems = checkReturnReason(reason, note);
    const failedRows = rows.filter((row) => current.errors[row.id] !== undefined);
    const count = failedRows.length + (problems.reason ? 1 : 0) + (problems.note ? 1 : 0) + (current.empty ? 1 : 0);
    if (count > 0) {
      const summary = current.empty && failedRows.length === 0 ? returnMessages.needOne : `반품 입력을 확인하세요 (${count}곳)`;
      validation.fail(summary, [], count);
      // 첫 오류 칸으로 포커스(수량, 사유, 메모 순). 비어 있는 칸은 흔든다(#56).
      if (failedRows[0]) {
        focusField(quantityId(failedRows[0].id));
      } else if (current.empty) {
        const first = rows.find((row) => returnableOf(row) > 0);
        if (first) {
          focusField(quantityId(first.id));
          shakeFields([quantityId(first.id)]);
        }
      } else if (problems.reason) {
        focusField(`${reasonId}-first`);
        shakeFields([reasonId]);
      } else if (problems.note) {
        focusField(noteId);
        shakeFields([noteId]);
      }
      return;
    }
    validation.clear();
    onConfirm(returnRequestBody(order.version, reason as ReturnReasonValue, note, rows, current.quantities));
  }

  const subtitle: ReactNode = (
    <>
      <span className="font-mono text-mono">{order.orderNo}</span>
      {order.customer ? ` · ${order.customer.name}` : ""}
    </>
  );

  const quantityField = (row: ReturnRow, inlineError: boolean) => {
    const error = errors[row.id];
    return returnableOf(row) === 0 ? (
      <span className="text-muted">-</span>
    ) : (
      <div className="flex min-w-0 flex-col items-end gap-1">
        <div data-shake className="relative flex w-full items-center">
          <Input
            id={quantityId(row.id)}
            type="text"
            inputMode="numeric"
            autoComplete="off"
            aria-label={`${row.sku} 반품 수량`}
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? `${quantityId(row.id)}-error` : undefined}
            readOnly={sending}
            value={values[row.id] ?? ""}
            onChange={(event) => type(row.id, event.target.value)}
            onKeyDown={(event) => {
              // 수량 칸의 Enter는 제출이 아니다(제출은 [반품 등록]을 눌러서만, Pass 6).
              if (event.key === "Enter") event.preventDefault();
            }}
            className="num pr-8"
          />
          <span aria-hidden="true" className="pointer-events-none absolute right-3 text-caption text-subtle">
            개
          </span>
        </div>
        {error && inlineError && <FieldError id={`${quantityId(row.id)}-error`}>{error}</FieldError>}
      </div>
    );
  };

  const table = narrow ? (
    <ul aria-label="반품 품목" data-slot="return-quantity-list" className="m-0 flex list-none flex-col divide-y divide-hairline rounded-md border border-panel bg-surface-1 p-0">
      {rows.map((row) => (
        <li key={row.id} className="grid grid-cols-[minmax(0,1fr)_8.5rem] items-start gap-x-3 gap-y-1 px-3 py-3">
          <span className="grid min-w-0 gap-1">
            <span className="font-mono text-mono text-default">{row.sku}</span>
            <span className="text-caption text-muted">{row.name}</span>
            <span className="text-caption text-muted">{`출고 ${formatCount(row.shipped)} · 가능 ${formatCount(returnableOf(row))}`}</span>
          </span>
          <span className="flex min-h-11 items-center justify-end [&_input]:h-11">{quantityField(row, false)}</span>
          {errors[row.id] && (
            <div className="col-span-full flex justify-end">
              <FieldError id={`${quantityId(row.id)}-error`}>{errors[row.id]}</FieldError>
            </div>
          )}
        </li>
      ))}
    </ul>
  ) : (
    <Table label="반품 품목" className="min-h-0 min-w-0 [&_td]:align-top">
      <TableHeader>
        <TableRow className="hover:bg-transparent">
          <TableHead>SKU · 상품</TableHead>
          <TableHead className="num">출고</TableHead>
          <TableHead className="num">가능</TableHead>
          <TableHead className="num w-36">반품 수량</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((row) => (
          <TableRow key={row.id} className="hover:bg-transparent">
            <TableCell className="h-14 max-w-0 min-w-40 whitespace-normal">
              <span className="block font-mono text-mono text-default">{row.sku}</span>
              <span className="block truncate text-caption text-muted" title={row.name}>
                {row.name}
              </span>
            </TableCell>
            <TableCell className="num h-14 text-muted">{formatCount(row.shipped)}</TableCell>
            <TableCell className="num h-14">
              <Quantity value={returnableOf(row)} tone="strong" className="font-medium" />
            </TableCell>
            <TableCell className="num h-14 w-36 whitespace-normal">{quantityField(row, true)}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );

  const reasonField = (
    <div className="flex flex-col gap-2">
      <span id={`${reasonId}-label`} className="text-label text-muted">
        반품 사유 {required}
      </span>
      <RadioGroup
        id={reasonId}
        data-shake
        aria-labelledby={`${reasonId}-label`}
        aria-describedby={reasonError ? `${reasonId}-error` : undefined}
        className="flex-col gap-y-0"
      >
        {returnReasonOptions.map((option, index) => (
          <Radio
            key={option}
            id={index === 0 ? `${reasonId}-first` : undefined}
            name={`${idPrefix}-return-reason`}
            value={option}
            checked={reason === option}
            disabled={sending}
            onChange={() => setReason(option)}
          >
            {returnReasonLabels[option]}
          </Radio>
        ))}
      </RadioGroup>
      {reasonError && <FieldError id={`${reasonId}-error`}>{reasonError}</FieldError>}
    </div>
  );

  const noteField = (
    <div className="flex flex-col gap-2">
      <label htmlFor={noteId} className="text-label text-muted">
        메모 {reason === "OTHER" ? required : optional}
      </label>
      <div data-shake>
        <Input
          id={noteId}
          type="text"
          autoComplete="off"
          maxLength={returnNoteMaxLength + 16}
          placeholder="예: 포장이 뜯긴 채로 도착"
          readOnly={sending}
          aria-invalid={noteError ? true : undefined}
          aria-describedby={noteError ? `${noteId}-error` : undefined}
          value={note}
          onChange={(event) => setNote(event.target.value)}
          onKeyDown={(event) => {
            // 메모 칸의 Enter는 반품을 보내지 않는다(재고를 올리는 쓰기는 버튼을 눌러서만).
            if (event.key === "Enter") event.preventDefault();
          }}
        />
      </div>
      {noteError && <FieldError id={`${noteId}-error`}>{noteError}</FieldError>}
    </div>
  );

  const summary = (
    <p data-slot="return-summary" className="m-0 rounded-md border border-panel bg-surface-2 px-3 py-2 text-body text-default">
      <span className="text-muted">반품 요약 · </span>
      <span className="text-strong">{`재고 +${formatCount(total)}개`}</span>
      {` · 품목 ${formatCount(plan.lineCount)}개`}
      <span className="block text-caption text-muted">실재고와 판매 가능이 같은 수량만큼 늘어납니다. 예약은 바뀌지 않습니다.</span>
    </p>
  );

  const body = conflict ? (
    <StateConflictPanel conflict={conflict} action="return" />
  ) : (
    <>
      {notice && (
        <InlineAlert
          tone="warning"
          data-slot="return-quantity-conflict"
          title="반품 가능 수량이 줄었습니다"
          meta={<RequestMeta requestId={notice.requestId} code={notice.code} status={notice.status} />}
        >
          {notice.sentence}
        </InlineAlert>
      )}
      {table}
      {showNeedOne && (
        <p id={`${idPrefix}-return-need-one`} data-slot="return-need-one" className="m-0 flex items-start gap-1 text-caption text-danger-text">
          <span className="flex h-4.5 items-center">
            <Icon icon={CircleAlert} />
          </span>
          {returnMessages.needOne}
        </p>
      )}
      {reasonField}
      {noteField}
      {summary}
      <ValidationLive announcement={validation.announcement} />
    </>
  );

  const backButton = (
    <Button ref={back} onClick={requestClose} aria-disabled={sending || undefined} className={narrow ? "w-24 flex-none" : undefined}>
      돌아가기
    </Button>
  );
  const recordButton = (
    <Button
      variant="primary"
      onClick={confirm}
      loading={sending}
      loadingLabel="등록 중"
      disabled={blocked || conflict !== null}
      className={narrow ? "min-w-0 flex-1" : "min-w-32"}
    >
      반품 등록
    </Button>
  );

  const guard = (next: boolean) => {
    if (next) return;
    requestClose();
  };

  const focusBack = (event: Event) => {
    event.preventDefault();
    back.current?.focus();
  };

  const discard = (
    <AlertDialog open={discardOpen} onOpenChange={setDiscardOpen}>
      <AlertDialogContent>
        <DialogHeader>
          <AlertDialogTitle>입력한 내용을 버릴까요?</AlertDialogTitle>
        </DialogHeader>
        <DialogBody>
          <AlertDialogDescription>{returnLeaveSentence(returnLeaveSummary({ total, reason, note }))}</AlertDialogDescription>
        </DialogBody>
        <DialogFooter>
          <AlertDialogCancel>계속 입력</AlertDialogCancel>
          <AlertDialogAction
            variant="danger"
            onClick={() => {
              setDiscardOpen(false);
              onOpenChange(false);
            }}
          >
            입력 버리고 닫기
          </AlertDialogAction>
        </DialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );

  if (narrow) {
    return (
      <>
        <Sheet open={open} onOpenChange={guard}>
          <SheetContent
            side="bottom"
            data-slot="return-dialog"
            aria-busy={sending || undefined}
            onOpenAutoFocus={focusBack}
            onEscapeKeyDown={(event) => {
              if (sending) event.preventDefault();
            }}
            onCloseAutoFocus={onCloseAutoFocus}
          >
            <header className="flex shrink-0 items-start gap-2 border-b border-panel py-3 pr-2 pl-4">
              <div className="min-w-0 flex-1">
                <SheetTitle>반품 등록</SheetTitle>
                <SheetDescription className="mt-1 text-caption">{subtitle}</SheetDescription>
              </div>
              <Button variant="ghost" size="icon" aria-label="닫기" aria-disabled={sending || undefined} onClick={requestClose}>
                <Icon icon={X} />
              </Button>
            </header>
            <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-auto px-4 pt-4 pb-[calc(6rem+env(safe-area-inset-bottom,0px))]">{body}</div>
            <div className="bottom-bar flex items-center gap-2">
              {backButton}
              {recordButton}
            </div>
          </SheetContent>
        </Sheet>
        {discard}
      </>
    );
  }
  return (
    <>
      <Dialog open={open} onOpenChange={guard}>
        <DialogContent
          data-slot="return-dialog"
          aria-busy={sending || undefined}
          className={cn("max-h-[calc(100dvh-4rem)] max-w-140 overflow-hidden")}
          onOpenAutoFocus={focusBack}
          onEscapeKeyDown={(event) => {
            if (sending) event.preventDefault();
          }}
          onCloseAutoFocus={onCloseAutoFocus}
        >
          <DialogHeader className="shrink-0">
            <DialogTitle>반품 등록</DialogTitle>
            <DialogDescription className="text-caption">{subtitle}</DialogDescription>
          </DialogHeader>
          <DialogBody className="flex min-h-0 flex-1 flex-col gap-4 overflow-auto">{body}</DialogBody>
          <DialogFooter className="shrink-0">
            {backButton}
            {recordButton}
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {discard}
    </>
  );
}
