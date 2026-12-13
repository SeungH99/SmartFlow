"use client";

import { useContext, useEffect, useId, useRef, useState, type ChangeEvent, type ReactNode, type Ref } from "react";
import { CircleCheck, CircleX, X } from "lucide-react";
import { SupportInfo } from "@/components/access-state";
import { useShell } from "@/components/app-shell/shell-context";
import { KoreaTime } from "@/components/data/time";
import { Icon } from "@/components/icon";
import { InlineAlert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { FileInput } from "@/components/ui/file-input";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useNarrow } from "@/components/use-narrow";
import { NotSentAlert, RejectedAlert, RequestMeta, StorageBusyAlert } from "@/components/write-alerts";
import { apiUpload, type ApiResult, type Problem } from "@/lib/api";
import {
  classifyWrite,
  parseImportPreview,
  parseImportResult,
  type ImportKind,
  type ImportPreview,
  type ImportResult,
  type WritePhase,
} from "@/lib/erp";
import {
  conflictSentences,
  createdTitle,
  errorOverflowNote,
  fileError,
  fileProblemTitle,
  formatFileSize,
  importConfigs,
  importHint,
  importIntro,
  importPath,
  importSubtitle,
  isTooLarge,
  previewFromProblem,
  previewSummary,
  templateColumnsNote,
  templatePath,
  tooLargeSentence,
} from "@/lib/imports";
import { AuthRequiredContext } from "@/lib/query";
import { newKey } from "@/lib/use-write";

// ERP-S18 일괄 등록 대화상자 (2.0 I-9, SB-ERP-S18-1440, -1440-validation, -1440-result, -390, SB-09-2·SB-09-4, Decisions 184·190·191).
//
// 상품(S10)과 거래처(S11)가 같은 대화상자를 쓴다(제목, 열, 문구만 다르다). 768px 이상은 대화상자, 그보다 좁으면 전체 화면 시트다.
// 단계는 셋이다: 1 / 3 파일 선택, 2 / 3 검증 결과, 3 / 3 등록 결과.
//   파일 선택  파일을 고르면 곧바로 저장 없이 검사한다(?dry_run=1). 읽는 동안 [파일 선택]이 busy(「파일 읽는 중」)이고 [취소]만 쓸 수 있다.
//             파일 오류(머리글, 크기와 행 수, 인코딩, 안전하지 않은 파일)는 알림이고 오류 표 없이 이 단계에 남는다.
//   검증 결과  고른 파일 이름 + [다른 파일 선택], 요약(건수와 오류 수는 서버 값), 오류 표(50개까지, 「외 n개」). 오류가 하나라도 있으면 [등록]이 꺼진다.
//   등록 결과  [등록]은 같은 파일에 Idempotency-Key를 붙여 보낸다. 보내는 동안 [다른 파일 선택]과 [취소]가 잠기고 Esc는 닫지 않는다. 성공은 요약 알림과 [닫기]
//             (닫으면 목록이 맨 위부터 다시 읽힌다), 409 IMPORT_CONFLICT는 알림과 [처음으로], 응답이 없으면 「결과 미확정」과 [결과 확인] 한 번이다.
// 본문이 JSON이 아니라 파일이라 use-write의 저장 요청(본문을 저장소에 둔다)을 쓰지 않는다. 같은 키와 같은 파일을 메모리에 쥐고, 결과는 classifyWrite의 같은 표로 가른다.
// 그래서 새로고침하면 결과 미확정의 기록이 사라진다. 이때는 같은 파일을 다시 올려 검사하면(이미 등록된 행이 오류로 보인다) 반영 여부를 알 수 있다.

type Stage = "select" | "reading" | "checked" | "applying" | "unconfirmed" | "done" | "conflict";

type Notice =
  | { kind: "file"; title: string; body: string; requestId?: string; code?: string; status?: number }
  // 검사를 서버에 보내지 못했거나 답이 오지 않았다(읽기라 같은 파일을 다시 검사해도 된다).
  | { kind: "check-lost"; notSent: boolean }
  | { kind: "write"; write: "csrf-failed" | "storage-busy" | "not-sent" | "rejected" | "access-denied"; problem?: Problem; requestId?: string; at: number };

