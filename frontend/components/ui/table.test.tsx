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
  expect(region.className.split(/\s+/)).toEqual(expect.arrayContaining(["overflow-x-auto", "focus-visible:focus-ring"]));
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
