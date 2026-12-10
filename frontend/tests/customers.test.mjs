import assert from "node:assert/strict";
import { test } from "node:test";
import {
  changedFields,
  createBody,
  customerLeaveSummary,
  customerListSchema,
  customerPickerPath,
  customersListHref,
  customersListPath,
  customersTotalPath,
  isBlankName,
  isEmptyText,
} from "../lib/customers.ts";
import { canManageCustomers, customersPath } from "../lib/auth.ts";
import { initialListState, parseListQuery } from "../lib/list-query.ts";

const row = { name: "해든유통(가상)", contactName: "정민준", contactMemo: "월말 발행", isActive: true };
const same = { name: "해든유통(가상)", contactName: "정민준", contactMemo: "월말 발행", isActive: true };

test("the list path is the same for the server and the browser: 50 rows, the search as q, no status or ordering", () => {
  const state = parseListQuery(customerListSchema, { q: " 해든 ", cursor: "Ab-_9" });
  assert.equal(customersListPath("org 1", state), "/api/v1/organizations/org%201/customers/?q=%ED%95%B4%EB%93%A0&cursor=Ab-_9&page_size=50");
  assert.equal(customersListPath("org-1", initialListState(customerListSchema)), "/api/v1/organizations/org-1/customers/?page_size=50");
  assert.equal(customersTotalPath("org-1"), "/api/v1/organizations/org-1/customers/?page_size=1");
  assert.equal(customersListHref("a/b"), "/o/a%2Fb/customers");
});

test("the picker reads 8 customers in use, with the text and the cursor as given", () => {
  assert.equal(customerPickerPath("org-1", { q: "", cursor: null }), "/api/v1/organizations/org-1/customers/?status=ACTIVE&page_size=8");
  const path = customerPickerPath("org-1", { q: "해든", cursor: "Ab-_9Zz0" });
  const query = new URLSearchParams(path.split("?")[1]);
  assert.deepEqual([...query.entries()], [["status", "ACTIVE"], ["page_size", "8"], ["q", "해든"], ["cursor", "Ab-_9Zz0"]]);
});

test("a name is blank when only spaces remain", () => {
  assert.equal(isBlankName("   "), true);
  assert.equal(isBlankName(" 해든 "), false);
  assert.equal(isEmptyText(" \t"), true);
});

test("changedFields sends only what changed, and nothing when only edge spaces differ", () => {
  assert.equal(changedFields(row, same), null);
  assert.equal(changedFields(row, { ...same, name: " 해든유통(가상) ", contactMemo: "월말 발행 " }), null);
  assert.deepEqual(changedFields(row, { ...same, name: "해든유통 본점" }), { name: "해든유통 본점" });
  assert.deepEqual(changedFields(row, { ...same, contactName: "", contactMemo: "새 메모", isActive: false }), {
    contact_name: "",
    contact_memo: "새 메모",
    is_active: false,
  });
});

test("the create body always carries the optional fields, empty when blank", () => {
  assert.deepEqual(createBody({ name: "새 거래처", contactName: "", contactMemo: "", isActive: true }), { name: "새 거래처", contact_name: "", contact_memo: "" });
});

test("the leave summary names what disappears", () => {
  assert.equal(customerLeaveSummary("create", { name: " 새 거래처 ", contactName: "김담당" }), "입력 중인 거래처(새 거래처 · 김담당)");
  assert.equal(customerLeaveSummary("create", { name: "", contactName: "" }), "입력 중인 거래처");
  assert.equal(customerLeaveSummary("edit", { name: "해든", contactName: "" }), "고친 내용(해든)");
});

test("only ADMIN and SALES manage customers; the path is the organization's customers page", () => {
  assert.equal(canManageCustomers("ADMIN"), true);
  assert.equal(canManageCustomers("SALES"), true);
  assert.equal(canManageCustomers("WAREHOUSE"), false);
  assert.equal(customersPath({ id: "org 1" }), "/o/org%201/customers");
});
