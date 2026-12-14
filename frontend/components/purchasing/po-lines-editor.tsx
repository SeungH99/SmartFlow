"use client";

import { useEffect, useId, useRef, useState } from "react";
import { CircleAlert, Plus, Trash2 } from "lucide-react";
import { SkuPicker, skuPickerWords, type SkuPickerChoice } from "@/components/data/sku-picker";
import { Icon } from "@/components/icon";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useNarrow } from "@/components/use-narrow";
import { formatCount } from "@/lib/format";
import { cleanPriceInput, formatPriceInput, formatWon, parsePrice, vatCaption } from "@/lib/money";
import { poEstimate, poMaxLines, type PoErrors, type PoLine } from "@/lib/purchasing";
import { cleanQuantityInput, formatQuantityInput, parseQuantity } from "@/lib/quantity";

// 발주 품목 편집기 (ERP-S16 초안, SB-ERP-S16-1440-draft 4·5번, SB-ERP-S16-390). 주문의 품목 편집기(ERP-S06)와 같은 뼈대에서 판매 가능(참고) 열을 뺐다:
// 발주는 재고를 예약하지 않는다. SKU 검색 모달(context "purchase")에서 상품을 고르고 [품목 추가]로 맨 아래에 더한다(같은 상품은 한 번, 최대 20개).
// 행마다 수량 · 단가(원, 필수) · 금액 · 삭제다. 768px 미만은 두 줄 카드(첫 줄 SKU · 상품 · 삭제, 둘째 줄 수량 · 단가)이고 금액은 합계에서만 보인다.
// 단가가 비거나 틀린 행은 그 행 아래에 문장이 있고 합계에서 빠진다. 합계는 서버가 확인하기 전이라 「예상 합계」(text-default 400)다.
// 입력은 글자 그대로 두고 쉼표를 보여 준다. 메시지는 부모가 정한다(`errors`: 저장을 시도한 뒤의 화면 검사와 서버의 400).

type Props = {
  lines: readonly PoLine[];
  onChange: (lines: PoLine[]) => void;
  errors: PoErrors;
  // 쓰기가 가고 있거나 결과를 기다린다: 아무것도 바꿀 수 없다.
  locked?: boolean;
  // 한 칸을 고쳤다: 부모가 그 칸의 서버 메시지를 지운다.
  onEdit?: (key: string) => void;
  // 예상 합계 아래 한 줄(2.0 I-8, SB-ERP-S16-1440-draft 5번): 서버가 승인 없이 발주된다고 알린 초안에만 부모가 넘긴다. 화면은 승인 필요 여부를 계산하지 않는다.
  approvalNote?: string;
};

function FieldError({ id, children }: { id: string; children: string }) {
  return (
    <p id={id} className="flex items-start gap-2 text-caption text-danger-text">
      <span className="flex h-4.5 items-center">
        <Icon icon={CircleAlert} />
      </span>
      {children}
    </p>
  );
}

let nextKey = 0;
export function newLineKey(): string {
  nextKey += 1;
  return `new-${nextKey}`;
}

