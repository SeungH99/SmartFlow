import assert from "node:assert/strict";
import { test } from "node:test";
import { parseMemberPage, parseMemberRow, parseMemberSecret } from "../lib/erp.ts";
import { isValidUsername, memberLabel, memberLeaveSummary, memberListSchema, membersListHref, membersListPath, roleOptions } from "../lib/members.ts";
import { initialListState } from "../lib/list-query.ts";

const raw = { user_id: "12", username: "seoyeon.kim", name: "김서연", role: "SALES", department: "영업팀", is_active: true, is_self: false, is_protected: false };

test("the list path is the organization's members, 50 rows, nothing else", () => {
  assert.equal(membersListPath("org 1", initialListState(memberListSchema)), "/api/v1/organizations/org%201/members/?page_size=50");
  assert.equal(membersListHref("org 1"), "/o/org%201/members");
});

test("a member row is all-or-nothing: every field has its shape", () => {
  assert.deepEqual(parseMemberRow(raw), {
    userId: "12", username: "seoyeon.kim", name: "김서연", role: "SALES", department: "영업팀", isActive: true, isSelf: false, isProtected: false,
  });
  for (const change of [
    { user_id: 12 }, { user_id: "x1" }, { user_id: "" }, { username: "" }, { name: "" }, { role: "OWNER" }, { role: undefined },
    { department: null }, { is_active: "yes" }, { is_self: undefined }, { is_protected: undefined }, { is_protected: "no" },
  ]) {
    assert.equal(parseMemberRow({ ...raw, ...change }), null, JSON.stringify(change));
  }
  assert.equal(parseMemberRow(null), null);
  assert.equal(parseMemberRow([]), null);
});

test("a page of members is null when one row is wrong", () => {
  const page = { count: 2, next_cursor: null, previous_cursor: null, results: [raw, { ...raw, user_id: "13" }] };
  assert.equal(parseMemberPage(page).results.length, 2);
  assert.equal(parseMemberPage({ ...page, results: [raw, { ...raw, role: "x" }] }), null);
});

test("the answer of an add or a reset carries the password once; a replay carries null; anything else is unreadable", () => {
  assert.equal(parseMemberSecret({ ...raw, temporary_password: "k7Qd-3mXv-9Rtc" }).temporaryPassword, "k7Qd-3mXv-9Rtc");
  assert.equal(parseMemberSecret({ ...raw, temporary_password: null }).temporaryPassword, null);
  assert.equal(parseMemberSecret({ ...raw, temporary_password: "" }), null);
  assert.equal(parseMemberSecret({ ...raw, temporary_password: 5 }), null);
  assert.equal(parseMemberSecret({ ...raw }), null);
  assert.equal(parseMemberSecret({ ...raw, temporary_password: "x" }).member.username, "seoyeon.kim");
});

test("usernames follow the server's characters; labels and the leave sentence use the person's words", () => {
  for (const good of ["minji.yoon", "a_b-c+d@e", "ADMIN1", " minji.yoon "]) assert.equal(isValidUsername(good), true, good);
  for (const bad of ["", "a b", "a/b", "a,b", "a#b"]) assert.equal(isValidUsername(bad), false, bad);
  assert.equal(memberLabel({ name: "김서연", username: "seoyeon.kim" }), "김서연(seoyeon.kim)");
  assert.equal(memberLabel({ name: "sales-a", username: "sales-a" }), "sales-a");
  assert.equal(memberLeaveSummary({ username: " minji.yoon ", name: " 윤민지 " }), "입력 중인 구성원(윤민지 · minji.yoon)");
  assert.equal(memberLeaveSummary({ username: "", name: "" }), "입력 중인 구성원");
  assert.deepEqual(roleOptions.map((option) => option.value), ["ADMIN", "SALES", "WAREHOUSE"]);
});
