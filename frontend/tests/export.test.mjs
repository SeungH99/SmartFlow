import assert from "node:assert/strict";
import { createServer } from "node:http";
import { after, before, test } from "node:test";
import { apiDownload, parseContentDisposition, setProblemListener } from "../lib/api.ts";
import { exportFailure, exportFileName, saveFile, tooManyRowsCode } from "../lib/export.ts";
import { stockExportPath } from "../lib/inventory.ts";
import { initialListState, inventoryListSchema, orderListSchema, parseListQuery, toExportQuery } from "../lib/list-query.ts";
import { ordersExportPath } from "../lib/orders.ts";

// 2.0 I-10 (이슈 #101): the request side of [엑셀로 내보내기] (paths from the list state, apiDownload, the words of a failure).
// The file itself (columns, roles, formula escapes, the row limit) is the backend's tests; the click is components/data/export-button.test.tsx.

let respond;
let received;
let server;
let serverUrl;

before(async () => {
  server = createServer((request, response) => {
    received.push({ method: request.method, url: request.url, headers: request.headers });
    respond(response);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  serverUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
});

function serve(main) {
  respond = main;
  received = [];
}

const orgPath = "/api/v1/organizations/org-1/";

// ---- paths ------------------------------------------------------------------------------------------------------

// Value: protects=the file is the filter result the person sees, not the page they are on; fails_when=the cursor or page_size goes to the export, or a filter name differs from the list's.
test("the stock export path carries the list's filters and search but never the cursor or the page size", () => {
  assert.equal(stockExportPath("org-1", initialListState(inventoryListSchema)), `${orgPath}stock-balances/export/`);
  const state = parseListQuery(inventoryListSchema, "sku=twl&stock_state=AVAILABLE&low_stock=1&cursor=abc_DEF-1");
  assert.equal(state.cursor, "abc_DEF-1");
  assert.equal(stockExportPath("org-1", state), `${orgPath}stock-balances/export/?sku=twl&stock_state=AVAILABLE&low_stock=1`);
  assert.equal(stockExportPath("org 1/x", initialListState(inventoryListSchema)), "/api/v1/organizations/org%201%2Fx/stock-balances/export/");
});

test("the order export path follows the role's status fallback and leaves ALL out like the list read", () => {
  assert.equal(ordersExportPath("org-1", "ADMIN", parseListQuery(orderListSchema("ADMIN"), "")), `${orgPath}orders/export/`);
  assert.equal(ordersExportPath("org-1", "SALES", parseListQuery(orderListSchema("SALES"), "status=ALL&q=so-1")), `${orgPath}orders/export/?q=so-1`);
  assert.equal(
    ordersExportPath("org-1", "SALES", parseListQuery(orderListSchema("SALES"), "status=CONFIRMED,PARTIALLY_SHIPPED&q=%EB%A8%B8%EA%B7%B8&cursor=zz")),
    `${orgPath}orders/export/?q=%EB%A8%B8%EA%B7%B8&status=CONFIRMED%2CPARTIALLY_SHIPPED`,
  );
  // WAREHOUSE's bare list is 출고 대기, so its file is too.
  assert.equal(
    ordersExportPath("org-1", "WAREHOUSE", parseListQuery(orderListSchema("WAREHOUSE"), "")),
    `${orgPath}orders/export/?status=CONFIRMED%2CPARTIALLY_SHIPPED`,
  );
});

test("toExportQuery can ask for csv, and xlsx is the default that is not written", () => {
  const state = parseListQuery(inventoryListSchema, "sku=a");
  assert.equal(toExportQuery(inventoryListSchema, state), "sku=a");
  assert.equal(toExportQuery(inventoryListSchema, state, "xlsx"), "sku=a");
  assert.equal(toExportQuery(inventoryListSchema, state, "csv"), "sku=a&file_format=csv");
});

// ---- Content-Disposition ----------------------------------------------------------------------------------------

// Value: protects=the Korean file name the server chose reaches the person's disk; fails_when=the ASCII fallback wins over filename*, or a name with a path is trusted.
test("parseContentDisposition prefers filename* (RFC 5987, Korean) over the ASCII fallback and refuses paths", () => {
  assert.equal(
    parseContentDisposition(`attachment; filename="stock-balances_20261213-1405.xlsx"; filename*=UTF-8''%EC%9E%AC%EA%B3%A0_20261213-1405.xlsx`),
    "재고_20261213-1405.xlsx",
  );
  assert.equal(parseContentDisposition(`attachment; filename="orders_1.csv"`), "orders_1.csv");
  assert.equal(parseContentDisposition(`attachment; filename=orders_1.csv`), "orders_1.csv");
  assert.equal(parseContentDisposition(`attachment; filename*=UTF-8''%E0%A4%A`), null);
  assert.equal(parseContentDisposition(`attachment; filename*=UTF-8''..%2F..%2Fetc%2Fpasswd`), null);
  assert.equal(parseContentDisposition(`attachment; filename="..\\evil.xlsx"`), null);
  assert.equal(parseContentDisposition("attachment"), null);
  assert.equal(parseContentDisposition(null), null);
  assert.equal(exportFileName("재고_x.xlsx", "재고.xlsx"), "재고_x.xlsx");
  assert.equal(exportFileName(null, "재고.xlsx"), "재고.xlsx");
});

// ---- apiDownload ------------------------------------------------------------------------------------------------

test("apiDownload returns the file as a Blob with the server's name, over a plain GET with the cookie and no special Accept", async () => {
  const bytes = Buffer.from("PK-virtual-file");
  serve((response) => {
    response.writeHead(200, {
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename="stock-balances_1.xlsx"; filename*=UTF-8''%EC%9E%AC%EA%B3%A0_1.xlsx`,
    }).end(bytes);
  });

  const result = await apiDownload(`${orgPath}stock-balances/export/?sku=a`, { origin: serverUrl });

  assert.equal(result.kind, "success");
  assert.equal(result.fileName, "재고_1.xlsx");
  assert.equal(Buffer.from(await result.blob.arrayBuffer()).toString(), "PK-virtual-file");
  assert.equal(received.length, 1);
  assert.equal(received[0].method, "GET");
  assert.equal(received[0].url, `${orgPath}stock-balances/export/?sku=a`);
  assert.equal(received[0].headers["x-csrftoken"], undefined);
  assert.notEqual(received[0].headers.accept, "application/json");
});

test("apiDownload reads a failure as the problem it is, and anything else as unavailable", async () => {
  serve((response) =>
    response.writeHead(400, { "Content-Type": "application/json" }).end(
      JSON.stringify({
        code: "INVALID_INPUT",
        request_id: "req_1",
        errors: [{ field: "/rows", message: "내보낼 행이 10,000행을 넘습니다(12,000행). 필터를 좁혀 다시 내보내세요.", code: tooManyRowsCode }],
        row_count: 12000,
        row_limit: 10000,
      }),
    ),
  );
  const result = await apiDownload(`${orgPath}orders/export/`, { origin: serverUrl });
  assert.equal(result.kind, "problem");
  assert.equal(result.problem.code, "INVALID_INPUT");
  assert.equal(result.problem.requestId, "req_1");
  assert.equal(result.problem.rowCount, 12000);
  assert.equal(result.problem.errors[0].code, tooManyRowsCode);

  serve((response) => response.writeHead(502, { "Content-Type": "text/html" }).end("<html>Bad Gateway</html>"));
  assert.deepEqual(await apiDownload(`${orgPath}orders/export/`, { origin: serverUrl }), { kind: "unavailable" });

  serve((response) => response.destroy());
  assert.deepEqual(await apiDownload(`${orgPath}orders/export/`, { origin: serverUrl }), { kind: "unavailable" });
});

test("apiDownload is aborted by the caller's signal, and a 403 PASSWORD_CHANGE_REQUIRED reaches the shell's listener", async () => {
  serve(() => {});
  const controller = new AbortController();
  const pending = apiDownload(`${orgPath}orders/export/`, { origin: serverUrl, signal: controller.signal });
  setTimeout(() => controller.abort(), 20);
  assert.deepEqual(await pending, { kind: "aborted" });

  const heard = [];
  setProblemListener((problem) => heard.push(problem.code));
  try {
    serve((response) => response.writeHead(403).end(JSON.stringify({ code: "PASSWORD_CHANGE_REQUIRED" })));
    const result = await apiDownload(`${orgPath}orders/export/`, { origin: serverUrl });
    assert.equal(result.kind, "problem");
    assert.deepEqual(heard, ["PASSWORD_CHANGE_REQUIRED"]);
  } finally {
    setProblemListener(null);
  }
});

// ---- the words of a failure -------------------------------------------------------------------------------------

const fallback = "파일을 만들지 못했습니다. 필터는 그대로입니다.";

// Value: protects=the person is told to narrow the filter (and not to retry) when the file would be too large; fails_when=the row-limit sentence is replaced by the generic one or a retry is offered for it.
test("a row-limit 400 shows the server's sentence without a retry; a server error or a lost connection retries with the screen's sentence", () => {
  const limit = {
    kind: "problem",
    problem: {
      code: "INVALID_INPUT",
      status: 400,
      errors: [
        { field: "/x", message: "다른 오류" },
        { field: "/rows", message: "내보낼 행이 10,000행을 넘습니다(12,000행). 필터를 좁혀 다시 내보내세요.", code: tooManyRowsCode },
      ],
    },
  };
  const tooMany = exportFailure(limit, fallback);
  assert.equal(tooMany.description, "내보낼 행이 10,000행을 넘습니다(12,000행). 필터를 좁혀 다시 내보내세요.");
  assert.equal(tooMany.retryable, false);
  assert.equal(tooMany.problem.status, 400);

  assert.deepEqual(exportFailure({ kind: "unavailable" }, fallback), { description: fallback, retryable: true });
  const server = exportFailure({ kind: "problem", problem: { code: "INTERNAL_ERROR", status: 500, requestId: "req_9" } }, fallback);
  assert.equal(server.retryable, true);
  assert.equal(server.description, fallback);
  assert.equal(server.problem.requestId, "req_9");
  assert.equal(exportFailure({ kind: "problem", problem: { code: "ROLE_REQUIRED", status: 403 } }, fallback).retryable, false);
  assert.equal(exportFailure({ kind: "problem", problem: { code: "STORAGE_BUSY", status: 503 } }, fallback).retryable, true);
});

test("saveFile makes a hidden download link for the Blob, clicks it once and removes it", () => {
  const events = [];
  const link = { click: () => events.push("click"), remove: () => events.push("remove"), set href(value) { events.push(`href:${value}`); }, set download(value) { events.push(`download:${value}`); }, set hidden(value) { events.push(`hidden:${value}`); } };
  const body = { append: (node) => events.push(node === link ? "append" : "append?") };
  const doc = { createElement: (tag) => (tag === "a" ? link : assert.fail(tag)), body };
  const originalCreate = URL.createObjectURL;
  const originalRevoke = URL.revokeObjectURL;
  URL.createObjectURL = () => "blob:virtual";
  URL.revokeObjectURL = () => events.push("revoke");
  try {
    saveFile(new Blob(["x"]), "재고_1.xlsx", doc);
  } finally {
    URL.createObjectURL = originalCreate;
    URL.revokeObjectURL = originalRevoke;
  }
  assert.deepEqual(events, ["href:blob:virtual", "download:재고_1.xlsx", "hidden:true", "append", "click", "remove"]);
});
