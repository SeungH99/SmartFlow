import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { compile } from "tailwindcss";
import { cn, tokenNames } from "../lib/utils.ts";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const tokens = read("../app/tokens.css");
const globals = read("../app/globals.css");

// "{ ... }" 안의 선언을 { 이름: 값 }으로 읽는다. 이 두 블록에는 중첩 블록이 없다.
function declarations(css, opening) {
  const start = css.search(opening);
  assert.notEqual(start, -1, `블록을 찾지 못했다: ${opening}`);
  const body = css.slice(css.indexOf("{", start) + 1, css.indexOf("}", start));
  return Object.fromEntries(
    [...body.matchAll(/(--[\w*-]+)\s*:\s*([^;]+);/g)].map(([, name, value]) => [name, value.trim()]),
  );
}

// 이름이 같은 at-rule 블록을 중괄호 짝을 맞춰 모두 꺼낸다.
function atRules(css, keyword) {
  const found = [];
  for (const match of css.matchAll(new RegExp(`@${keyword}\\s+([\\w-]+)\\s*\\{`, "g"))) {
    let depth = 1;
    let end = match.index + match[0].length;
    for (; depth > 0; end += 1) depth += css[end] === "{" ? 1 : css[end] === "}" ? -1 : 0;
    found.push({ name: match[1], body: css.slice(match.index + match[0].length, end - 1) });
  }
  return found;
}

const squash = (css) => css.replace(/\s+/g, " ").trim();

// globals.css를 Tailwind로 실제 컴파일한다. 클래스가 CSS를 만드는지는 이 결과로 확인한다.
const require = createRequire(import.meta.url);
const appDirectory = fileURLToPath(new URL("../app/", import.meta.url));
const compiler = await compile(globals, {
  base: appDirectory,
  loadStylesheet: async (id, base) => {
    const path = id === "tailwindcss" ? require.resolve("tailwindcss/index.css") : join(base, id);
    return { path, base: dirname(path), content: readFileSync(path, "utf8") };
  },
});
const selector = (name) => `.${name.replace(/[^\w-]/g, "\\$&")}`;
const literal = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
// 클래스 하나를 컴파일해 그 클래스의 첫 규칙을 돌려준다. 규칙을 만들지 않으면 빈 문자열이다.
// 변형은 선택자 뒤에 붙는다(.hover\:x:hover). build()는 앞서 넘긴 클래스도 함께 내므로 선택자로 찾는다.
function ruleOf(name) {
  const css = compiler.build([name]);
  return css.match(new RegExp(`${literal(selector(name))}(?![\\w\\\\-])[^{}]*\\{[^}]*\\}`))?.[0] ?? "";
}
const sorted = (names) => [...names].sort();
const scale = (prefix) => [
  ...new Set([...tokens.matchAll(new RegExp(`--${prefix}-([\\w-]+)\\s*:`, "g"))].map(([, name]) => name)),
];

