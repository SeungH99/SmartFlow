"use client";

import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { RotateCw } from "lucide-react";
import { Icon } from "@/components/icon";
import { RequestMeta } from "@/components/write-alerts";
import { InlineAlert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { apiDownload } from "@/lib/api";
import {
  exportBusyLabel,
  exportFailure,
  exportFailureTitle,
  exportFileName,
  exportLabel,
  exportRetryLabel,
  saveFile,
  type ExportFailure,
} from "@/lib/export";

// [엑셀로 내보내기] of ERP-S03 and ERP-S05 (2.0 I-10). The button sits in the page head (a secondary button, the accent stays with the screen's own action);
// while the file is made it is busy (「내보내는 중」, focus stays, a second press does nothing). A success is the browser's download and nothing else: no toast.
// A failure is a danger alert under the page head with [다시 시도], and the focus goes to it. Both read the list's filter through `path` and keep it
// (SB: 「필터는 그대로입니다」), so the person narrows a too-large filter and presses again.

export type UseExport = {
  busy: boolean;
  failure: ExportFailure | null;
  buttonRef: RefObject<HTMLButtonElement | null>;
  run: () => void;
};

export function useExport({ path, fallbackName, fallbackDescription }: { path: string; fallbackName: string; fallbackDescription: string }): UseExport {
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<ExportFailure | null>(null);
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const running = useRef<AbortController | null>(null);

  // A different filter makes the old failure about a file nobody asked for now.
  useEffect(() => {
    setFailure(null);
  }, [path]);

  useEffect(() => () => running.current?.abort(), []);

  const run = useCallback(() => {
    if (running.current) return;
    const controller = new AbortController();
    running.current = controller;
    setBusy(true);
    void apiDownload(path, { signal: controller.signal }).then((result) => {
      if (running.current !== controller) return;
      running.current = null;
      setBusy(false);
      if (result.kind === "aborted") return;
      if (result.kind === "success") {
        setFailure((previous) => {
          // The retry button of the alert disappears with the alert: the focus goes back to the export button, which is where the person was working.
          if (previous) queueMicrotask(() => buttonRef.current?.focus());
          return null;
        });
        saveFile(result.blob, exportFileName(result.fileName, fallbackName));
        return;
      }
      setFailure(exportFailure(result, fallbackDescription));
    });
  }, [path, fallbackName, fallbackDescription]);

  return { busy, failure, buttonRef, run };
}

export function ExportButton({ state, className }: { state: UseExport; className?: string }) {
  return (
    <Button
      ref={state.buttonRef}
      data-slot="export-button"
      onClick={state.run}
      loading={state.busy}
      loadingLabel={exportBusyLabel}
      className={className}
    >
      {exportLabel}
    </Button>
  );
}

// Under the page head. The server's own sentence comes through for the row limit (「필터를 좁혀 다시 내보내세요」); no [다시 시도] there, since the same filter
// would be refused again.
export function ExportAlert({ state }: { state: UseExport }) {
  const { failure, busy, run } = state;
  const alertRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (failure) alertRef.current?.focus();
  }, [failure]);
  if (!failure) return null;
  const { problem } = failure;
  return (
    <InlineAlert
      ref={alertRef}
      data-slot="export-alert"
      tone="danger"
      title={exportFailureTitle}
      meta={<RequestMeta requestId={problem?.requestId} code={problem?.code} status={problem?.status} />}
      actions={
        failure.retryable ? (
          <Button onClick={run} loading={busy} loadingLabel={exportBusyLabel}>
            <Icon icon={RotateCw} />
            {exportRetryLabel}
          </Button>
        ) : undefined
      }
    >
      {failure.description}
    </InlineAlert>
  );
}
