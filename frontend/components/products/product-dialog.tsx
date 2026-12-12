"use client";

import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode, type Ref } from "react";
import { CircleAlert, X } from "lucide-react";
import { CsrfAlert } from "@/components/access-state";
import { KoreaTime } from "@/components/data/time";
import { Icon } from "@/components/icon";
import { useNarrow } from "@/components/use-narrow";
import { ValidationLive, useValidationFeedback } from "@/components/validation-feedback";
import { InlineAlert } from "@/components/ui/alert";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { NotSentAlert, RejectedAlert, RequestMeta, StorageBusyAlert, KeyConflictAlert } from "@/components/write-alerts";
import { useShell } from "@/components/app-shell/shell-context";
import { parseProductRow, type ProductRow } from "@/lib/erp";
import { formatCount } from "@/lib/format";
import { cleanPriceInput, formatPriceInput, parsePrice, priceInputText } from "@/lib/money";
import { objectParticle, subjectParticle } from "@/lib/korean";
import {
  changedFields,
  isBlankName,
  isBlankSku,
  productLeaveSummary,
  productNameMaxLength,
  productsListHref,
  readSafetyStock,
  requiredMessages,
  safetyStockInputText,
  safetyStockMessages,
  skuMaxLength,
} from "@/lib/products";
import { useWrite, type UseWrite, type WriteOutcome } from "@/lib/use-write";
import { browserWriteStore } from "@/lib/write-store";

// ERP-S10 상품 등록·수정 (SB-ERP-S10-1440-create, -edit, -390, SB-09-1 입력 폐기, SB-09-2·SB-09-4 쓰기 결과, Decisions 155, 159).
//
// 768px 이상은 480px 대화상자, 그보다 좁으면 전체 화면 시트다(같은 칸과 같은 동작). 칸은 SKU와 상품명 둘이다.
//   등록   [등록]. 보내는 동안 입력과 [취소]가 잠기고 [등록]은 aria-busy, 라벨 「등록 중」. 열면 포커스는 SKU 칸이다.
//   수정   [저장]. 바뀐 칸만 보내고 바뀐 것이 없으면 보내지 않고 닫는다. 이력(입고, 주문 품목, 이동)이 있으면 SKU는 읽기 전용(점선, 포커스와
//          복사 가능)이고 도움말이 이유를 말한다. 열면 포커스는 첫 편집 칸(SKU가 잠겼으면 상품명)이다.
//   상태 줄(수정만) 현재 상태 배지와 [사용 안 함으로 바꾸기] 또는 [사용으로 바꾸기]. 누르면 바로 서버에 보낸다(저장과 따로).
//          예약이 남으면 409 PRODUCT_HAS_RESERVATION이고 이 대화상자 안의 warning 알림이다.
//   삭제(수정만, 이력이 없는 상품) 왼쪽 아래의 danger [삭제]가 확인 대화상자를 연 뒤 지운다.
//   필수 입력이 비면(Decisions 145, 146) 서버에 보내지 않고 포커스는 누른 버튼에 둔다. 칸의 테두리와 문구, assertive 알림, 빈 칸 흔들림이다.
//   입력이 있는데 닫으면(Esc, [취소], 닫기) 입력 폐기 확인(alertdialog)을 거친다.
// 서버의 400은 칸에 연결하고 첫 오류 칸에 포커스를 둔다. 409 SKU_ALREADY_EXISTS는 danger 알림과 칸 오류다. 그 밖의 쓰기 결과는 기존 알림이다
// (503 처리 안 됨, 보내지 못함, 키 충돌, 결과 미확인과 [결과 확인] 한 번).

export type ProductResult =
  | { kind: "created"; product: ProductRow | null }
  | { kind: "updated"; product: ProductRow | null }
  // active: the state that was asked for (the server's row may be unreadable; the screen then draws what was asked).
  | { kind: "toggled"; product: ProductRow | null; active: boolean }
  | { kind: "deleted"; product: ProductRow }
  // 404: the product is gone (deleted elsewhere). The screen reads the list again.
  | { kind: "missing"; product: ProductRow };

type Action = "created" | "updated" | "toggled" | "deleted";

type Props = {
  mode: "create" | "edit";
  product: ProductRow | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCloseAutoFocus: (event: Event) => void;
  onResult: (result: ProductResult) => void;
};

type ServerErrors = { sku?: string; name?: string; defaultPrice?: string; defaultCost?: string; safetyStock?: string; other: string[] };

const skuHelpText = "저장하면 대문자로 바뀌고, 이 조직 안에서 하나뿐이어야 합니다.";
const skuLockedText = "입고·주문 이력이 있어 SKU를 바꿀 수 없습니다.";
// 1.0 기능 7 (SB-ERP-S10-1440-price): the default selling price is optional; it only starts a new order draft's unit price.
const priceHelpText = "주문 초안에서 이 상품을 고르면 단가에 채워집니다. 비워 두면 주문마다 입력합니다.";
// The default purchase price is optional too; it starts the receipt form's purchase price (the server also takes it when a receipt leaves the price out).
const costHelpText = "입고 등록에서 이 상품을 고르면 매입 단가에 채워집니다. 비워 두면 입고마다 입력합니다.";