type Props = {
  kind: ImportKind;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCloseAutoFocus: (event: Event) => void;
  // 등록이 끝난 뒤 닫을 때 한 번(목록을 다시 읽는다).
  onImported: (result: ImportResult) => void;
};

function requestIdOf(result: ApiResult): string | undefined {
  return result.kind === "problem" ? result.problem.requestId : undefined;
}

export function ImportDialog({ kind, open, onOpenChange, onCloseAutoFocus, onImported }: Props) {
  const config = importConfigs[kind];
  const { organization } = useShell();
  const orgId = organization.id;
  const narrow = useNarrow();
  const onAuthRequired = useContext(AuthRequiredContext);
  const ids = { file: useId(), hint: useId() };

  const [stage, setStage] = useState<Stage>("select");
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [result, setResult] = useState<ImportResult | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  // 결과 미확정이고 [결과 확인]을 이미 썼다.
  const [rechecked, setRechecked] = useState(false);
  const [pendingId, setPendingId] = useState<string | undefined>();
  const [checking, setChecking] = useState(false);

  // 같은 파일을 보내는 동안 같은 키를 쓴다. 새 파일을 고르면 새 키다(다른 일이다).
  const key = useRef("");
  // 읽기(검사)의 순번. 새 파일을 고르거나 닫히면 늦게 온 이전 답은 버린다.
  const turn = useRef(0);
  const alertRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const applying = stage === "applying";

  useEffect(() => () => void (turn.current += 1), []);

  // 쓰기 결과 알림은 포커스를 받는다(DESIGN 쓰기 결과). 파일 알림과 검사 실패 알림은 받지 않는다: 다음 동작이 [다른 파일 선택]이라 포커스가 거기에 남는다(role=alert가 읽는다).
  useEffect(() => {
    if (notice?.kind === "write") alertRef.current?.focus();
  }, [notice]);

  useEffect(() => {
    if (stage === "done") closeRef.current?.focus();
  }, [stage]);

  function reset() {
    turn.current += 1;
    setStage("select");
    setFile(null);
    setPreview(null);
    setResult(null);
    setNotice(null);
    setRechecked(false);
    setChecking(false);
  }

  function showFileProblem(problem: Problem, error: { code?: string; message: string }) {
    setNotice({ kind: "file", title: fileProblemTitle(error.code), body: error.message, requestId: problem.requestId, code: problem.code, status: problem.status });
    setPreview(null);
    setStage("select");
  }

  // ---- 1 / 3 → 2 / 3: 저장 없이 검사한다 ---------------------------------------------------------------------
  async function check(picked: File) {
    const mine = ++turn.current;
    setNotice(null);
    setPreview(null);
    setStage("reading");
    const answer = await apiUpload(importPath(orgId, kind, true), { file: picked });
    if (turn.current !== mine) return;

    if (answer.kind === "success") {
      const parsed = parseImportPreview(answer.data);
      if (parsed) {
        setPreview(parsed);
        setStage("checked");
      } else {
        setNotice({ kind: "file", title: "검사 결과를 읽지 못했습니다", body: "서버의 답이 예상한 모양이 아닙니다. 같은 문제가 계속되면 요청 ID와 함께 문의하세요." });
        setStage("select");
      }
      return;
    }
    if (answer.kind === "problem") {
      const { problem } = answer;
      const error = fileError(problem);
      if (error) {
        showFileProblem(problem, error);
        return;
      }
      if (problem.status === 403 && problem.code === "AUTH_REQUIRED") {
        onAuthRequired();
        setStage("select");
        return;
      }
      setNotice({ kind: "write", write: problem.status === 403 ? "access-denied" : "rejected", problem, requestId: problem.requestId, at: Date.now() });
      setStage("select");
      return;
    }
    setNotice({ kind: "check-lost", notSent: answer.kind === "not-sent" });
    setStage("select");
  }

  function onPick(event: ChangeEvent<HTMLInputElement>) {
    const picked = event.target.files?.[0];
    // 같은 파일을 다시 골라도 change가 오도록 비운다. 이름은 아래에서 우리가 그린다.
    event.target.value = "";
    if (!picked || applying) return;
    setFile(picked);
    setResult(null);
    setRechecked(false);
    key.current = newKey();
    if (isTooLarge(picked.size)) {
      turn.current += 1;
      setPreview(null);
      setNotice({ kind: "file", title: fileProblemTitle("FILE_TOO_LARGE"), body: tooLargeSentence });
      setStage("select");
      return;
    }
    void check(picked);
  }

  // ---- 3 / 3: 같은 파일을 같은 키로 보낸다 --------------------------------------------------------------------
  async function apply(phase: WritePhase) {
    if (!file || applying || checking) return;
    setNotice(null);
    if (phase === "recheck") setChecking(true);
    else setStage("applying");
    const answer = await apiUpload(importPath(orgId, kind, false), { file, idempotencyKey: key.current });
    const classification = classifyWrite(answer, phase);
    const requestId = requestIdOf(answer);
    const problem = answer.kind === "problem" ? answer.problem : undefined;
    setChecking(false);

    switch (classification.kind) {
      case "success": {
        const parsed = parseImportResult(answer.kind === "success" ? answer.data : null);
        setResult(parsed ?? { kind, createdCount: preview?.createCount ?? 0 });
        setStage("done");
        return;
      }
      case "invalid-input": {
        // 검증과 적용 사이에 값이 바뀌었다(같은 SKU가 등록됨): 새 오류 표로 돌아가 고친 파일을 다시 올리게 한다. 파일 오류면 처음 단계다.
        const error = fileError(problem);
        if (problem && error) {
          showFileProblem(problem, error);
          return;
        }
        const next = previewFromProblem(kind, problem);
        if (next) {
          setPreview({ ...next, rowCount: next.rowCount || (preview?.rowCount ?? 0) });
          setStage("checked");
          return;
        }
        setNotice({ kind: "write", write: "rejected", problem, requestId, at: Date.now() });
        setStage("checked");
        return;
      }
      case "business-conflict":
        setNotice({ kind: "write", write: "rejected", problem, requestId, at: Date.now() });
        setStage("conflict");
        return;
      case "session-expired":
        onAuthRequired();
        setStage("checked");
        return;
      case "csrf-failed":
        setNotice({ kind: "write", write: "csrf-failed", problem, requestId, at: Date.now() });
        setStage("checked");
        return;
      case "storage-busy":
        setNotice({ kind: "write", write: "storage-busy", problem, requestId, at: Date.now() });
        setStage("checked");
        return;
      case "not-sent":
        // 같은 파일을 보내지 못했을 뿐이다. 응답을 기다리던 결과 미확정(phase recheck)이면 그 단계에 남는다.
        if (phase === "recheck") {
          setRechecked(false);
          setStage("unconfirmed");
          return;
        }
        setNotice({ kind: "write", write: "not-sent", at: Date.now() });
        setStage("checked");
        return;
      case "unconfirmed":
        setPendingId(requestId ?? pendingId);
        setRechecked(phase === "recheck");
        setStage("unconfirmed");
        return;
      case "access-denied":
        setNotice({ kind: "write", write: "access-denied", problem, requestId, at: Date.now() });
        setStage("checked");
        return;
      default:
        // 키 충돌이나 표에 없는 4xx. 서버가 일을 하기 전에 답했다.
        setNotice({ kind: "write", write: "rejected", problem, requestId, at: Date.now() });
        setStage(phase === "recheck" ? "unconfirmed" : "checked");
    }
  }

  function requestClose() {
    if (applying) return;
    if (stage === "done" && result) {
      onImported(result);
      return;
    }
    onOpenChange(false);
  }

  function restart() {
    reset();
    requestAnimationFrame(() => document.getElementById(ids.file)?.focus());
  }

  // ---- 그리기 -------------------------------------------------------------------------------------------------
  const stepLine =
    stage === "reading" ? "1 / 3 · 파일 읽는 중"
      : stage === "select" ? "1 / 3 · 파일 선택"
        : stage === "checked" ? "2 / 3 · 검증 결과"
          : stage === "applying" ? "3 / 3 · 등록 중"
            : stage === "unconfirmed" ? "3 / 3 · 결과 미확정"
              : "3 / 3 · 등록 결과";

  const summary = preview ? previewSummary(config, preview, narrow) : null;
  const overflow = preview ? errorOverflowNote(preview) : null;
  const canApply = stage === "checked" && !!preview && preview.errorCount === 0 && preview.createCount > 0 && !!file;
  const selecting = stage === "select" || stage === "reading";
  const showFileRow = stage === "select" || stage === "reading" || stage === "checked" || stage === "applying";

  const statusText =
    stage === "reading" && file
      ? `${file.name} 파일을 읽는 중입니다`
      : stage === "checked" && summary
        ? `검증 결과: ${summary.lead}${summary.rest}`
        : stage === "applying"
          ? "등록하는 중입니다"
          : "";

  // 409 IMPORT_CONFLICT는 아래 conflictBlock이 알림이다(같은 notice에서 요청 ID와 시각만 읽는다).
  const alert = notice && stage !== "conflict" && (
    <NoticeAlert
      notice={notice}
      alertRef={alertRef}
      config={config}
      onRetryCheck={() => file && void check(file)}
      onResubmit={() => void apply("first")}
    />
  );

  const fileRow = showFileRow && (
    <div className="flex flex-col gap-2">
      {/* 파일을 고른 뒤에는 버튼과 파일 이름이 자리를 대신하므로 라벨은 읽는 이에게만 남긴다. */}
      <label htmlFor={ids.file} className={selecting ? "text-label text-muted" : "sr-only"}>
        파일
      </label>
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2 max-md:flex-col max-md:items-stretch max-md:gap-y-3">
        <FileInput
          id={ids.file}
          accept=".xlsx,.csv,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
          label={stage === "reading" ? "파일 읽는 중" : file ? "다른 파일 선택" : "파일 선택"}
          busy={stage === "reading"}
          disabled={applying}
          aria-describedby={ids.hint}
          onChange={onPick}
          className="max-md:w-full max-md:[&>[data-slot=file-input-face]]:w-full"
        />
        {file && (
          <span data-slot="import-file-name" className="min-w-0 truncate text-body text-strong" title={file.name}>
            {file.name}
            {stage !== "select" && stage !== "reading" && <span className="text-muted">{` · ${formatFileSize(file.size)}`}</span>}
          </span>
        )}
      </div>
      {selecting && (
        <>
          <p id={ids.hint} className="text-caption text-subtle">
            {importHint}
          </p>
          <p className="text-caption text-muted">
            <a href={templatePath(orgId, kind)} className="inline-flex min-h-5.5 items-center pointer-coarse:min-h-11 max-md:min-h-11">
              양식 받기
            </a>
            <span className="ml-1">{templateColumnsNote(config)}</span>
          </p>
        </>
      )}
    </div>
  );

  const resultBlock =
    stage === "checked" && summary && preview ? (
      <div className="flex min-w-0 flex-col gap-3">
        <p data-slot="import-summary" className="flex items-start gap-2 text-body">
          <span className="flex h-5.5 items-center">
            <Icon icon={summary.ok ? CircleCheck : CircleX} className={summary.ok ? "text-success-text" : "text-danger-text"} />
          </span>
          <span className="min-w-0">
            <span className={summary.ok ? "text-body-strong text-success-text" : "text-body-strong text-danger-text"}>{summary.lead}</span>
            <span className="text-default">{summary.rest}</span>
          </span>
        </p>
        {preview.errors.length > 0 && (
          <>
            <Table label="검증 오류" className="max-h-[min(40dvh,18rem)]" data-slot="import-errors">
              <TableHeader>
                <tr>
                  <TableHead className="w-14 text-right">행</TableHead>
                  <TableHead className="w-32">열</TableHead>
                  <TableHead>내용</TableHead>
                </tr>
              </TableHeader>
              <TableBody>
                {preview.errors.map((error, index) => (
                  <TableRow key={`${error.row}-${error.column}-${index}`}>
                    <TableCell className="h-9 text-right tabular-nums">{error.row}</TableCell>
                    <TableCell className="h-9">{error.column || "-"}</TableCell>
                    <TableCell className="h-9">{error.message}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            {overflow && (
              <p data-slot="import-overflow" className="text-caption text-muted">
                {overflow}
              </p>
            )}
          </>
        )}
      </div>
    ) : null;

  const doneBlock =
    stage === "done" && result ? (
      <InlineAlert tone="success" data-slot="import-done" title={createdTitle(config, result.createdCount)}>
        {narrow
          ? `${config.listLabel}에서 확인할 수 있습니다.`
          : kind === "products"
            ? `${config.listLabel}에서 확인할 수 있습니다. 재고는 입고 · 재고 조정으로 채웁니다.`
            : `${config.listLabel}에서 확인할 수 있습니다.`}
      </InlineAlert>
    ) : null;

  const conflictBlock =
    stage === "conflict" ? (
      <InlineAlert
        ref={alertRef}
        tone="danger"
        data-slot="import-conflict"
        title={conflictSentences[kind].title}
        actions={<Button size="sm" onClick={restart}>처음으로</Button>}
        meta={
          notice?.kind === "write" ? (
            <RequestMeta requestId={notice.requestId} code="IMPORT_CONFLICT" status={409}>
              {notice.requestId ? " · " : ""}
              <KoreaTime value={notice.at} style="seconds" />
            </RequestMeta>
          ) : undefined
        }
      >
        {conflictSentences[kind].body}
      </InlineAlert>
    ) : null;

  const pendingBlock =
    stage === "unconfirmed" ? (
      <InlineAlert
        ref={alertRef}
        tone="warning"
        data-slot="import-pending"
        title="결과를 아직 확인하지 못했습니다"
        actions={
          rechecked ? undefined : (
            <Button size="sm" loading={checking} loadingLabel="확인 중" onClick={() => void apply("recheck")}>
              결과 확인
            </Button>
          )
        }
        meta={<RequestMeta requestId={pendingId} />}
      >
        {rechecked
          ? `다시 확인했지만 결과를 알 수 없습니다. ${config.listLabel}을 직접 열어 등록됐는지 확인하세요. 확인되기 전에는 새로 등록하지 마세요.`
          : "응답이 오지 않아 등록됐는지 알 수 없습니다. 같은 파일로 다시 확인합니다. 확인되기 전에는 새로 등록하지 마세요."}
      </InlineAlert>
    ) : null;

  const body = (
    <>
      <p data-slot="import-step" className="text-caption text-muted">
        {stepLine}
      </p>
      {statusText && (
        <p role="status" className="sr-only">
          {statusText}
        </p>
      )}
      {selecting && <p className="text-body text-default">{importIntro}</p>}
      {alert}
      {fileRow}
      {resultBlock}
      {pendingBlock}
      {conflictBlock}
      {doneBlock}
    </>
  );

  const cancelButton = (
    <Button type="button" onClick={requestClose} aria-disabled={applying || undefined} className={narrow ? "min-w-0 flex-1" : undefined}>
      취소
    </Button>
  );
  const applyButton = (
    <Button
      type="button"
      variant="primary"
      loading={applying}
      loadingLabel="등록 중"
      disabled={!applying && !canApply}
      onClick={() => void apply("first")}
      className={narrow ? "min-w-0 flex-1" : "min-w-24"}
    >
      등록
    </Button>
  );
  const closeButton = (
    <Button ref={closeRef} type="button" variant="primary" onClick={requestClose} className={narrow ? "min-w-0 flex-1" : "min-w-24"}>
      닫기
    </Button>
  );
  const footer = stage === "done" ? closeButton : (<>{cancelButton}{applyButton}</>);

  const guard = (next: boolean) => {
    if (next) return;
    requestClose();
  };
  const escape = (event: KeyboardEvent) => {
    if (applying) event.preventDefault();
  };

  if (narrow) {
    return (
      <Sheet open={open} onOpenChange={guard}>
        <SheetContent side="bottom" data-slot="import-dialog" onEscapeKeyDown={escape} onCloseAutoFocus={onCloseAutoFocus}>
          <header className="flex shrink-0 items-start gap-2 border-b border-panel py-3 pr-2 pl-4">
            <div className="min-w-0 flex-1">
              <SheetTitle>{config.title}</SheetTitle>
              <SheetDescription className="mt-1 text-caption">엑셀(xlsx) 또는 CSV 파일</SheetDescription>
            </div>
            <Button type="button" variant="ghost" size="icon" aria-label="닫기" aria-disabled={applying || undefined} onClick={requestClose}>
              <Icon icon={X} />
            </Button>
          </header>
          <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-auto px-4 pt-4 pb-[calc(6rem+env(safe-area-inset-bottom,0px))]">{body}</div>
          <div className="bottom-bar flex items-center gap-2">{footer}</div>
        </SheetContent>
      </Sheet>
    );
  }

  return (
    <Dialog open={open} onOpenChange={guard}>
      <DialogContent data-slot="import-dialog" className="max-w-160" onEscapeKeyDown={escape} onCloseAutoFocus={onCloseAutoFocus}>
        <DialogHeader>
          <DialogTitle>{config.title}</DialogTitle>
          <DialogDescription className="text-muted">{importSubtitle}</DialogDescription>
        </DialogHeader>
        <DialogBody className="gap-4">{body}</DialogBody>
        <DialogFooter>{footer}</DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function NoticeAlert({ notice, alertRef, config, onRetryCheck, onResubmit }: {
  notice: Notice;
  alertRef: Ref<HTMLDivElement>;
  config: (typeof importConfigs)[ImportKind];
  onRetryCheck: () => void;
  onResubmit: () => void;
}): ReactNode {
  if (notice.kind === "file") {
    return (
      <InlineAlert
        ref={alertRef}
        tone="danger"
        data-slot="import-file-alert"
        title={notice.title}
        meta={notice.requestId ? <RequestMeta requestId={notice.requestId} code={notice.code} status={notice.status} /> : undefined}
      >
        {notice.body}
      </InlineAlert>
    );
  }
  if (notice.kind === "check-lost") {
    return (
      <InlineAlert
        ref={alertRef}
        tone="warning"
        data-slot="import-check-lost"
        title="파일을 검사하지 못했습니다"
        actions={<Button size="sm" onClick={onRetryCheck}>다시 검사</Button>}
      >
        {notice.notSent ? "요청을 보내지 못했습니다." : "응답이 오지 않았습니다."} 검사는 아무것도 저장하지 않습니다. 연결 상태를 확인한 후 다시 검사하세요.
      </InlineAlert>
    );
  }
  switch (notice.write) {
    case "csrf-failed":
      return (
        <InlineAlert
          ref={alertRef}
          tone="warning"
          title="요청을 확인하지 못했습니다"
          actions={<Button size="sm" onClick={onResubmit}>다시 제출</Button>}
          meta={<SupportInfo code="CSRF_FAILED" status={403} />}
        >
          세션 정보를 다시 준비했습니다. 파일은 그대로이니 한 번 더 등록하세요.
        </InlineAlert>
      );
    case "storage-busy":
      return <StorageBusyAlert alertRef={alertRef} label="일괄 등록" requestId={notice.requestId} />;
    case "not-sent":
      return <NotSentAlert alertRef={alertRef} label="일괄 등록" />;
    case "access-denied":
      return (
        <RejectedAlert
          alertRef={alertRef}
          detail={`${config.noun} 일괄 등록은 ${config.kind === "products" ? "관리자" : "관리자와 영업 담당"}만 할 수 있습니다.`}
          requestId={notice.requestId}
          code={notice.problem?.code}
          status={notice.problem?.status}
        />
      );
    default:
      return (
        <RejectedAlert
          alertRef={alertRef}
          detail={notice.problem?.detail}
          requestId={notice.requestId}
          code={notice.problem?.code}
          status={notice.problem?.status}
        />
      );
  }
}
