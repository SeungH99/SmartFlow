// ERP-S18 엑셀 일괄 등록 (2.0 I-9, SB-ERP-S18-*): 종류별 문구, 한도, 요청 경로, 서버 오류를 화면의 모양으로 바꾸는 함수.
// Pure and erasable TypeScript: node --test imports it directly (relative imports with the .ts extension, no enum).

import type { FieldError, Problem } from "./api.ts";
import type { ImportKind, ImportPreview, ImportRowError, WriteActionName } from "./erp.ts";
import { objectParticle } from "./korean.ts";

// 서버 설정 값과 같다(backend config/settings.py IMPORT_*, 계획 4-F). 서버가 정하고 화면은 안내와 미리 거르는 데만 쓴다.
export const importLimits = { maxBytes: 2 * 1024 * 1024, maxRows: 1000, maxErrorsShown: 50 } as const;

export type ImportConfig = {
  kind: ImportKind;
  writeAction: WriteActionName;
  title: string;
  // 완료 알림의 「{noun} {n}{unit}{을·를} 등록했습니다」.
  noun: string;
  unit: string;
  columns: readonly string[];
  // 같은 값이 먼저 등록됐을 때 문구에 쓰는 낱말(SKU, 이름).
  keyWord: string;
  listLabel: string;
};

export const importConfigs: Record<ImportKind, ImportConfig> = {
  products: {
    kind: "products",
    writeAction: "product-import",
    title: "상품 일괄 등록",
    noun: "상품",
    unit: "개",
    columns: ["SKU", "상품명", "기본 판매가", "기본 매입가", "안전재고"],
    keyWord: "SKU",
    listLabel: "상품 목록",
  },
  customers: {
    kind: "customers",
    writeAction: "customer-import",
    title: "거래처 일괄 등록",
    noun: "거래처",
    unit: "곳",
    columns: ["이름", "담당자", "연락처 메모"],
    keyWord: "이름",
    listLabel: "거래처 목록",
  },
};

export const importSubtitle = "엑셀(xlsx) 또는 CSV 파일로 한 번에 등록합니다";
export const importIntro = "양식에 맞춰 채운 파일을 고르세요. 파일을 고르면 저장하지 않고 먼저 검사합니다. 오류가 하나라도 있으면 아무것도 등록하지 않습니다.";
export const importHint = "xlsx 또는 CSV · 2MB 이하 · 데이터 1,000행까지";

function base(orgId: string): string {
  return `/api/v1/organizations/${encodeURIComponent(orgId)}/`;
}

export function importPath(orgId: string, kind: ImportKind, dryRun: boolean): string {
  return `${base(orgId)}${kind}/import/${dryRun ? "?dry_run=1" : ""}`;
}

// [양식 받기]는 링크다. 브라우저가 세션 쿠키로 GET하고 서버가 한글 파일 이름을 붙여 내려 준다.
export function templatePath(orgId: string, kind: ImportKind): string {
  return `${base(orgId)}${kind}/import/template/`;
}

export function templateColumnsNote(config: ImportConfig): string {
  return `(xlsx · 열: ${config.columns.join(", ")})`;
}