function readServerErrors(outcome: WriteOutcome): ServerErrors | null {
  const problem = outcome.problem;
  if (!problem || problem.code !== "INVALID_INPUT") return null;
  const errors: ServerErrors = { other: [] };
  for (const error of problem.errors) {
    if (error.field === "/sku" && errors.sku === undefined) errors.sku = error.message;
    else if (error.field === "/name" && errors.name === undefined) errors.name = error.message;
    else if (error.field === "/default_price" && errors.defaultPrice === undefined) errors.defaultPrice = error.message;
    else if (error.field === "/default_cost" && errors.defaultCost === undefined) errors.defaultCost = error.message;
    else if (error.field === "/safety_stock" && errors.safetyStock === undefined) errors.safetyStock = error.message;
    else if (error.message) errors.other.push(error.message);
  }
  if (
    errors.sku === undefined &&
    errors.name === undefined &&
    errors.defaultPrice === undefined &&
    errors.defaultCost === undefined &&
    errors.safetyStock === undefined &&
    errors.other.length === 0
  ) {
    const fallback = problem.detail || problem.title;
    if (fallback) errors.other.push(fallback);
  }
  return errors;
}

function FieldError({ id, children }: { id: string; children: string }) {
  return (
    <p id={id} role="alert" className="flex items-start gap-2 text-caption text-danger-text">
      <span className="flex h-4.5 items-center">
        <Icon icon={CircleAlert} />
      </span>
      {children}
    </p>
  );
}

function Field({ id, label, required = true, optionalLabel, help, helpId, error, errorId, children }: {
  id: string;
  label: string;
  required?: boolean;
  // 선택 칸의 표시(「(선택) · 원」). 「필수」 대신 라벨 옆에 쓴다.
  optionalLabel?: string;
  help?: ReactNode;
  helpId?: string;
  error?: string | null;
  errorId?: string;
  children: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-2">
      <label htmlFor={id} className="text-label text-muted">
        {label} {required && <span className="ml-1 font-normal text-subtle">필수</span>}
        {optionalLabel && <span className="ml-1 font-normal text-subtle">{optionalLabel}</span>}
      </label>
      {children}
      {error && errorId && <FieldError id={errorId}>{error}</FieldError>}
      {help && <p id={helpId} className="text-caption text-subtle">{help}</p>}
    </div>
  );
}

// 결과를 아직 모르는 쓰기(응답이 오지 않았다). 입력은 잠기고 [결과 확인]이 한 번 같은 키로 다시 확인한다(SB-09-4 2·3번과 같은 틀).
function PendingProductAlert({ action, sentAt, requestId, canRecheck, checking, notSent, onRecheck }: {
  action: string;
  sentAt: number;
  requestId?: string;
  canRecheck: boolean;
  checking: boolean;
  notSent: boolean;
  onRecheck: () => void;
}) {
  return (
    <InlineAlert
      tone="warning"
      data-slot="pending-product-alert"
      title={`${action} 결과를 아직 확인하지 못했습니다`}
      meta={
        <>
          {requestId && (
            <>
              <span>
                요청 ID <span className="font-mono text-mono-sm">{requestId}</span>
              </span>
              {" · "}
            </>
          )}
          <KoreaTime value={sentAt} style="seconds" />
        </>
      }
      actions={
        canRecheck ? (
          <Button onClick={onRecheck} loading={checking} loadingLabel="확인 중">
            결과 확인
          </Button>
        ) : undefined
      }
    >
      {action}이 반영됐는지 아직 모릅니다.{" "}
      {canRecheck
        ? "결과를 확인할 때까지 입력을 잠급니다. 처음 요청이 반영되지 않았으면 [결과 확인]을 누를 때 반영됩니다."
        : "결과 확인은 한 번 썼습니다. 요청 ID를 관리자에게 알려 주세요."}
      {notSent && <> 결과 확인 요청을 보내지 못했습니다. 연결 상태를 확인한 후 다시 누르세요.</>}
    </InlineAlert>
  );
}

