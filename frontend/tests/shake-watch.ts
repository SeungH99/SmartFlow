// 시험용: 요소에 motion-shake 클래스가 "없다가 붙은" 횟수를 센다. 같은 칸이 연달아 실패해도 처음부터 다시 흔들리는지
// (클래스를 떼었다 붙이는지) 본다. 클래스가 계속 붙어만 있으면 애니메이션은 다시 시작하지 않으므로 횟수가 늘지 않는다.
const shaking = (value: string | null) => (value ?? "").split(/\s+/).includes("motion-shake");

export function watchShake(element: Element) {
  // 바뀌기 전의 class 값들. 다음 값은 그다음 기록의 옛 값이고, 마지막 값은 지금의 class다.
  const before: (string | null)[] = [];
  const observer = new MutationObserver((records) => before.push(...records.map((record) => record.oldValue)));
  observer.observe(element, { attributes: true, attributeFilter: ["class"], attributeOldValue: true });
  let starts = 0;
  return {
    // 지금까지 새로 시작한 흔들림 수.
    count() {
      before.push(...observer.takeRecords().map((record) => record.oldValue));
      const values = [...before, element.getAttribute("class")];
      before.length = 0;
      for (let index = 0; index < values.length - 1; index += 1) {
        if (!shaking(values[index]) && shaking(values[index + 1])) starts += 1;
      }
      return starts;
    },
    stop: () => observer.disconnect(),
  };
}
