// Korean particles that follow a changing word (erasable TypeScript, node --test imports it directly).

const hangul = /[\uAC00-\uD7A3]/g;

function hasFinalConsonant(syllable: string): boolean {
  return (syllable.charCodeAt(0) - 0xac00) % 28 !== 0;
}

// The subject particle 이/가 for text that ends a sentence part (DESIGN 887, 2026-12-08 ruling). It follows the last Hangul
// syllable OUTSIDE a trailing parenthetical: "내용(품목 3개)" is read as "내용" (이), "입고(TWL-4080-GY · 120개)" as "입고" (가).
// Only when nothing precedes the parenthesis does the inside count: "(수량 120개)" is read as "개" (가). No Hangul: 이.
export function subjectParticle(text: string): "이" | "가" {
  const trimmed = text.trim();
  const outside = /^(.*?)\s*\([^()]*\)$/.exec(trimmed)?.[1] ?? trimmed;
  const syllables = outside.match(hangul) ?? trimmed.match(hangul);
  if (!syllables) return "이";
  return hasFinalConsonant(syllables[syllables.length - 1]) ? "이" : "가";
}

// Digits as they are read in Korean: 영 일 이 삼 사 오 육 칠 팔 구. Those read with a final consonant: 0 1 3 6 7 8.
const digitsWithFinal = new Set(["0", "1", "3", "6", "7", "8"]);

// The particle 과/와 for the last word of a code such as "TWL-9". The last letter, digit or Hangul syllable decides: a digit by
// how it is read (8 팔 -> 과, 9 구 -> 와), a Hangul syllable by its final consonant, a Latin letter counts as no final consonant (와).
export function conjunctiveParticle(text: string): "과" | "와" {
  const last = [...text.trim()].reverse().find((char) => /[0-9A-Za-z\uAC00-\uD7A3]/.test(char));
  if (last === undefined) return "와";
  if (/[0-9]/.test(last)) return digitsWithFinal.has(last) ? "과" : "와";
  if (/[A-Za-z]/.test(last)) return "와";
  return hasFinalConsonant(last) ? "과" : "와";
}

// The object particle 을/를 for a word that ends as it is read: a digit by its Korean reading (the same ones as 과/와), a Hangul
// syllable by its final consonant, a Latin letter counts as no final consonant. Used for an order number: 「SO-2026-000186을」.
export function objectParticle(text: string): "을" | "를" {
  return conjunctiveParticle(text) === "과" ? "을" : "를";
}

// 주제 조사 은/는도 같은 읽기로 정한다(과/와가 받침 있음이면 은, 없음이면 는). 일괄 출고 409 알림에서 주문 번호 뒤에 붙는다:
// 「SO-2026-001284는」.
export function topicParticle(text: string): "은" | "는" {
  return conjunctiveParticle(text) === "과" ? "은" : "는";
}