export function ProductDialog({ mode, product, open, onOpenChange, onCloseAutoFocus, onResult }: Props) {
  const { organization, userId } = useShell();
  const orgId = organization.id;
  const narrow = useNarrow();
  const ids = { sku: useId(), skuHelp: useId(), skuError: useId(), name: useId(), nameError: useId(), price: useId(), priceHelp: useId(), priceError: useId(), cost: useId(), costHelp: useId(), costError: useId(), safety: useId(), safetyHelp: useId(), safetyError: useId(), status: useId() };
  const editing = mode === "edit" && product !== null;

  // 열 때마다 새로 시작한다(부모가 key로 다시 만든다). 수정은 서버가 준 행이 시작값이고, 상태 전환이 성공하면 돌려받은 행으로 바뀐다.
  const [current, setCurrent] = useState<ProductRow | null>(product);
  const [sku, setSku] = useState(product?.sku ?? "");
  const [name, setName] = useState(product?.name ?? "");
  // 기본 판매가: 천 단위 쉼표가 붙은 글자. 비면 기본 판매가 없음(null).
  const [priceText, setPriceText] = useState(priceInputText(product?.defaultPrice));
  const [priceBlurred, setPriceBlurred] = useState(false);
  // 기본 매입가: 기본 판매가와 같은 모양의 글자. 비면 기본 매입가 없음(null).
  const [costText, setCostText] = useState(priceInputText(product?.defaultCost));
  const [costBlurred, setCostBlurred] = useState(false);
  // 안전재고(2.0 기능 3): 천 단위 쉼표가 붙은 글자. 비우거나 0이면 사용 안 함(0)이다.
  const [safetyText, setSafetyText] = useState(safetyStockInputText(product?.safetyStock));
  const [safetyBlurred, setSafetyBlurred] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [serverErrors, setServerErrors] = useState<ServerErrors | null>(null);
  // 서버가 이 SKU를 이미 쓰는 상품이 있다고 했다(409). SKU 칸을 고치면 사라진다.
  const [skuTaken, setSkuTaken] = useState(false);
  const [discardOpen, setDiscardOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const validation = useValidationFeedback();

  const create = useWrite({ action: "product-create" });
  const update = useWrite({ action: "product-update", target: product?.id ?? "none" });
  const remove = useWrite({ action: "product-delete", target: product?.id ?? "none" });
  // 지금 화면이 말하는 쓰기. 가장 나중에 보낸 것의 결과가 알림이 된다. 아직 보내지 않았다면 결과를 모르는 채 저장된 요청이 있는 쪽이다
  // (등록은 대상이 없어 어느 상품의 대화상자에서도 보인다).
  const [lastUsed, setLastUsed] = useState<"create" | "update" | "delete">(mode === "create" ? "create" : "update");
  const hooks = { create, update, delete: remove } as const;
  const keys = ["create", "update", "delete"] as const;
  const activeKey = [lastUsed, ...keys.filter((key) => key !== lastUsed)].find((key) => hooks[key].state.status !== "idle") ?? lastUsed;
  const write: UseWrite = hooks[activeKey];
  const label = activeKey === "create" ? "상품 등록" : activeKey === "delete" ? "상품 삭제" : "상품 수정";
  const writeAction = { create: "product-create", update: "product-update", delete: "product-delete" } as const;
  const writeTarget = activeKey === "create" ? "collection" : (product?.id ?? "none");

  // 결과를 확인하거나 다시 보낼 요청이 무엇이었는지: 저장된 요청의 본문에서 읽는다(새로고침한 뒤에도 같다). 수정의 본문에 is_active가 있으면 상태 전환이다.
  // 이 화면에서 방금 보낸 동작이 있으면 그것이 먼저다(결과가 정해진 뒤에는 저장된 요청이 지워져 있다).
  const lastRequest = useRef<{ action: Action; active?: boolean } | null>(null);
  function requestOf(): { action: Action; active?: boolean } {
    const sent = lastRequest.current;
    const sameHook = sent !== null && (activeKey === "create" ? sent.action === "created" : activeKey === "delete" ? sent.action === "deleted" : sent.action === "updated" || sent.action === "toggled");
    if (sent && sameHook) return sent;
    if (activeKey === "create") return { action: "created" };
    if (activeKey === "delete") return { action: "deleted" };
    const body = browserWriteStore().load({ userId, orgId, action: writeAction.update, target: writeTarget })?.body;
    if (typeof body === "object" && body !== null && "is_active" in body && typeof (body as { is_active: unknown }).is_active === "boolean") {
      return { action: "toggled", active: (body as { is_active: boolean }).is_active };
    }
    return { action: "updated" };
  }

  const skuLocked = editing && (current?.hasHistory ?? false);
  const state = write.state;
  const outcome = state.outcome;
  const kind = outcome?.classification.kind;
  const problem = outcome?.problem;
  const sending = state.status === "sending";
  const sendingFirst = sending && state.phase !== "recheck";
  const checking = sending && state.phase === "recheck";
  const unconfirmed = state.status === "unconfirmed" || checking;
  const elsewhere = state.status === "elsewhere";
  const anyLocked = create.locked || update.locked || remove.locked;
  // 요청이 날아가는 중이다. 이때만 닫을 수 없다. 결과를 모르는 채 잠긴 것(unconfirmed)은 날아가는 요청이 없으므로 닫을 수 있다.
  const anySending = create.state.status === "sending" || update.state.status === "sending" || remove.state.status === "sending";
  // 서버가 이 상품은 없다고 했다(다른 곳에서 지웠다). 저장, 상태 전환, 삭제를 막는다.
  const [gone, setGone] = useState(false);
  const lastPending = useRef(state.pending);
  if (state.pending) lastPending.current = state.pending;
  const pendingInfo = state.pending ?? lastPending.current;

  const alertRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!outcome) return;
    if (["storage-busy", "not-sent", "rejected", "business-conflict", "key-conflict", "unconfirmed"].includes(outcome.classification.kind)) {
      alertRef.current?.focus();
    }
  }, [outcome]);

  const skuError = serverErrors?.sku ?? (submitted && !skuLocked && isBlankSku(sku) ? requiredMessages.sku : null);
  const nameError = serverErrors?.name ?? (submitted && isBlankName(name) ? requiredMessages.name : null);
  const price = parsePrice(priceText);
  const priceError = serverErrors?.defaultPrice ?? (!price.ok && (submitted || priceBlurred) ? price.message : null);
  const cost = parsePrice(costText);
  const costError = serverErrors?.defaultCost ?? (!cost.ok && (submitted || costBlurred) ? cost.message : null);
  const safety = readSafetyStock(safetyText);
  const safetyError = serverErrors?.safetyStock ?? (!safety.ok && (submitted || safetyBlurred) ? safety.message : null);

  // 입력이 남아 있는지(닫기 전에 폐기 확인을 물을지): 등록은 무엇이든 적었으면, 수정은 저장하지 않은 바뀐 칸이 있으면.
  // 결과를 모르는 요청이 저장돼 있으면 입력은 그 요청이 쥐고 있어 잃을 것이 없다(입고 화면의 DirtyGuard와 같다).
  const holding = unconfirmed || create.state.status === "unconfirmed" || update.state.status === "unconfirmed" || remove.state.status === "unconfirmed";
  const dirty = holding
    ? false
    : editing && current
      ? changedFields(current, {
          sku,
          name,
          defaultPrice: price.ok ? price.value : undefined,
          defaultCost: cost.ok ? cost.value : undefined,
          safetyStock: safety.ok ? safety.value : undefined,
        }) !== null ||
        !price.ok ||
        !cost.ok ||
        !safety.ok
      : sku.trim() !== "" || name.trim() !== "" || priceText.trim() !== "" || costText.trim() !== "" || safetyText.trim() !== "";

  // 서버가 SKU 중복으로 거절하면 SKU 칸에도 오류를 건다(SB-ERP-S10-1440-create 409 그림). 입력을 고치면 사라진다.
  const skuFieldError = skuError ?? (skuTaken ? "이미 있는 SKU입니다" : null);

  function focusField(id: string) {
    document.getElementById(id)?.focus();
  }

  function requestClose() {
    if (anySending) return;
    if (dirty) {
      setDiscardOpen(true);
      return;
    }
    onOpenChange(false);
  }

  function handle(result: WriteOutcome | null, action: Action, active?: boolean) {
    if (!result) return;
    const resultKind = result.classification.kind;
    if (resultKind === "success") {
      const row = parseProductRow(result.data);
      if (action === "deleted") {
        // 삭제 응답은 {id, sku}뿐이다. 지운 상품은 지금 화면이 아는 행이다.
        if (current) onResult({ kind: "deleted", product: current });
        return;
      }
      if (action === "toggled") {
        // 서버의 행을 읽을 수 없으면 요청한 값을 그린다(배지와 버튼과 토스트가 어긋나지 않게).
        if (row) setCurrent(row);
        else if (current && active !== undefined) setCurrent({ ...current, isActive: active });
        onResult({ kind: "toggled", product: row, active: active ?? row?.isActive ?? true });
        return;
      }
      if (action === "updated" && row) setCurrent(row);
      onResult({ kind: action, product: row } as ProductResult);
      return;
    }
    if (resultKind === "access-denied" && result.problem?.status === 404 && current) {
      // 이 상품은 이미 없다(다른 곳에서 지웠다). 목록을 다시 읽게 알린다.
      setGone(true);
      onResult({ kind: "missing", product: current });
      return;
    }
    if (resultKind === "invalid-input") {
      const errors = readServerErrors(result);
      setServerErrors(errors);
      if (errors?.sku !== undefined) focusField(ids.sku);
      else if (errors?.name !== undefined) focusField(ids.name);
      else if (errors?.defaultPrice !== undefined) focusField(ids.price);
      else if (errors?.defaultCost !== undefined) focusField(ids.cost);
      else if (errors?.safetyStock !== undefined) focusField(ids.safety);
      return;
    }
    if (resultKind === "business-conflict" || resultKind === "rejected") {
      const code = result.problem?.code;
      setSkuTaken(code === "SKU_ALREADY_EXISTS");
      // 서버가 이력을 알려 줬다: 삭제와 SKU 칸이 같은 사실에 맞춘다.
      if (code === "PRODUCT_HAS_HISTORY" && current) setCurrent({ ...current, hasHistory: true });
    }
  }

  async function attempt() {
    if (anyLocked) return;
    setSubmitted(true);
    setServerErrors(null);
    setSkuTaken(false);
    const emptySku = !skuLocked && isBlankSku(sku);
    const emptyName = isBlankName(name);
    if (emptySku || emptyName) {
      // 비어 있는 필수 칸만 흔든다(Decisions 146). 포커스는 누른 버튼에 둔다.
      const empty = [emptySku && ids.sku, emptyName && ids.name].filter((id): id is string => Boolean(id));
      const messages = [emptySku && `SKU: ${requiredMessages.sku}`, emptyName && `상품명: ${requiredMessages.name}`].filter(Boolean);
      validation.fail(messages.join(" "), empty, messages.length);
      return;
    }
    if (!price.ok || !cost.ok || !safety.ok) {
      // 틀린 기본 판매가·기본 매입가·안전재고(소수, 음수, 글자, 상한 초과)는 서버에 보내지 않는다. 틀린 칸을 한 번에 읽고(수는 틀린 칸의 수) 포커스는 첫 틀린 칸이며
      // 칸 아래 문구가 알린다. 값이 있으므로 흔들지 않는다.
      const messages = [!price.ok && `기본 판매가: ${price.message}`, !cost.ok && `기본 매입가: ${cost.message}`, !safety.ok && `안전재고: ${safety.message}`].filter(Boolean);
      validation.fail(messages.join(" "), [], messages.length);
      focusField(!price.ok ? ids.price : !cost.ok ? ids.cost : ids.safety);
      return;
    }
    validation.clear();
    if (mode === "create") {
      setLastUsed("create");
      lastRequest.current = { action: "created" };
      // 비운 가격은 보내지 않는다(없음). 등록은 null을 값으로 두지 않는다.
      const body = {
        sku,
        name,
        ...(price.value === null ? {} : { default_price: price.value }),
        ...(cost.value === null ? {} : { default_cost: cost.value }),
        // 비우거나 0이면 보내지 않는다(사용 안 함은 서버의 기본값이다).
        ...(safety.value === 0 ? {} : { safety_stock: safety.value }),
      };
      handle(await create.submit(body), "created");
      return;
    }
    if (!current) return;
    const body = changedFields(current, { sku, name, defaultPrice: price.value, defaultCost: cost.value, safetyStock: safety.value });
    if (body === null) {
      // 바뀐 것이 없다: 눌러도 닫기만 한다(비활성이 아니다).
      onOpenChange(false);
      return;
    }
    setLastUsed("update");
    lastRequest.current = { action: "updated" };
    handle(await update.submit(body), "updated");
  }

  async function toggleActive() {
    if (!current || anyLocked) return;
    setServerErrors(null);
    setLastUsed("update");
    const active = !current.isActive;
    lastRequest.current = { action: "toggled", active };
    handle(await update.submit({ is_active: active }), "toggled", active);
  }

  async function confirmDelete() {
    if (!current || anyLocked) return;
    setDeleteOpen(false);
    setServerErrors(null);
    setLastUsed("delete");
    lastRequest.current = { action: "deleted" };
    handle(await remove.submit({}), "deleted");
  }

  async function recheck() {
    const { action, active } = requestOf();
    handle(await write.recheck(), action, active);
  }

  // [다시 제출](보안 토큰이 거절됐다): 보내려던 그 동작을 다시 한다. 저장만 다시 하면 상태 전환이나 삭제가 사라진다.
  function resubmit() {
    const { action } = requestOf();
    if (action === "toggled") void toggleActive();
    else if (action === "deleted") void confirmDelete();
    else void attempt();
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    void attempt();
  }

  // 열면 포커스는 첫 편집 칸이다: 등록은 SKU, 수정은 SKU가 잠겼으면 상품명(아니면 SKU).
  function openFocus(event: Event) {
    event.preventDefault();
    focusField(mode === "create" || !skuLocked ? ids.sku : ids.name);
  }

  // ---- drawing ---------------------------------------------------------------------------------------------------
  const title = mode === "create" ? "상품 등록" : "상품 수정";
  const description = mode === "create" ? "등록하면 실재고 0개로 재고 화면에 나타납니다." : (current?.sku ?? "");
  const primaryLabel = mode === "create" ? "등록" : "저장";
  const primaryBusyLabel = mode === "create" ? "등록 중" : "저장 중";
  const canDelete = editing && current !== null && !current.hasHistory;

  const alerts = (
    <>
      {state.status === "settled" && kind === "csrf-failed" && <CsrfAlert onResubmit={resubmit} loading={false} />}
      {state.status === "settled" && kind === "storage-busy" && <StorageBusyAlert alertRef={alertRef} label={label} requestId={outcome?.requestId} />}
      {state.status === "settled" && kind === "not-sent" && <NotSentAlert alertRef={alertRef} label={label} />}
      {(state.status === "settled" || state.status === "unconfirmed") && kind === "key-conflict" && (
        <KeyConflictAlert
          alertRef={alertRef}
          label={label}
          verb="저장"
          href={productsListHref(orgId)}
          requestId={outcome?.requestId}
          code={problem?.code}
          status={problem?.status}
        />
      )}
      {state.status === "settled" && (kind === "rejected" || kind === "business-conflict") && (
        <ConflictAlert outcome={outcome!} mode={mode} alertRef={alertRef} />
      )}
      {state.status === "settled" && kind === "invalid-input" && serverErrors && serverErrors.other.length > 0 && (
        <RejectedAlert alertRef={alertRef} detail={serverErrors.other.join(" ")} requestId={outcome?.requestId} code="INVALID_INPUT" status={400} />
      )}
      {state.status === "settled" && kind === "access-denied" && problem?.status !== 404 && (
        <RejectedAlert
          alertRef={alertRef}
          detail="상품 등록과 수정은 관리자만 할 수 있습니다."
          requestId={outcome?.requestId}
          code={problem?.code}
          status={problem?.status}
        />
      )}
      {gone && (
        <InlineAlert
          ref={alertRef}
          tone="warning"
          data-slot="product-gone-alert"
          title="이 상품은 이미 삭제되었습니다."
          meta={<RequestMeta requestId={outcome?.requestId} code={problem?.code} status={problem?.status} />}
        >
          다른 곳에서 지운 상품입니다. 목록을 다시 불러왔습니다. 이 창을 닫으세요.
        </InlineAlert>
      )}
      {unconfirmed && kind !== "key-conflict" && pendingInfo && (
        <PendingProductAlert
          action={label}
          sentAt={pendingInfo.sentAt}
          requestId={pendingInfo.requestId}
          canRecheck={pendingInfo.canRecheck}
          checking={checking}
          notSent={kind === "not-sent"}
          onRecheck={() => void recheck()}
        />
      )}
    </>
  );

  const fields = (
    <>
      <Field
        id={ids.sku}
        label="SKU"
        help={skuLocked ? skuLockedText : skuHelpText}
        helpId={ids.skuHelp}
        error={skuFieldError}
        errorId={ids.skuError}
      >
        <div data-shake>
          <Input
            id={ids.sku}
            type="text"
            autoComplete="off"
            spellCheck={false}
            maxLength={skuMaxLength + 16}
            placeholder="예: TWL-4080-GY"
            // 읽기 전용은 비활성이 아니다: 점선 테두리이고 포커스를 받으며 값을 복사할 수 있다.
            readOnly={skuLocked || anyLocked}
            aria-invalid={skuFieldError ? true : undefined}
            aria-describedby={skuFieldError ? `${ids.skuHelp} ${ids.skuError}` : ids.skuHelp}
            value={sku}
            onChange={(event) => {
              setSku(event.target.value);
              setSkuTaken(false);
              setServerErrors((previous) => (previous ? { ...previous, sku: undefined } : previous));
            }}
            className="font-mono text-mono"
          />
        </div>
      </Field>
      <Field id={ids.name} label="상품명" error={nameError} errorId={ids.nameError}>
        <div data-shake>
          <Input
            id={ids.name}
            type="text"
            autoComplete="off"
            maxLength={productNameMaxLength + 16}
            placeholder="예: 극세사 수건 40×80 그레이"
            readOnly={anyLocked}
            aria-invalid={nameError ? true : undefined}
            aria-describedby={nameError ? ids.nameError : undefined}
            value={name}
            onChange={(event) => {
              setName(event.target.value);
              setServerErrors((previous) => (previous ? { ...previous, name: undefined } : previous));
            }}
          />
        </div>
      </Field>
      <Field id={ids.price} label="기본 판매가" required={false} optionalLabel="(선택) · 원" help={priceHelpText} helpId={ids.priceHelp} error={priceError} errorId={ids.priceError}>
        <div data-shake className="relative flex items-center">
          <Input
            id={ids.price}
            type="text"
            inputMode="numeric"
            autoComplete="off"
            readOnly={anyLocked}
            aria-invalid={priceError ? true : undefined}
            aria-describedby={priceError ? `${ids.priceHelp} ${ids.priceError}` : ids.priceHelp}
            value={priceText}
            onChange={(event) => {
              setPriceText(cleanPriceInput(event.target.value));
              setServerErrors((previous) => (previous ? { ...previous, defaultPrice: undefined } : previous));
            }}
            onBlur={() => {
              setPriceBlurred(true);
              setPriceText((current) => formatPriceInput(current));
            }}
            className="num pr-8"
          />
          <span aria-hidden="true" className="pointer-events-none absolute right-3 text-caption text-subtle">
            원
          </span>
        </div>
      </Field>
      <Field id={ids.cost} label="기본 매입가" required={false} optionalLabel="(선택) · 원" help={costHelpText} helpId={ids.costHelp} error={costError} errorId={ids.costError}>
        <div data-shake className="relative flex items-center">
          <Input
            id={ids.cost}
            type="text"
            inputMode="numeric"
            autoComplete="off"
            readOnly={anyLocked}
            aria-invalid={costError ? true : undefined}
            aria-describedby={costError ? `${ids.costHelp} ${ids.costError}` : ids.costHelp}
            value={costText}
            onChange={(event) => {
              setCostText(cleanPriceInput(event.target.value));
              setServerErrors((previous) => (previous ? { ...previous, defaultCost: undefined } : previous));
            }}
            onBlur={() => {
              setCostBlurred(true);
              setCostText((current) => formatPriceInput(current));
            }}
            className="num pr-8"
          />
          <span aria-hidden="true" className="pointer-events-none absolute right-3 text-caption text-subtle">
            원
          </span>
        </div>
      </Field>
      <Field
        id={ids.safety}
        label="안전재고"
        required={false}
        optionalLabel="(선택) · 개"
        help={narrow ? safetyStockMessages.helpNarrow : safetyStockMessages.help}
        helpId={ids.safetyHelp}
        error={safetyError}
        errorId={ids.safetyError}
      >
        <div data-shake className="relative flex items-center">
          <Input
            id={ids.safety}
            type="text"
            inputMode="numeric"
            autoComplete="off"
            readOnly={anyLocked}
            aria-invalid={safetyError ? true : undefined}
            aria-describedby={safetyError ? `${ids.safetyHelp} ${ids.safetyError}` : ids.safetyHelp}
            value={safetyText}
            onChange={(event) => {
              setSafetyText(cleanPriceInput(event.target.value));
              setServerErrors((previous) => (previous ? { ...previous, safetyStock: undefined } : previous));
            }}
            onBlur={() => {
              setSafetyBlurred(true);
              setSafetyText((current) => formatPriceInput(current));
            }}
            className="num pr-8"
          />
          <span aria-hidden="true" className="pointer-events-none absolute right-3 text-caption text-subtle">
            개
          </span>
        </div>
      </Field>
      {editing && current && (
        <div className="flex flex-col gap-2" data-slot="product-status-row">
          <span id={ids.status} className="text-label text-muted">상태</span>
          <div className="flex flex-wrap items-center gap-3">
            <StatusBadge status={current.isActive ? "ACTIVE" : "INACTIVE"} />
            <Button
              size="sm"
              type="button"
              onClick={() => void toggleActive()}
              aria-describedby={`${ids.status}-help`}
              disabled={anyLocked || gone}
            >
              {current.isActive ? "사용 안 함으로 바꾸기" : "사용으로 바꾸기"}
            </Button>
          </div>
          <p id={`${ids.status}-help`} className="text-caption text-subtle">
            확정 주문이 예약한 수량이 있으면 바꿀 수 없습니다. 사용 안 함 상품은 SKU 선택, 대시보드, 재고 기본 목록에서 빠집니다.
          </p>
        </div>
      )}
    </>
  );

  const deleteButton = canDelete ? (
    <Button type="button" variant="danger" onClick={() => setDeleteOpen(true)} disabled={anyLocked || gone} className={narrow ? "w-full" : undefined}>
      삭제
    </Button>
  ) : null;

  const cancelButton = (
    <Button type="button" onClick={requestClose} aria-disabled={anySending || undefined} className={narrow ? "w-24 flex-none" : undefined}>
      취소
    </Button>
  );
  const primaryButton = (
    <Button
      type="submit"
      variant="primary"
      loading={sendingFirst}
      loadingLabel={primaryBusyLabel}
      disabled={unconfirmed || elsewhere || gone}
      className={narrow ? "min-w-0 flex-1" : "min-w-24"}
    >
      {primaryLabel}
    </Button>
  );

  const guard = (next: boolean) => {
    if (next) return;
    requestClose();
  };
  const busyAttr = sendingFirst || undefined;

  const discard = (
    <AlertDialog open={discardOpen} onOpenChange={setDiscardOpen}>
      <AlertDialogContent>
        <DialogHeader>
          <AlertDialogTitle>저장하지 않은 입력을 버릴까요?</AlertDialogTitle>
        </DialogHeader>
        <DialogBody>
          <AlertDialogDescription>
            {(() => {
              const summary = productLeaveSummary(mode, { sku, name });
              return `이 창을 닫으면 ${summary}${subjectParticle(summary)} 사라집니다.`;
            })()}
          </AlertDialogDescription>
        </DialogBody>
        <DialogFooter>
          <AlertDialogCancel>계속 편집</AlertDialogCancel>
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

  const confirmDeleteDialog = (
    <AlertDialog open={deleteOpen} onOpenChange={setDeleteOpen}>
      <AlertDialogContent>
        <DialogHeader>
          <AlertDialogTitle>{`「${current?.name ?? ""}」${objectParticle(current?.name ?? "")} 삭제할까요?`}</AlertDialogTitle>
        </DialogHeader>
        <DialogBody>
          <AlertDialogDescription>
            삭제한 상품은 되살릴 수 없고 재고 화면에서도 사라집니다. 입고나 주문 이력이 없는 상품만 지울 수 있습니다.
          </AlertDialogDescription>
        </DialogBody>
        <DialogFooter>
          <AlertDialogCancel>돌아가기</AlertDialogCancel>
          <Button variant="danger" onClick={() => void confirmDelete()} className="min-w-24">
            삭제
          </Button>
        </DialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );

  const form = (children: ReactNode) => (
    <form noValidate onSubmit={submit} aria-busy={busyAttr} className="contents">
      {children}
      <ValidationLive announcement={validation.announcement} />
    </form>
  );

  if (narrow) {
    return (
      <>
        <Sheet open={open} onOpenChange={guard}>
          <SheetContent
            side="bottom"
            data-slot="product-dialog"
            onOpenAutoFocus={openFocus}
            onEscapeKeyDown={(event) => {
              if (anySending) event.preventDefault();
            }}
            onCloseAutoFocus={onCloseAutoFocus}
          >
            {form(
              <>
                <header className="flex shrink-0 items-start gap-2 border-b border-panel py-3 pr-2 pl-4">
                  <div className="min-w-0 flex-1">
                    <SheetTitle>{title}</SheetTitle>
                    <SheetDescription className={mode === "edit" ? "mt-1 font-mono text-mono-sm" : "mt-1 text-caption"}>{description}</SheetDescription>
                  </div>
                  <Button type="button" variant="ghost" size="icon" aria-label="닫기" aria-disabled={anySending || undefined} onClick={requestClose}>
                    <Icon icon={X} />
                  </Button>
                </header>
                <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-auto px-4 pt-4 pb-[calc(6rem+env(safe-area-inset-bottom,0px))]">
                  {alerts}
                  {fields}
                  {deleteButton}
                </div>
                <div className="bottom-bar flex items-center gap-2">
                  {cancelButton}
                  {primaryButton}
                </div>
              </>,
            )}
          </SheetContent>
        </Sheet>
        {discard}
        {confirmDeleteDialog}
      </>
    );
  }

  return (
    <>
      <Dialog open={open} onOpenChange={guard}>
        <DialogContent
          data-slot="product-dialog"
          onOpenAutoFocus={openFocus}
          onEscapeKeyDown={(event) => {
            if (anySending) event.preventDefault();
          }}
          onCloseAutoFocus={onCloseAutoFocus}
        >
          {form(
            <>
              <DialogHeader>
                <DialogTitle>{title}</DialogTitle>
                <DialogDescription className={mode === "edit" ? "font-mono text-mono-sm" : "text-muted"}>{description}</DialogDescription>
              </DialogHeader>
              <DialogBody className="gap-4">
                {alerts}
                {fields}
              </DialogBody>
              <DialogFooter className="justify-between">
                <div>{deleteButton}</div>
                <div className="flex gap-2">
                  {cancelButton}
                  {primaryButton}
                </div>
              </DialogFooter>
            </>,
          )}
        </DialogContent>
      </Dialog>
      {discard}
      {confirmDeleteDialog}
    </>
  );
}

