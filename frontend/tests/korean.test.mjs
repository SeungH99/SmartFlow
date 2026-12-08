import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { conjunctiveParticle, objectParticle, subjectParticle, topicParticle } from "../lib/korean.ts";

test("이/가 follows the last Hangul syllable outside a trailing parenthetical", () => {
  assert.equal(subjectParticle("이 주문 초안의 수정 내용(품목 3개)"), "이");
  assert.equal(subjectParticle("입력 중인 입고(TWL-4080-GY · 120개)"), "가");
  assert.equal(subjectParticle("입력 중인 입고(TWL-4080-GY)"), "가");
  assert.equal(subjectParticle("입력 중인 입고(수량 120개)"), "가");
  assert.equal(subjectParticle("입고 등록에 입력한 내용"), "이");
  assert.equal(subjectParticle("재고 목록"), "이");
  assert.equal(subjectParticle("재고 출고"), "가");
});

test("nothing before the parenthesis: the inside decides; no Hangul at all: 이", () => {
  assert.equal(subjectParticle("(수량 120개)"), "가");
  assert.equal(subjectParticle("(품목 3명)"), "이");
  assert.equal(subjectParticle("ABC-123"), "이");
  assert.equal(subjectParticle(""), "이");
});

test("과/와 follows the final syllable as it is read: digits in Korean, letters as no final consonant", () => {
  const reading = { 0: "과", 1: "과", 2: "와", 3: "과", 4: "와", 5: "와", 6: "과", 7: "과", 8: "과", 9: "와" };
  for (const [digit, particle] of Object.entries(reading)) assert.equal(conjunctiveParticle(`TWL-${digit}`), particle, digit);
  assert.equal(conjunctiveParticle("TWL-9"), "와");
  assert.equal(conjunctiveParticle("TWL-8"), "과");
  assert.equal(conjunctiveParticle("TWL"), "와");
  assert.equal(conjunctiveParticle("수건"), "과");
  assert.equal(conjunctiveParticle("수거"), "와");
  assert.equal(conjunctiveParticle("A-"), "와");
});

test("the module is erasable TypeScript with no imports", () => {
  const source = readFileSync(new URL("../lib/korean.ts", import.meta.url), "utf8").replace(/\r\n/g, "\n");
  assert.doesNotMatch(source, /\benum\b|\bnamespace\b/);
  assert.doesNotMatch(source, /^import /m);
});

test("을/를 follows the same reading as 과/와", () => {
  assert.equal(objectParticle("SO-2026-000187"), "을");
  assert.equal(objectParticle("SO-2026-000186"), "을");
  assert.equal(objectParticle("SO-2026-000182"), "를");
  assert.equal(objectParticle("SO-2026-000183"), "을");
  assert.equal(objectParticle("재고"), "를");
  assert.equal(objectParticle("주문"), "을");
});

test("은/는 follows the same reading as 과/와: 「SO-2026-001284는」, 「SO-2026-001281은」", () => {
  assert.equal(topicParticle("SO-2026-001284"), "는");
  assert.equal(topicParticle("SO-2026-001281"), "은");
  assert.equal(topicParticle("SO-2026-001282"), "는");
  assert.equal(topicParticle("SO-2026-001286"), "은");
  assert.equal(topicParticle("재고"), "는");
  assert.equal(topicParticle("주문"), "은");
});
