import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

const api = vi.hoisted(() => ({ apiDownload: vi.fn() }));
vi.mock("@/lib/api", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/api")>()), ...api }));

import type { DownloadResult } from "@/lib/api";
import { ExportAlert, ExportButton, useExport } from "./export-button";

// [엑셀로 내보내기] (2.0 I-10, SB-ERP-S03-390-lowstock 3번째 그림, SB-ERP-S05-1440-external 7번): busy 「내보내는 중」, a success is only the browser's download,
// a failure is a danger alert with [다시 시도] that takes the focus.

const file = (name: string | null = "재고_20261213-1405.xlsx"): DownloadResult => ({ kind: "success", blob: new Blob(["x"]), fileName: name });
const failed = (status: number, code: string): DownloadResult => ({ kind: "problem", problem: { status, code, requestId: "req-7" } }) as DownloadResult;

function Harness({ path = "/api/v1/organizations/o/stock-balances/export/?sku=a" }: { path?: string }) {
  const state = useExport({ path, fallbackName: "재고.xlsx", fallbackDescription: "파일을 만들지 못했습니다. 잠시 뒤 다시 시도하세요." });
  return (
    <>
      <ExportButton state={state} />
      <ExportAlert state={state} />
    </>
  );
}

let anchors: HTMLAnchorElement[] = [];
const click = HTMLAnchorElement.prototype.click;

beforeEach(() => {
  api.apiDownload.mockReset();
  anchors = [];
  URL.createObjectURL = vi.fn(() => "blob:virtual");
  URL.revokeObjectURL = vi.fn();
  HTMLAnchorElement.prototype.click = function (this: HTMLAnchorElement) {
    anchors.push(this);
  };
});

afterEach(() => {
  cleanup();
  HTMLAnchorElement.prototype.click = click;
});

const button = () => screen.getByRole("button", { name: /엑셀로 내보내기|내보내는 중/ });

describe("export button", () => {
  test("is a secondary button labelled 엑셀로 내보내기 that asks for the path it was given", async () => {
    api.apiDownload.mockResolvedValue(file());
    render(<Harness />);
    expect(button().textContent).toContain("엑셀로 내보내기");
    expect(button().getAttribute("aria-busy")).toBeNull();

    await userEvent.click(button());

    await waitFor(() => expect(api.apiDownload).toHaveBeenCalledTimes(1));
    expect(api.apiDownload.mock.calls[0][0]).toBe("/api/v1/organizations/o/stock-balances/export/?sku=a");
  });

  test("while the file is made: aria-busy, the label 내보내는 중, focus stays, and a second press does nothing", async () => {
    let finish: (result: DownloadResult) => void = () => {};
    api.apiDownload.mockReturnValue(new Promise<DownloadResult>((resolve) => (finish = resolve)));
    render(<Harness />);
    await userEvent.click(button());

    expect(button().getAttribute("aria-busy")).toBe("true");
    expect(button().textContent).toContain("내보내는 중");
    expect(document.activeElement).toBe(button());
    await userEvent.click(button());
    expect(api.apiDownload).toHaveBeenCalledTimes(1);

    await act(async () => finish(file()));
    expect(button().getAttribute("aria-busy")).toBeNull();
  });

  test("a success saves the file under the server's name and shows nothing else (no toast, no alert)", async () => {
    api.apiDownload.mockResolvedValue(file("재고_20261213-1405.xlsx"));
    render(<Harness />);

    await userEvent.click(button());

    await waitFor(() => expect(anchors).toHaveLength(1));
    expect(anchors[0].download).toBe("재고_20261213-1405.xlsx");
    expect(anchors[0].getAttribute("href")).toBe("blob:virtual");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByRole("status")).toBeNull();
  });

  test("when the server sent no name the screen's own name is used", async () => {
    api.apiDownload.mockResolvedValue(file(null));
    render(<Harness />);
    await userEvent.click(button());
    await waitFor(() => expect(anchors).toHaveLength(1));
    expect(anchors[0].download).toBe("재고.xlsx");
  });
});

describe("failure", () => {
  test("a lost connection is a danger alert with the screen's sentence and [다시 시도]; the focus goes to the alert", async () => {
    api.apiDownload.mockResolvedValue({ kind: "unavailable" });
    render(<Harness />);

    await userEvent.click(button());

    const alert = await screen.findByRole("alert");
    expect(alert.getAttribute("data-tone")).toBe("danger");
    expect(alert.textContent).toContain("내보내기에 실패했습니다");
    expect(alert.textContent).toContain("파일을 만들지 못했습니다. 잠시 뒤 다시 시도하세요.");
    expect(screen.getByRole("button", { name: "다시 시도" })).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(alert));
    expect(anchors).toHaveLength(0);
  });

  test("[다시 시도] asks again with the same filter; a success removes the alert and puts the focus back on the export button", async () => {
    api.apiDownload.mockResolvedValueOnce(failed(500, "INTERNAL_ERROR")).mockResolvedValueOnce(file());
    render(<Harness />);
    await userEvent.click(button());
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("요청 ID");
    expect(alert.textContent).toContain("req-7");

    await userEvent.click(screen.getByRole("button", { name: "다시 시도" }));

    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    expect(api.apiDownload).toHaveBeenCalledTimes(2);
    expect(api.apiDownload.mock.calls[1][0]).toBe(api.apiDownload.mock.calls[0][0]);
    expect(anchors).toHaveLength(1);
    await waitFor(() => expect(document.activeElement).toBe(button()));
  });

  test("the row-limit 400 shows the server's sentence and no [다시 시도] (the same filter would be refused again)", async () => {
    api.apiDownload.mockResolvedValue({
      kind: "problem",
      problem: {
        status: 400,
        code: "INVALID_INPUT",
        errors: [{ field: "/rows", message: "내보낼 행이 10,000행을 넘습니다(12,000행). 필터를 좁혀 다시 내보내세요.", code: "EXPORT_TOO_MANY_ROWS" }],
      },
    } satisfies DownloadResult);
    render(<Harness />);

    await userEvent.click(button());

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("내보낼 행이 10,000행을 넘습니다(12,000행). 필터를 좁혀 다시 내보내세요.");
    expect(screen.queryByRole("button", { name: "다시 시도" })).toBeNull();
  });

  test("changing the filter (the path) clears an old failure", async () => {
    api.apiDownload.mockResolvedValue({ kind: "unavailable" });
    const { rerender } = render(<Harness />);
    await userEvent.click(button());
    await screen.findByRole("alert");

    rerender(<Harness path="/api/v1/organizations/o/stock-balances/export/?sku=b" />);

    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  });

  test("leaving the screen aborts a file still being made", async () => {
    let signal: AbortSignal | undefined;
    api.apiDownload.mockImplementation((_path: string, options: { signal: AbortSignal }) => {
      signal = options.signal;
      return new Promise<DownloadResult>(() => {});
    });
    const view = render(<Harness />);
    await userEvent.click(button());

    view.unmount();

    expect(signal?.aborted).toBe(true);
  });
});