// 409로 거절된 쓰기(SKU 중복, 예약이 남은 상품, 이력이 있는 상품)와 그 밖의 4xx. 문구는 SB-ERP-S10-1440-create(409), -edit(사용 안 함 전환이 막힘)이다.
function ConflictAlert({ outcome, mode, alertRef }: { outcome: WriteOutcome; mode: "create" | "edit"; alertRef: Ref<HTMLDivElement> }) {
  const problem = outcome.problem;
  const meta = <RequestMeta requestId={outcome.requestId} code={problem?.code} status={problem?.status} />;
  if (problem?.code === "SKU_ALREADY_EXISTS") {
    return (
      <InlineAlert ref={alertRef} tone="danger" data-slot="sku-exists-alert" title="이미 사용 중인 SKU입니다" meta={meta}>
        {`이 조직에 같은 SKU가 있습니다. SKU를 바꿔 다시 ${mode === "create" ? "등록" : "저장"}하세요.`}
      </InlineAlert>
    );
  }
  if (problem?.code === "PRODUCT_HAS_RESERVATION") {
    const reserved = problem.reservedQuantity;
    return (
      <InlineAlert ref={alertRef} tone="warning" data-slot="has-reservation-alert" title="사용 안 함으로 바꿀 수 없습니다" meta={meta}>
        {reserved === undefined ? "확정 주문이 이 상품을 예약하고 있습니다." : `확정 주문이 이 상품을 ${formatCount(reserved)}개 예약하고 있습니다.`}
        {" 먼저 해당 주문을 출고하거나 확정을 취소하세요."}
      </InlineAlert>
    );
  }
  if (problem?.code === "PRODUCT_HAS_HISTORY") {
    return (
      <InlineAlert ref={alertRef} tone="warning" data-slot="has-history-alert" title="삭제할 수 없는 상품입니다" meta={meta}>
        입고나 주문 이력이 생겨 삭제할 수 없습니다. 지우는 대신 사용 안 함으로 바꾸세요.
      </InlineAlert>
    );
  }
  return <RejectedAlert alertRef={alertRef} detail={problem?.detail} requestId={outcome.requestId} code={problem?.code} status={problem?.status} />;
}

