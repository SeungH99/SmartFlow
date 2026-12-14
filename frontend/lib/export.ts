// ERP-S03 / ERP-S05 [엑셀로 내보내기] (2.0 I-10, SB-ERP-S03-390-lowstock 3번째 그림, SB-ERP-S05-1440-external 7번): the words of a failed export and the one
// browser step that saves the file. Pure and erasable TypeScript: node --test imports it directly (relative imports with the .ts extension, no enum).

import type { DownloadResult, Problem } from "./api.ts";

export const exportLabel = "엑셀로 내보내기";
export const exportBusyLabel = "내보내는 중";
export const exportFailureTitle = "내보내기에 실패했습니다";
export const exportRetryLabel = "다시 시도";

// The server's field-level code of the 400 for more rows than one file may hold (backend config/importexport.py export_too_many_rows).
export const tooManyRowsCode = "EXPORT_TOO_MANY_ROWS";

export type ExportFailure = {
  description: string;
  // Pressing again can change the answer: a lost connection, the time limit, a server error. It cannot for the row limit (the filter must be
  // narrowed first) or for a refusal of the person's role.
  retryable: boolean;
  problem?: Problem;
};

// What the alert under the page head says. `fallback` is the screen's sentence for a failure that has no sentence of its own from the server
// (S03: 「파일을 만들지 못했습니다. 잠시 뒤 다시 시도하세요.」, S05: 「파일을 만들지 못했습니다. 필터는 그대로입니다.」).
export function exportFailure(result: DownloadResult, fallback: string): ExportFailure {
  if (result.kind !== "problem") return { description: fallback, retryable: true };
  const { problem } = result;
  if (problem.code === "INVALID_INPUT") {
    const message = problem.errors.find((error) => error.code === tooManyRowsCode)?.message ?? problem.errors[0]?.message;
    return { description: message ?? fallback, retryable: false, problem };
  }
  return { description: fallback, retryable: problem.status >= 500 || problem.status === 429, problem };
}

// The name the server chose (Korean, from Content-Disposition) or, when it sent none, the screen's own.
export function exportFileName(serverName: string | null, fallbackName: string): string {
  return serverName ?? fallbackName;
}

// Saves a Blob as a file download of the page. The one DOM step of the export: a temporary link with `download`, clicked once and removed.
export function saveFile(blob: Blob, fileName: string, doc: Document = document): void {
  const url = URL.createObjectURL(blob);
  const link = doc.createElement("a");
  link.href = url;
  link.download = fileName;
  link.hidden = true;
  doc.body.append(link);
  link.click();
  link.remove();
  // The download has started by the time the click returned; the address is released a little later, not at once, for the browsers that read it lazily.
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
