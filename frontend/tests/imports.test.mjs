import assert from "node:assert/strict";
import { test } from "node:test";
import {
  conflictSentences,
  createdTitle,
  errorOverflowNote,
  fileError,
  fileProblemTitle,
  formatFileSize,
  importConfigs,
  importLimits,
  importPath,
  isTooLarge,
  previewFromProblem,
  previewSummary,
  rowErrorOf,
  templateColumnsNote,
  templatePath,
  tooLargeSentence,
} from "../lib/imports.ts";

// ERP-S18 문구와 한도(SB-ERP-S18-*, 계획 4-F). 서버 값과 같아야 하는 숫자와 서버 오류를 화면의 모양으로 바꾸는 함수를 확인한다.

// Value: protects=the dialog's limits and its two request paths match the backend (backend settings IMPORT_*, urls products/import/ customers/import/);
// fails_when=a limit or a path is edited on one side only.
test("limits and paths", () => {
  assert.deepEqual(importLimits, { maxBytes: 2097152, maxRows: 1000, maxErrorsShown: 50 });
  assert.equal(importPath("org 1", "products", true), "/api/v1/organizations/org%201/products/import/?dry_run=1");
  assert.equal(importPath("o", "customers", false), "/api/v1/organizations/o/customers/import/");
  assert.equal(templatePath("o", "products"), "/api/v1/organizations/o/products/import/template/");
  assert.equal(isTooLarge(2 * 1024 * 1024), false);
  assert.equal(isTooLarge(2 * 1024 * 1024 + 1), true);
  assert.equal(templateColumnsNote(importConfigs.products), "(xlsx · 열: SKU, 상품명, 기본 판매가, 기본 매입가, 안전재고)");
  assert.equal(templateColumnsNote(importConfigs.customers), "(xlsx · 열: 이름, 담당자, 연락처 메모)");
});

test("file sizes read like the design sheet", () => {
  assert.equal(formatFileSize(1.4 * 1024 * 1024), "1.4MB");
  assert.equal(formatFileSize(18 * 1024), "18KB");
  assert.equal(formatFileSize(10), "1KB");
});

// Value: protects=the summary and the done title use the right particle for the unit (개를, 곳을) and the sentences of the sheet;
// fails_when=a particle or a sentence changes.
test("summary and result sentences", () => {
  const preview = (errorCount, createCount, rowCount = 120) => ({ kind: "products", rowCount, createCount, errorCount, errors: [] });
  assert.deepEqual(previewSummary(importConfigs.products, preview(0, 120)), { ok: true, lead: "오류 없음", rest: " · 상품 120개를 등록할 수 있습니다." });
  assert.deepEqual(previewSummary(importConfigs.customers, preview(0, 23)), { ok: true, lead: "오류 없음", rest: " · 거래처 23곳을 등록할 수 있습니다." });
  assert.deepEqual(previewSummary(importConfigs.products, preview(62, 0)), {
    ok: false, lead: "오류 62개", rest: " · 데이터 120행 · 아무것도 등록하지 않았습니다. 고친 파일을 다시 올려 주세요.",
  });
  assert.equal(previewSummary(importConfigs.products, preview(62, 0), true).rest, " · 데이터 120행 · 아무것도 등록하지 않았습니다.");
  assert.equal(createdTitle(importConfigs.products, 120), "상품 120개를 등록했습니다");
  assert.equal(createdTitle(importConfigs.customers, 23), "거래처 23곳을 등록했습니다");
  assert.equal(conflictSentences.products.title, "다른 곳에서 같은 SKU가 먼저 등록됐습니다");
  assert.equal(conflictSentences.customers.title, "다른 곳에서 같은 이름이 먼저 등록됐습니다");
  assert.equal(tooLargeSentence, "2MB 이하의 파일만 올릴 수 있습니다. 데이터는 1,000행까지입니다. 파일을 나누어 올려 주세요.");
});

test("the overflow note appears only when errors were cut", () => {
  const errors = Array.from({ length: 50 }, (_, index) => ({ row: index + 2, column: "SKU", message: "x" }));
  assert.equal(errorOverflowNote({ kind: "products", rowCount: 120, createCount: 0, errorCount: 62, errors }), "오류 62개 중 50개까지 표시합니다 · 외 12개");
  assert.equal(errorOverflowNote({ kind: "products", rowCount: 120, createCount: 0, errorCount: 50, errors }), null);
});

test("file problem titles follow the server's file error code", () => {
  assert.equal(fileProblemTitle("FILE_TOO_LARGE"), "파일이 너무 큽니다");
  assert.equal(fileProblemTitle("FILE_HEADER"), "파일 머리글이 양식과 다릅니다");
  assert.equal(fileProblemTitle("FILE_ENCODING"), "글자를 읽을 수 없습니다");
  assert.equal(fileProblemTitle("FILE_EMPTY"), "파일에 등록할 내용이 없습니다");
  assert.equal(fileProblemTitle("FILE_UNREADABLE"), "파일을 읽을 수 없습니다");
  assert.equal(fileProblemTitle(undefined), "파일을 읽을 수 없습니다");
});

// Value: protects=a 400 of the apply is read as a file problem, or as the error table of the check (row and column from the "3행 SKU" field), and nothing else;
// fails_when=a row error is misread, or a 400 with other fields is shown as a table.
test("problems become file errors or an error table", () => {
  const file = { code: "INVALID_INPUT", status: 400, errors: [{ field: "/file", message: "머리글이 양식과 다릅니다.", code: "FILE_HEADER" }] };
  assert.deepEqual(fileError(file), { field: "/file", message: "머리글이 양식과 다릅니다.", code: "FILE_HEADER" });
  assert.equal(fileError({ code: "ROLE_REQUIRED", status: 403 }), null);
  assert.equal(fileError(undefined), null);

  assert.deepEqual(rowErrorOf({ field: "3행 SKU", message: "m" }), { row: 3, column: "SKU", message: "m" });
  assert.deepEqual(rowErrorOf({ field: "12행 기본 판매가", message: "m" }), { row: 12, column: "기본 판매가", message: "m" });
  assert.deepEqual(rowErrorOf({ field: "9행", message: "m" }), { row: 9, column: "", message: "m" });
  assert.equal(rowErrorOf({ field: "/file", message: "m" }), null);

  const rows = {
    code: "INVALID_INPUT", status: 400, errorCount: 62, rowCount: 120,
    errors: [{ field: "7행 SKU", message: "a" }, { field: "15행 SKU", message: "b" }],
  };
  assert.deepEqual(previewFromProblem("products", rows), {
    kind: "products", rowCount: 120, createCount: 0, errorCount: 62,
    errors: [{ row: 7, column: "SKU", message: "a" }, { row: 15, column: "SKU", message: "b" }],
  });
  assert.equal(previewFromProblem("products", { ...rows, errors: [{ field: "/sku", message: "x" }] }), null);
  assert.equal(previewFromProblem("products", { code: "INVALID_INPUT", status: 400, errors: [] }), null);
  assert.equal(previewFromProblem("products", { code: "ROLE_REQUIRED", status: 403 }), null);
});