// 「1.4MB」, 「18KB」. 1MB부터는 소수 한 자리, 그 밑은 KB 정수(1KB 미만도 1KB).
export function formatFileSize(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)}MB`;
  return `${Math.max(1, Math.round(bytes / 1024))}KB`;
}

export function isTooLarge(bytes: number): boolean {
  return bytes > importLimits.maxBytes;
}

// 서버의 파일 오류 code(backend config/importexport.py FILE_*)로 알림 제목을 고른다. 본문은 서버의 문장이다.
export function fileProblemTitle(code: string | undefined): string {
  switch (code) {
    case "FILE_TOO_LARGE":
      return "파일이 너무 큽니다";
    case "FILE_HEADER":
      return "파일 머리글이 양식과 다릅니다";
    case "FILE_ENCODING":
      return "글자를 읽을 수 없습니다";
    case "FILE_EMPTY":
      return "파일에 등록할 내용이 없습니다";
    default:
      return "파일을 읽을 수 없습니다";
  }
}

export const tooLargeSentence = `${importLimits.maxBytes / (1024 * 1024)}MB 이하의 파일만 올릴 수 있습니다. 데이터는 ${importLimits.maxRows.toLocaleString("ko-KR")}행까지입니다. 파일을 나누어 올려 주세요.`;

// 400 INVALID_INPUT의 /file 오류 하나. 있으면 파일 자체의 문제다(머리글, 크기, 행 수, 인코딩, 안전하지 않은 파일).
export function fileError(problem: Problem | undefined): FieldError | null {
  if (!problem || problem.code !== "INVALID_INPUT") return null;
  return problem.errors.find((error) => error.field === "/file") ?? null;
}

// 「3행 SKU」 → { row: 3, column: "SKU" }. 적용의 400은 검증과 같은 오류를 이 모양의 field로 싣는다.
export function rowErrorOf(error: FieldError): ImportRowError | null {
  const match = /^(\d+)행(?: (.*))?$/.exec(error.field);
  if (!match) return null;
  return { row: Number(match[1]), column: match[2] ?? "", message: error.message };
}

// 적용이 행 오류 400으로 끝났다(검증 뒤에 같은 값이 등록되는 등). 그 오류를 검증 결과 단계의 모양으로 바꾼다. 행 오류가 아니면 null이다.
export function previewFromProblem(kind: ImportKind, problem: Problem | undefined): ImportPreview | null {
  if (!problem || problem.code !== "INVALID_INPUT") return null;
  const errors = problem.errors.map(rowErrorOf);
  if (errors.length === 0 || errors.some((error) => error === null)) return null;
  const shown = errors as ImportRowError[];
  return {
    kind,
    rowCount: problem.rowCount ?? 0,
    createCount: 0,
    errorCount: Math.max(problem.errorCount ?? shown.length, shown.length),
    errors: shown,
  };
}

// 「오류 62개 중 50개까지 표시합니다 · 외 12개」. 다 보이면 null이다.
export function errorOverflowNote(preview: ImportPreview): string | null {
  if (preview.errorCount <= preview.errors.length) return null;
  return `오류 ${preview.errorCount}개 중 ${preview.errors.length}개까지 표시합니다 · 외 ${preview.errorCount - preview.errors.length}개`;
}

// narrow: 390px의 시트는 한 줄이 짧아 「고친 파일을 다시 올려 주세요」를 뺀다(SB-ERP-S18-390).
export function previewSummary(config: ImportConfig, preview: ImportPreview, narrow = false): { ok: boolean; lead: string; rest: string } {
  if (preview.errorCount === 0) {
    return { ok: true, lead: "오류 없음", rest: ` · ${config.noun} ${preview.createCount}${config.unit}${objectParticle(config.unit)} 등록할 수 있습니다.` };
  }
  return {
    ok: false,
    lead: `오류 ${preview.errorCount}개`,
    rest: ` · 데이터 ${preview.rowCount}행 · 아무것도 등록하지 않았습니다.${narrow ? "" : " 고친 파일을 다시 올려 주세요."}`,
  };
}

export function createdTitle(config: ImportConfig, count: number): string {
  return `${config.noun} ${count}${config.unit}${objectParticle(config.unit)} 등록했습니다`;
}

export const conflictSentences: Record<ImportKind, { title: string; body: string }> = {
  products: {
    title: "다른 곳에서 같은 SKU가 먼저 등록됐습니다",
    body: "파일의 SKU 중 일부를 방금 다른 사람이 등록했습니다. 아무것도 등록하지 않았습니다. 처음부터 다시 올려 주세요.",
  },
  customers: {
    title: "다른 곳에서 같은 이름이 먼저 등록됐습니다",
    body: "파일의 이름 중 일부를 방금 다른 사람이 등록했습니다. 아무것도 등록하지 않았습니다. 처음부터 다시 올려 주세요.",
  },
};