const semantic = declarations(tokens, /:root,\s*\[data-theme="dark"\]\s*\{/);
const theme = declarations(globals, /@theme inline\s*\{/);
// @property 규칙을 { 이름: { syntax, inherits } }로 읽는다.
const properties = Object.fromEntries(
  atRules(globals, "property").map(({ name, body }) => [
    name,
    Object.fromEntries([...body.matchAll(/([\w-]+)\s*:\s*([^;]+);/g)].map(([, key, value]) => [key, value.trim()])),
  ]),
);

// tokens.css의 semantic 색 이름에서 Tailwind 클래스에 쓸 이름과 그 색의 역할을 구한다.
// --bg-surface-1 → surface-1(bg), --success-text → success-text(text), --accent → accent(bg).
function colorToken(variable) {
  const prefixed = variable.match(/^--(bg|border|text)-(.+)$/);
  if (prefixed) return { name: prefixed[2], role: prefixed[1] };
  const suffixed = variable.match(/^--(.+-(text|bg|border))$/);
  if (suffixed) return { name: suffixed[1], role: suffixed[2] };
  return { name: variable.slice(2), role: "bg" };
}

const colorVariables = Object.keys(semantic).filter((name) => name !== "--focus-ring" && !name.startsWith("--shadow-"));
const colors = colorVariables.map((variable) => ({ variable, ...colorToken(variable) }));
const textStyles = scale("fs");

test("tokens.css에서 semantic 변수를 읽는다", () => {
  assert.equal(semantic["--text-strong"], "var(--gray-100)");
  assert.equal(colors.length, 35);
  assert.equal(new Set(colors.map(({ name }) => name)).size, colors.length, "역할 접두를 뗀 이름이 겹친다");
  assert.equal(textStyles.length, 13);
});

test("semantic 색은 모두 역할 접두 없는 이름으로 @theme에 노출되고 tailwind-merge에 등록된다", () => {
  for (const { variable, name } of colors) {
    assert.equal(theme[`--color-${name}`], `var(${variable})`, `--color-${name}`);
  }
  const exposed = Object.keys(theme).filter((name) => name.startsWith("--color-") && name !== "--color-*");
  assert.deepEqual(sorted(exposed), sorted(colors.map(({ name }) => `--color-${name}`)));
  assert.deepEqual(sorted(tokenNames.color), sorted(colors.map(({ name }) => name)));
});

test("글자 스타일은 크기·행간·굵기를 함께 노출하고 tailwind-merge에 글자 크기로 등록된다", () => {
  for (const name of textStyles) {
    assert.equal(theme[`--text-${name}`], `var(--fs-${name})`);
    assert.equal(theme[`--text-${name}--line-height`], `var(--lh-${name})`);
    assert.equal(theme[`--text-${name}--font-weight`], `var(--fw-${name})`);
  }
  const exposed = Object.keys(theme).filter((name) => /^--text-[\w-]+$/.test(name) && !name.includes("--", 2));
  assert.deepEqual(sorted(exposed), sorted(textStyles.map((name) => `--text-${name}`)));
  assert.deepEqual(sorted(tokenNames.text), sorted(textStyles));
  // 같은 이름이 색과 크기에 함께 있으면 tailwind-merge가 text-* 클래스를 구분하지 못한다.
  assert.deepEqual(textStyles.filter((name) => tokenNames.color.includes(name)), []);
});

test("모서리·그림자·서체·간격·easing은 토큰 값만 노출한다", () => {
  const radii = scale("radius").filter((name) => name !== "full");
  assert.deepEqual(radii, ["xs", "sm", "md", "lg"]);
  for (const name of radii) assert.equal(theme[`--radius-${name}`], `var(--radius-${name})`);
  assert.deepEqual(sorted(tokenNames.radius), sorted(radii));

  const shadows = Object.keys(semantic).filter((name) => name.startsWith("--shadow-"));
  assert.deepEqual(shadows, ["--shadow-popover", "--shadow-overlay"]);
  for (const name of shadows) assert.equal(theme[name], `var(${name})`);
  assert.deepEqual(sorted(tokenNames.shadow), ["overlay", "popover"]);

  for (const name of ["--font-sans", "--font-mono", "--ease-enter", "--ease-move"]) {
    assert.equal(theme[name], `var(${name})`);
  }
  // JetBrains Mono의 리거처를 끈다. font-mono 하나로 식별자 서체 규칙이 모두 적용된다.
  assert.equal(theme["--font-mono--font-feature-settings"], '"liga" 0, "calt" 0');
  assert.deepEqual(sorted(tokenNames.ease), sorted(scale("ease")));
  assert.equal(theme["--spacing"], "var(--space-1)");

  // 토큰에 없는 이름을 @theme에 더하면 그 유틸리티가 생긴다. 노출한 이름이 토큰과 정확히 같아야 한다.
  const exposed = (prefix) => sorted(Object.keys(theme).filter((name) => name.startsWith(prefix) && !name.endsWith("*")));
  assert.deepEqual(exposed("--radius-"), sorted(radii.map((name) => `--radius-${name}`)));
  assert.deepEqual(exposed("--shadow-"), sorted(shadows));
  assert.deepEqual(exposed("--font-"), ["--font-mono", "--font-mono--font-feature-settings", "--font-sans"]);
  assert.deepEqual(exposed("--ease-"), sorted(scale("ease").map((name) => `--ease-${name}`)));
});

test("폭 토큰은 max-w-*로 노출되고 tailwind-merge에 등록된다", () => {
  const widths = { dialog: "--dialog-width", panel: "--panel-width", "panel-narrow": "--panel-width-narrow" };
  for (const [name, variable] of Object.entries(widths)) {
    assert.ok(tokens.includes(`${variable}:`), variable);
    assert.equal(theme[`--container-${name}`], `var(${variable})`, name);
    assert.ok(ruleOf(`max-w-${name}`).includes(`max-width: var(${variable})`), name);
  }
  const exposed = Object.keys(theme).filter((name) => name.startsWith("--container-") && !name.endsWith("*"));
  assert.deepEqual(sorted(exposed), sorted(Object.keys(widths).map((name) => `--container-${name}`)));
  assert.deepEqual(sorted(tokenNames.container), sorted(Object.keys(widths)));
  // 등록하지 않으면 tailwind-merge가 max-w-dialog를 폭으로 보지 않아 앞의 max-w-*가 남는다.
  assert.equal(cn("max-w-full", "max-w-dialog"), "max-w-dialog");
  assert.equal(cn("max-w-panel", "max-w-panel-narrow"), "max-w-panel-narrow");
});

test("반복 애니메이션은 스피너와 스켈레톤 두 가지만 있다", () => {
  const animations = Object.keys(theme).filter((name) => name.startsWith("--animate-") && !name.endsWith("*"));
  assert.deepEqual(sorted(animations), ["--animate-pulse", "--animate-spin"]);
  // DESIGN Motion: 스피너는 한 바퀴 800ms linear, 스켈레톤 맥박은 1600ms 주기 ease-move.
  assert.equal(theme["--animate-spin"], "spin 800ms linear infinite");
  assert.equal(theme["--animate-pulse"], "pulse 1600ms var(--ease-move) infinite");
  const css = compiler.build(["motion-safe:animate-spin", "motion-safe:animate-pulse"]);
  assert.match(css, /@keyframes spin\s*\{/);
  assert.match(css, /@keyframes pulse\s*\{/);
  assert.match(ruleOf("motion-safe:animate-spin"), /animation: spin 800ms linear infinite/);
});

test("Tailwind 기본 색·글자 크기·모서리·그림자·서체·easing·애니메이션·자간은 끈다", () => {
  const namespaces = ["color", "text", "radius", "shadow", "inset-shadow", "drop-shadow", "text-shadow", "font", "ease", "animate", "tracking"];
  for (const namespace of namespaces) assert.equal(theme[`--${namespace}-*`], "initial", `--${namespace}-*`);
  // 끈 기본값의 클래스는 CSS를 만들지 않는다.
  const defaults = [
    "bg-red-500", "text-white", "text-sm", "text-lg", "rounded-xl", "shadow-md", "inset-shadow-sm", "drop-shadow-md",
    "text-shadow-sm", "font-serif", "ease-in-out", "animate-bounce", "animate-ping", "tracking-tight",
  ];
  for (const name of defaults) assert.equal(ruleOf(name), "", name);
});

test("z-index와 duration은 토큰 이름의 유틸리티로만 쓴다", () => {
  const utilities = Object.fromEntries(atRules(globals, "utility").map(({ name, body }) => [name, squash(body)]));
  for (const name of scale("z")) assert.equal(utilities[`z-${name}`], `z-index: var(--z-${name});`);
  assert.deepEqual(sorted(tokenNames.layer), sorted(scale("z")));
  // Tailwind의 transition-* 유틸리티는 --tw-duration을 읽는다. 이 변수를 함께 정하지 않으면 변형 뒤에 붙은
  // transition 유틸리티(hover:transition-opacity 등)가 시간을 기본값으로 되돌린다.
  for (const name of scale("dur")) {
    assert.equal(utilities[`duration-${name}`], `--tw-duration: var(--dur-${name}); transition-duration: var(--dur-${name});`);
  }
  assert.deepEqual(sorted(tokenNames.duration), sorted(scale("dur")));
  // 등록하지 않은 변수는 자식에게 상속된다. 자식의 transition 시간까지 바꾸지 않도록 상속을 끈다.
  assert.deepEqual(properties["--tw-duration"], { syntax: '"*"', inherits: "false" });
});

test("num은 수량을 tabular-nums로 오른쪽 정렬한다", () => {
  const [num] = atRules(globals, "utility").filter(({ name }) => name === "num");
  assert.equal(squash(num.body), "font-variant-numeric: tabular-nums; text-align: right; white-space: nowrap;");
});

test("focus-ring은 불투명한 2px outline이다", () => {
  const [focusRing] = atRules(globals, "utility").filter(({ name }) => name === "focus-ring");
  assert.equal(
    squash(focusRing.body),
    "outline: var(--focus-width) solid var(--focus-ring); outline-offset: var(--focus-offset);",
  );
  assert.equal(semantic["--focus-ring"], "var(--lavender-300)");
});

test("prefers-reduced-motion에서 모든 duration이 0ms다", () => {
  const reduced = tokens.slice(tokens.indexOf("@media (prefers-reduced-motion: reduce)"));
  const durations = declarations(reduced, /:root\s*\{/);
  assert.deepEqual(sorted(Object.keys(durations)), sorted(scale("dur").map((name) => `--dur-${name}`)));
  for (const value of Object.values(durations)) assert.equal(value, "0ms");
});

test("진입·퇴장 모션은 토큰 시간의 keyframes이고 투명도와 이동만 쓴다", () => {
  const motion = atRules(globals, "utility").filter(({ name }) => name.startsWith("motion-"));
  assert.deepEqual(sorted(motion.map(({ name }) => name)), sorted(tokenNames.motion.map((name) => `motion-${name}`)));
  for (const { name, body } of motion) {
    const animations = [...body.matchAll(/animation:\s*([^;]+);/g)].map(([, value]) => value);
    assert.equal(animations.length, 2, `${name}: 진입과 퇴장`);
    // 진입은 닫힘이 아닌 모든 상태(open, delayed-open, instant-open)에, 퇴장은 닫힘 상태에 건다.
    // DESIGN Motion: 진입 dur-overlay(popover는 dur-control), 퇴장 dur-control. 퇴장은 forwards로 끝 상태에 머문다.
    // forwards가 없으면 Radix가 요소를 내리기 전에 한 번 다시 보인다.
    const enter = body.match(/&:not\(\[data-state="closed"\]\)\s*\{\s*animation:\s*([^;]+);/)?.[1];
    const exit = body.match(/&\[data-state="closed"\]\s*\{\s*animation:\s*([^;]+);/)?.[1];
    assert.equal(enter, `motion-enter var(--dur-${name === "motion-popover" ? "control" : "overlay"}) var(--ease-enter)`, name);
    assert.equal(exit, "motion-exit var(--dur-control) var(--ease-enter) forwards", name);
    // Radix Presence는 animationend를 기다린다. transition으로 만들면 퇴장이 잘린다.
    assert.doesNotMatch(body, /transition/, name);
  }
  const keyframes = atRules(globals, "keyframes");
  assert.deepEqual(sorted(keyframes.map(({ name }) => name)), ["motion-enter", "motion-exit"]);
  for (const { name, body } of keyframes) {
    const properties = [...body.matchAll(/([\w-]+)\s*:\s*([^;]+);/g)].map(([, property, value]) => [property, value]);
    assert.deepEqual(properties.map(([property]) => property), ["opacity", "transform"], name);
    assert.match(properties[1][1], /^translate\(/, name);
  }
});

test("모션 위치 변수는 자식에게 상속되지 않는다", () => {
  // 서랍 안의 popover가 서랍의 --motion-x: 100%를 물려받으면 자기 폭만큼 옆에서 들어온다.
  for (const name of ["--motion-x", "--motion-y"]) {
    assert.deepEqual(properties[name], { syntax: '"*"', inherits: "false" }, name);
  }
});

test("globals.css는 색 값을 직접 쓰지 않는다", () => {
  assert.doesNotMatch(globals, /#[0-9a-f]{3,8}\b/i);
  assert.doesNotMatch(globals, /\b(rgb|rgba|hsl|hsla|hwb|lab|lch|oklab|oklch|color|color-mix)\(/);
  const named = "white|black|red|green|blue|yellow|orange|purple|pink|gray|grey|silver|navy|teal|aqua|lime|maroon|olive|fuchsia";
  assert.doesNotMatch(globals.replace(/\/\*[\s\S]*?\*\//g, ""), new RegExp(`:[^;{}]*[\\s,(](?:${named})[\\s,);]`));
  // primitive는 semantic을 거쳐서만 쓴다.
  assert.doesNotMatch(globals, /var\(--(gray|lavender|green|cyan|amber|red|white|black)\b/);
});

test("disabled·제출 중·오류 모양은 hover·active·포커스 모양보다 뒤에 와서 이긴다", () => {
  // 변형 클래스는 구체성이 같아 CSS에서 뒤에 오는 규칙이 이긴다. Button과 Input은 Tailwind가 변형을
  // hover → focus-visible → active → disabled → aria-* 순서로 내는 것에 기대어, disabled 버튼이
  // hover 색을 받지 않게 한다(옛 .button 규칙에서 실제로 났던 버그다).
  const order = [
    "hover:bg-accent-hover", "focus-visible:border-control-hover", "active:bg-accent-active",
    "disabled:bg-surface-1", "aria-busy:bg-accent-active", "aria-invalid:border-danger-border",
  ];
  const css = compiler.build(order);
  const positions = order.map((name) => css.indexOf(selector(name)));
  for (const [index, position] of positions.entries()) assert.notEqual(position, -1, order[index]);
  assert.deepEqual(positions, [...positions].sort((left, right) => left - right), order.join(" < "));
  // 옛 규칙은 남기지 않는다.
  assert.doesNotMatch(globals, /^\s*\.(?:button|field|notice)\b/m);
});

// ---------- 금지 클래스 ----------

const paintPrefixes = "text|bg|border(?:-[trblxyse])?|outline|divide|fill|stroke|decoration|caret|from|via|to";
const colorPrefixes = `${paintPrefixes}|shadow`;
const allowedPrefixes = { text: ["text", "caret", "decoration"], bg: ["bg"], border: ["border", "divide", "outline"] };
const shadcnNames = [
  "background", "foreground", "card", "card-foreground", "popover", "popover-foreground", "primary",
  "primary-foreground", "secondary", "secondary-foreground", "muted-foreground", "accent-foreground",
  "destructive", "destructive-foreground", "input", "ring", "border", "sidebar[\\w-]*", "chart-\\d",
].join("|");
const palette = "slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose";
const start = "(?<![\\w-])";
const end = "(?![\\w-])";

const forbidden = [
  // shadow 접두는 뺀다. shadow-popover는 우리 그림자 토큰이고 shadcn 이름(popover)과 겹친다.
  ["shadcn 변수 클래스", `${start}(?:${paintPrefixes}|ring)-(?:${shadcnNames})${end}`],
  ["기본 팔레트 색", `${start}(?:${colorPrefixes}|ring)-(?:(?:${palette})-\\d{2,3}|white|black)${end}`],
  // shadcn은 hover와 선택 면에 bg-accent를 쓴다. 우리 accent는 주요 동작의 면이라 상태 변형 뒤에 오지 않는다.
  ["상태 변형 뒤의 bg-accent", `(?<=:)bg-accent${end}`],
  // bg-[#fff], bg-(--gray-900), text-[13px]처럼 토큰 이름을 거치지 않는 값.
  ["임의 값", `${start}(?:${paintPrefixes})-[\\[(]`],
  ["ring 포커스", `${start}(?:inset-)?ring(?:-[\\w\\[(]|(?=[\\s"'\\x60]))`],
  ["outline 제거", `${start}outline-(?:none|hidden|0)${end}`],
  ["토큰에 없는 모서리", `${start}rounded-(?:[a-z]{1,2}-)?(?:(?:xl|[2-4]xl)${end}|[\\[(])`],
  // 아래 세 가지는 끈 기본값이라 CSS를 만들지 않는다. 조용히 빠지지 않도록 막는다.
  ["토큰에 없는 글자 크기", `${start}text-(?:xs|sm|base|lg|xl|[2-9]xl)${end}`],
  ["토큰에 없는 그림자", `${start}(?:inset-|drop-|text-)?shadow-(?:2xs|xs|sm|md|lg|xl|2xl|inner)${end}`],
  ["자간", `${start}-?tracking-[\\w\\[(]`],
  ["숫자 z-index", `${start}-?z-[\\d\\[(]`],
  // 객체 키(dark: 2)는 변형이 아니다. 변형은 바로 뒤에 클래스가 온다.
  ["dark: 변형", `${start}dark:(?=[\\w\\[@*-])`],
  ["tw-animate 클래스", `${start}(?:animate-(?:in|out)|fade-(?:in|out)|zoom-(?:in|out)|slide-(?:in-from|out-to)|spin-(?:in|out))`],
  ["기본 애니메이션", `${start}animate-(?:ping|bounce)${end}`],
  ["scale", `${start}-?scale-`],
  ["숫자 duration·delay", `${start}(?:duration|delay)-[\\d\\[(]`],
  ["토큰에 없는 easing", `${start}ease-(?:(?:in|out|in-out|linear)${end}|[\\[(])`],
  [
    "색 값 직접 쓰기",
    `#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3,4})${end}|${start}(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color-mix)\\(|\\(--(?:gray|lavender|green|cyan|amber|red|white|black)\\b`,
  ],
].map(([rule, pattern]) => [rule, new RegExp(pattern, "g")]);

// motion-safe: 없이 반복 애니메이션을 켠 클래스를 찾는다. 변형의 순서는 따지지 않는다.
function unsafeAnimations(source) {
  return [...source.matchAll(/[^\s"'\x60]*animate-(?:spin|pulse)(?![\w-])/g)]
    .map(([token]) => token.split(":"))
    .filter((parts) => /^animate-(?:spin|pulse)$/.test(parts.at(-1)) && !parts.includes("motion-safe"))
    .map((parts) => `motion-safe 없는 반복 애니메이션: ${parts.join(":")}`);
}

// 색 토큰을 역할과 맞지 않는 유틸리티에 쓴 것(bg-strong, text-surface-1, text-accent 등)을 찾는다.
function wrongRoles(source) {
  const found = [];
  for (const { name, role } of colors) {
    for (const [match, prefix] of source.matchAll(new RegExp(`${start}(${colorPrefixes})-${name}${end}`, "g"))) {
      if (!allowedPrefixes[role].includes(prefix.replace(/-[trblxyse]$/, ""))) found.push(`역할이 다른 색: ${match}`);
    }
  }
  return found;
}

function findForbidden(source) {
  const found = forbidden.flatMap(([rule, pattern]) => [...source.matchAll(pattern)].map(([match]) => `${rule}: ${match}`));
  return [...found, ...unsafeAnimations(source), ...wrongRoles(source)];
}

test("금지 클래스 검사는 shadcn 기본값과 역할이 다른 색을 잡는다", () => {
  const cases = {
    "bg-primary text-primary-foreground": 2,
    "hover:bg-accent-foreground border-input": 2,
    "focus-visible:ring-[3px] focus-visible:ring-ring/50": 3,
    "outline-none": 1,
    "rounded-xl": 1,
    "rounded-t-2xl": 1,
    "data-[state=open]:z-50": 1,
    "z-[60]": 1,
    "dark:bg-surface-1": 1,
    "data-[state=open]:animate-in data-[state=closed]:fade-out-0 zoom-in-95": 3,
    "slide-in-from-top-2": 1,
    "animate-spin": 1,
    "animate-ping": 1,
    "scale-95": 1,
    "duration-200": 1,
    "ease-in-out": 1,
    "bg-red-500 text-white": 2,
    "bg-[#5e6ad2]": 2,
    "bg-[var(--gray-900)]": 2,
    "bg-(--gray-900)": 2,
    "bg-[rgb(0,0,0)] bg-[oklch(0.5_0.1_250)] bg-[red] bg-[color:#fff]": 7,
    "#0e2316": 1,
    "text-[13px] border-[3px]": 2,
    "text-lg leading-none font-semibold tracking-tight": 2,
    "shadow-md inset-shadow-sm drop-shadow-lg": 3,
    "hover:bg-accent focus:bg-accent data-[state=open]:bg-accent": 3,
    "focus-visible:ring inset-ring-2": 2,
    "-z-10 z-(--layer)": 2,
    "rounded-[10px]": 1,
    "shadow-accent": 1,
    "hover:animate-pulse motion-reduce:animate-spin": 2,
    "ease-linear ease-[cubic-bezier(0.5,2,0.5,1)]": 2,
    "bg-strong": 1,
    "text-surface-1": 1,
    "text-accent": 1,
    "border-b-strong": 1,
    "bg-success-text": 1,
    "bg-muted": 1,
  };
  for (const [source, count] of Object.entries(cases)) {
    assert.equal(findForbidden(`className="${source}"`).length, count, source);
  }
});

test("금지 클래스 검사는 토큰 유틸리티를 막지 않는다", () => {
  const allowed = [
    "text-strong text-num-key bg-surface-1 border border-control hover:border-control-hover",
    "bg-accent hover:bg-accent-hover active:bg-accent-active text-on-accent",
    "text-success-text bg-success-bg border-success-border border-b-hairline divide-hairline",
    "rounded-md rounded-t-lg shadow-popover z-dialog focus-visible:focus-ring",
    "motion-dialog motion-scrim duration-press ease-enter transition-colors",
    "motion-safe:animate-spin motion-safe:animate-pulse text-muted placeholder:text-subtle",
    "bg-transparent text-current border-transparent bg-scrim",
    "motion-safe:hover:animate-spin hover:motion-safe:animate-pulse",
    "text-caption font-medium outline-offset-2 shadow-none",
    "const themes = { light: 1, dark: 2 }",
    "#switch-organization #page-title",
  ];
  for (const source of allowed) assert.deepEqual(findForbidden(`className="${source}"`), [], source);
});

// Tailwind는 frontend/의 소스 파일을 모두 읽는다(tests/와 컴포넌트 테스트 파일은 globals.css에서 뺐다).
// 검사도 같은 범위를 본다.
function sourceFiles(directory) {
  const files = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (["node_modules", ".next", "tests"].includes(entry.name)) continue;
      files.push(...sourceFiles(new URL(`${entry.name}/`, directory)));
    } else if (!entry.name.includes(".test.") && /\.(?:[cm]?[jt]sx?|mdx?|html)$/.test(entry.name)) {
      files.push(new URL(entry.name, directory));
    }
  }
  return files;
}

test("Tailwind가 읽는 소스에 금지 클래스가 없다", () => {
  const root = new URL("../", import.meta.url);
  const files = sourceFiles(root);
  // 검사 범위가 줄어든 것을 모르고 지나가지 않게 한다.
  for (const directory of ["app/", "components/", "lib/"]) {
    assert.ok(files.some(({ href }) => href.startsWith(new URL(directory, root).href)), directory);
  }
  const found = files.flatMap((file) =>
    findForbidden(readFileSync(file, "utf8")).map((hit) => `${file.href.slice(root.href.length)}: ${hit}`),
  );
  assert.deepEqual(found, []);
});

test("허용한 토큰 클래스는 실제로 CSS를 만든다", () => {
  const names = [
    "text-strong", "text-num-key", "bg-surface-1", "border-control", "hover:border-control-hover", "bg-accent",
    "text-on-accent", "text-success-text", "bg-success-bg", "border-success-border", "border-b-hairline", "divide-hairline",
    "rounded-xs", "rounded-md", "rounded-t-lg", "shadow-popover", "shadow-overlay", "z-dialog", "z-sticky",
    "focus-visible:focus-ring", "motion-dialog", "motion-scrim", "motion-drawer-left", "motion-drawer-right",
    "motion-sheet", "motion-popover", "duration-press", "duration-control", "duration-overlay", "ease-enter", "ease-move",
    "transition-colors", "motion-safe:animate-spin", "motion-safe:animate-pulse", "placeholder:text-subtle", "bg-scrim",
    "font-sans", "font-mono", "font-medium", "num", "p-4",
  ];
  for (const name of names) assert.notEqual(ruleOf(name), "", name);
  // 유틸리티는 tokens.css의 변수를 직접 읽는다.
  assert.match(ruleOf("text-strong"), /color: var\(--text-strong\)/);
  assert.match(ruleOf("p-4"), /padding: calc\(var\(--space-1\) \* 4\)/);
});

// ---------- cn() ----------

test("cn은 글자 색과 글자 크기를 함께 남긴다", () => {
  assert.equal(cn("text-strong", "text-num-key"), "text-strong text-num-key");
  assert.equal(cn("text-num-key", "text-strong"), "text-num-key text-strong");
});

test("cn은 같은 종류의 토큰 클래스 중 뒤의 것을 남긴다", () => {
  assert.equal(cn("text-muted", "text-strong"), "text-strong");
  assert.equal(cn("text-body", "text-num-key"), "text-num-key");
  assert.equal(cn("bg-surface-1", "bg-surface-2"), "bg-surface-2");
  assert.equal(cn("border-hairline", "border-control"), "border-control");
  assert.equal(cn("rounded-md", "rounded-lg"), "rounded-lg");
  assert.equal(cn("shadow-popover", "shadow-overlay"), "shadow-overlay");
  assert.equal(cn("z-sticky", "z-dialog"), "z-dialog");
  assert.equal(cn("duration-press", "duration-overlay"), "duration-overlay");
  assert.equal(cn("ease-enter", "ease-move"), "ease-move");
  assert.equal(cn("motion-dialog", "motion-drawer-right"), "motion-drawer-right");
});

test("cn은 num이 뒤에 오면 앞의 글자 정렬을 지운다", () => {
  // num은 오른쪽 정렬을 함께 정한다. 표 머리글의 text-left가 CSS에서 num보다 뒤에 나와 이기므로 지워야 한다.
  assert.equal(cn("px-3 text-left", "num"), "px-3 num");
  assert.equal(cn("num", "text-num-key", "text-strong"), "num text-num-key text-strong");
});

test("컴포넌트 테스트 파일은 Tailwind가 읽지 않는다", () => {
  // 테스트에만 있는 클래스(금지 예시 포함)가 배포 CSS에 실리지 않게 한다.
  assert.ok(globals.includes('@source not "../components/**/*.test.tsx";'));
  const names = sourceFiles(new URL("../", import.meta.url)).map(({ href }) => href);
  assert.deepEqual(names.filter((name) => name.includes(".test.")), []);
  assert.ok(names.some((name) => name.endsWith("/components/ui/button.tsx")));
});

test("cn은 거짓 값을 버린다", () => {
  assert.equal(cn("text-strong", false, undefined, null, ["bg-surface-1", { "border-control": true, "z-nav": false }]), "text-strong bg-surface-1 border-control");
});
