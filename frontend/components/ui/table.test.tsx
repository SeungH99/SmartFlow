import { render, screen } from "@testing-library/react";
import { expect, test } from "vitest";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "./table";

function renderTable() {
  render(
    <Table label="재고 목록">
      <TableHeader>
        <TableRow>
          <TableHead>SKU</TableHead>
          <TableHead>판매 가능</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        <TableRow aria-selected="true">
          <TableCell>SF-0001</TableCell>
          <TableCell>12</TableCell>
        </TableRow>
      </TableBody>
    </Table>,
  );
}

test("가로 스크롤 영역은 키보드로 닿을 수 있고 이름이 있다", () => {
  renderTable();
  const region = screen.getByRole("region", { name: "재고 목록" });
  expect(region.getAttribute("tabindex")).toBe("0");
  expect(region.className.split(/\s+/)).toEqual(expect.arrayContaining(["overflow-auto", "focus-visible:focus-ring"]));
  region.focus();
  expect(document.activeElement).toBe(region);
  expect(region.querySelector("table")).not.toBeNull();
});

test("머리글은 고정되고 열 머리글로 표시된다", () => {
  renderTable();
  const head = screen.getByRole("columnheader", { name: "SKU" });
  expect(head.getAttribute("scope")).toBe("col");
  expect(head.className.split(/\s+/)).toEqual(expect.arrayContaining(["sticky", "top-0", "z-sticky", "bg-surface-2"]));
});

test("행은 hairline으로 구분하고 선택한 행은 bg-surface-3이다", () => {
  renderTable();
  const row = screen.getByRole("row", { selected: true });
  expect(row.className.split(/\s+/)).toEqual(expect.arrayContaining(["hover:bg-surface-2", "aria-selected:bg-surface-3"]));
  expect(screen.getByRole("cell", { name: "SF-0001" }).className.split(/\s+/)).toEqual(expect.arrayContaining(["border-b", "border-hairline", "h-11"]));
});

test("머리글 고정은 스크롤 래퍼가 세로로도 스크롤할 때 동작하므로 높이는 래퍼에 준다", () => {
  render(
    <Table label="재고 목록" className="max-h-96">
      <TableHeader><TableRow><TableHead>SKU</TableHead></TableRow></TableHeader>
      <TableBody><TableRow><TableCell>SB-1001</TableCell></TableRow></TableBody>
    </Table>,
  );
  const region = screen.getByRole("region", { name: "재고 목록" });
  // overflow-x만 주어도 브라우저는 세로를 auto로 바꿔 이 래퍼를 sticky의 기준으로 삼는다. 바깥이 스크롤하면 머리글이 따라 올라간다.
  expect(region.className.split(/\s+/)).toEqual(expect.arrayContaining(["overflow-auto", "max-h-96"]));
  expect(region.querySelector("table")!.className.split(/\s+/)).not.toContain("max-h-96");
  expect(screen.getByRole("columnheader", { name: "SKU" }).className.split(/\s+/)).toEqual(expect.arrayContaining(["sticky", "top-0", "z-sticky"]));
});

test("수량 열 머리글에 num을 주면 왼쪽 정렬이 빠진다", () => {
  render(
    <Table label="재고 목록">
      <TableHeader><TableRow><TableHead className="num">판매 가능</TableHead><TableHead>상품</TableHead></TableRow></TableHeader>
      <TableBody><TableRow><TableCell className="num">12</TableCell><TableCell>적재 팔레트</TableCell></TableRow></TableBody>
    </Table>,
  );
  const numeric = screen.getByRole("columnheader", { name: "판매 가능" }).className.split(" ");
  expect(numeric).toContain("num");
  expect(numeric).not.toContain("text-left");
  expect(screen.getByRole("columnheader", { name: "상품" }).className.split(" ")).toContain("text-left");
});