export function PoLinesEditor({ lines, onChange, errors, locked = false, onEdit, approvalNote }: Props) {
  const narrow = useNarrow();
  const ids = { label: useId(), picker: useId(), listError: useId() };
  const [picked, setPicked] = useState<SkuPickerChoice | null>(null);
  const [addNote, setAddNote] = useState<string | null>(null);
  // 방금 더한 품목의 수량 칸으로 포커스를 옮긴다.
  const [focusKey, setFocusKey] = useState<string | null>(null);
  const full = lines.length >= poMaxLines;

  useEffect(() => {
    if (!focusKey) return;
    document.getElementById(quantityId(focusKey))?.focus();
    setFocusKey(null);
  }, [focusKey, lines]);

  function add() {
    if (locked || full) return;
    if (!picked) {
      setAddNote("추가할 상품을 먼저 고르세요.");
      return;
    }
    if (lines.some((line) => line.productId === picked.product.id)) {
      setAddNote(skuPickerWords.alreadyAddedNote);
      return;
    }
    const key = newLineKey();
    onChange([
      ...lines,
      {
        key,
        productId: picked.product.id,
        sku: picked.product.sku,
        name: picked.product.name,
        quantityText: "",
        costText: picked.defaultCost === null ? "" : formatCount(picked.defaultCost),
      },
    ]);
    setPicked(null);
    setAddNote(null);
    setFocusKey(key);
  }

  function remove(index: number) {
    if (locked) return;
    const next = lines.filter((_, at) => at !== index);
    onChange(next);
    // 지운 자리를 이어받은 품목(없으면 앞 품목)의 수량으로, 하나도 없으면 SKU 검색으로 간다.
    const target = next[Math.min(index, next.length - 1)];
    requestAnimationFrame(() => {
      if (target) document.getElementById(quantityId(target.key))?.focus();
      else document.getElementById(ids.picker)?.focus();
    });
  }

  function edit(key: string, change: Partial<PoLine>) {
    onChange(lines.map((line) => (line.key === key ? { ...line, ...change } : line)));
    onEdit?.(key);
  }

  const estimate = poEstimate(lines);

  return (
    <section data-slot="po-lines-editor" aria-labelledby={ids.label} className="flex min-w-0 flex-col gap-3">
      <div className="flex items-baseline justify-between gap-3">
        <h2 id={ids.label} className="text-section-title text-strong">
          {`품목 ${lines.length} / ${poMaxLines}`}
        </h2>
        <p className="text-caption text-muted max-md:hidden">최대 {poMaxLines}개 · 서로 다른 SKU</p>
      </div>

      <div className="flex min-w-0 items-start gap-2 max-md:flex-col max-md:items-stretch">
        <div className="min-w-0 flex-1 md:max-w-80">
          <span id={`${ids.label}-search`} className="sr-only">
            SKU 검색
          </span>
          <SkuPicker
            id={ids.picker}
            labelId={`${ids.label}-search`}
            context="purchase"
            value={picked?.product ?? null}
            onPick={(choice) => {
              setPicked(choice);
              setAddNote(null);
            }}
            addedIds={new Set(lines.map((line) => line.productId))}
            locked={locked}
            disabled={full}
            invalid={errors.list !== null}
            describedBy={errors.list ? ids.listError : undefined}
          />
        </div>
        <Button type="button" onClick={add} disabled={full} aria-disabled={locked || undefined}>
          <Icon icon={Plus} />
          품목 추가
        </Button>
      </div>
      {addNote && <FieldError id={`${ids.label}-note`}>{addNote}</FieldError>}
      {full && <p className="text-caption text-muted">품목은 최대 {poMaxLines}개입니다. 다른 상품을 넣으려면 품목을 먼저 지우세요.</p>}
      {errors.list && <FieldError id={ids.listError}>{errors.list}</FieldError>}

      {lines.length > 0 &&
        (narrow ? (
          <ul data-slot="po-lines-cards" className="m-0 flex list-none flex-col gap-3 p-0">
            {lines.map((line, index) => (
              <li key={line.key} data-line-key={line.key} className="flex flex-col gap-2 rounded-md border border-panel bg-surface-1 p-3">
                <div className="flex items-start justify-between gap-2">
                  <span className="min-w-0">
                    <span className="block font-mono text-mono text-strong">{line.sku}</span>
                    <span className="block truncate text-body text-default">{line.name}</span>
                  </span>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    aria-label={`${line.sku} 삭제`}
                    aria-disabled={locked || undefined}
                    onClick={() => remove(index)}
                  >
                    <Icon icon={Trash2} />
                  </Button>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <NumberField
                    id={quantityId(line.key)}
                    label="수량"
                    unit="개"
                    value={line.quantityText}
                    error={errors.quantities[line.key]}
                    locked={locked}
                    clean={cleanQuantityInput}
                    format={formatQuantityInput}
                    onValue={(quantityText) => edit(line.key, { quantityText })}
                  />
                  <NumberField
                    id={costId(line.key)}
                    label="단가"
                    unit="원"
                    value={line.costText}
                    error={errors.costs[line.key]}
                    locked={locked}
                    clean={cleanPriceInput}
                    format={formatPriceInput}
                    onValue={(costText) => edit(line.key, { costText })}
                  />
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <Table label="발주 품목" className="table-fixed">
            <TableHeader>
              <TableRow className="hover:bg-transparent">
                <TableHead className="w-10">#</TableHead>
                <TableHead className="w-44">SKU</TableHead>
                <TableHead>상품</TableHead>
                <TableHead className="w-40">주문 수량</TableHead>
                <TableHead className="w-48">단가</TableHead>
                <TableHead className="num w-36">금액</TableHead>
                <TableHead className="w-12">
                  <span className="sr-only">삭제</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {lines.map((line, index) => {
                const quantity = parseQuantity(line.quantityText);
                const cost = parsePrice(line.costText);
                const amount = quantity.ok && cost.ok && cost.value !== null ? quantity.value * cost.value : null;
                return (
                  <TableRow key={line.key} data-line-key={line.key} className="hover:bg-transparent">
                    <TableCell className="text-muted">{index + 1}</TableCell>
                    <TableCell className="font-mono text-mono-sm text-strong">{line.sku}</TableCell>
                    <TableCell className="max-w-0 truncate" title={line.name}>
                      {line.name}
                    </TableCell>
                    <TableCell className="align-top">
                      <NumberField
                        id={quantityId(line.key)}
                        label={`${line.sku} 수량`}
                        hideLabel
                        unit="개"
                        value={line.quantityText}
                        error={errors.quantities[line.key]}
                        locked={locked}
                        clean={cleanQuantityInput}
                        format={formatQuantityInput}
                        onValue={(quantityText) => edit(line.key, { quantityText })}
                      />
                    </TableCell>
                    <TableCell className="align-top">
                      <NumberField
                        id={costId(line.key)}
                        label={`${line.sku} 단가`}
                        hideLabel
                        unit="원"
                        value={line.costText}
                        error={errors.costs[line.key]}
                        locked={locked}
                        clean={cleanPriceInput}
                        format={formatPriceInput}
                        onValue={(costText) => edit(line.key, { costText })}
                      />
                    </TableCell>
                    <TableCell className="num align-top text-default">
                      <span className="inline-block pt-2">
                        {amount === null ? (
                          <span className="text-muted">
                            <span aria-hidden="true">-</span>
                            <span className="sr-only">금액 없음</span>
                          </span>
                        ) : (
                          formatWon(amount)
                        )}
                      </span>
                    </TableCell>
                    <TableCell className="align-top">
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        aria-label={`${line.sku} 삭제`}
                        aria-disabled={locked || undefined}
                        onClick={() => remove(index)}
                      >
                        <Icon icon={Trash2} />
                      </Button>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        ))}

      {lines.length > 0 && (
        <div className="flex flex-col items-end gap-1 max-md:items-start" data-slot="po-estimate">
          <p className="flex items-baseline gap-3 text-default">
            <span className="text-label text-muted">예상 합계</span>
            <span className="num text-body text-default">{estimate.amount === null ? "-" : formatWon(estimate.amount)}</span>
          </p>
          <p className="text-caption text-subtle">{vatCaption}</p>
          {approvalNote && (
            <p className="text-caption text-muted" data-slot="po-approval-note">
              {approvalNote}
            </p>
          )}
          {estimate.skipped > 0 && estimate.amount !== null && (
            <p className="text-caption text-muted">수량이나 단가가 올바르지 않은 품목 {estimate.skipped}개는 합계에 넣지 않았습니다.</p>
          )}
        </div>
      )}
    </section>
  );
}

function quantityId(key: string): string {
  return `po-quantity-${key}`;
}

function costId(key: string): string {
  return `po-cost-${key}`;
}

function NumberField({
  id,
  label,
  hideLabel = false,
  unit,
  value,
  error,
  locked,
  clean,
  format,
  onValue,
}: {
  id: string;
  label: string;
  hideLabel?: boolean;
  unit: string;
  value: string;
  error?: string;
  locked: boolean;
  clean: (text: string) => string;
  format: (text: string) => string;
  onValue: (text: string) => void;
}) {
  const errorId = `${id}-error`;
  return (
    <div className="flex min-w-0 flex-col gap-1" data-shake>
      <label htmlFor={id} className={hideLabel ? "sr-only" : "text-label text-muted"}>
        {label}
      </label>
      <div className="relative">
        <Input
          id={id}
          type="text"
          inputMode="numeric"
          autoComplete="off"
          readOnly={locked}
          value={value}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? errorId : undefined}
          onChange={(event) => onValue(clean(event.target.value))}
          onBlur={() => onValue(format(value))}
          className="pr-8 text-right tabular-nums"
        />
        <span aria-hidden="true" className="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-caption text-muted">
          {unit}
        </span>
      </div>
      {error && <FieldError id={errorId}>{error}</FieldError>}
    </div>
  );
}
