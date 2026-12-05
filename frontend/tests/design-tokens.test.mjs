import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { test } from "node:test";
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
const sorted = (names) => [...names].sort();
const scale = (prefix) => [
  ...new Set([...tokens.matchAll(new RegExp(`--${prefix}-([\\w-]+)\\s*:`, "g"))].map(([, name]) => name)),
];

const semantic = declarations(tokens, /:root,\s*\[data-theme="dark"\]\s*\{/);
const theme = declarations(globals, /@theme inline\s*\{/);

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
});

test("Tailwind 기본 색·글자 크기·모서리·그림자·서체·easing·애니메이션은 끈다", () => {
  for (const namespace of ["color", "text", "radius", "shadow", "font", "ease", "animate"]) {
    assert.equal(theme[`--${namespace}-*`], "initial", `--${namespace}-*`);
  }
});

test("z-index와 duration은 토큰 이름의 유틸리티로만 쓴다", () => {
  const utilities = Object.fromEntries(atRules(globals, "utility").map(({ name, body }) => [name, squash(body)]));
  for (const name of scale("z")) assert.equal(utilities[`z-${name}`], `z-index: var(--z-${name});`);
  assert.deepEqual(sorted(tokenNames.layer), sorted(scale("z")));
  for (const name of scale("dur")) {
    assert.equal(utilities[`duration-${name}`], `transition-duration: var(--dur-${name});`);
  }
  assert.deepEqual(sorted(tokenNames.duration), sorted(scale("dur")));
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
    for (const value of animations) {
      assert.match(value, /^motion-(enter|exit) var\(--dur-(control|overlay)\) var\(--ease-enter\)( forwards)?$/, name);
    }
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

test("globals.css는 색 값을 직접 쓰지 않는다", () => {
  assert.doesNotMatch(globals, /#[0-9a-f]{3,8}\b/i);
  assert.doesNotMatch(globals, /\b(rgb|rgba|hsl|hsla|oklch)\(/);
  // primitive는 semantic을 거쳐서만 쓴다.
  assert.doesNotMatch(globals, /var\(--(gray|lavender|green|cyan|amber|red|white|black)\b/);
});

// ---------- 금지 클래스 ----------

const colorPrefixes = "text|bg|border(?:-[trblxyse])?|outline|divide|fill|stroke|decoration|caret|from|via|to";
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
  ["shadcn 변수 클래스", `${start}(?:${colorPrefixes}|ring)-(?:${shadcnNames})${end}`],
  ["기본 팔레트 색", `${start}(?:${colorPrefixes}|ring|shadow)-(?:(?:${palette})-\\d{2,3}|white|black)${end}`],
  ["ring 포커스", `${start}ring-[\\w\\[]`],
  ["outline 제거", `${start}outline-(?:none|hidden|0)${end}`],
  ["토큰에 없는 모서리", `${start}rounded-(?:[a-z]{1,2}-)?(?:xl|[2-4]xl)${end}`],
  ["숫자 z-index", `${start}z-(?:\\d|\\[)`],
  ["dark: 변형", `${start}dark:`],
  ["tw-animate 클래스", `${start}(?:animate-(?:in|out)|fade-(?:in|out)|zoom-(?:in|out)|slide-(?:in-from|out-to)|spin-(?:in|out))`],
  ["기본 애니메이션", `${start}animate-(?:ping|bounce)${end}`],
  ["motion-safe 없는 반복 애니메이션", `(?<![\\w-])(?<!motion-safe:)animate-(?:spin|pulse)${end}`],
  ["scale", `${start}-?scale-`],
  ["숫자 duration·delay", `${start}(?:duration|delay)-(?:\\d|\\[)`],
  ["토큰에 없는 easing", `${start}ease-(?:in|out|in-out)${end}`],
  ["색 값 직접 쓰기", `\\[#[0-9a-fA-F]{3,8}\\]|var\\(--(?:gray|lavender|green|cyan|amber|red|white|black)\\b`],
].map(([rule, pattern]) => [rule, new RegExp(pattern, "g")]);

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
  return [...found, ...wrongRoles(source)];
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
    "bg-[#5e6ad2]": 1,
    "bg-[var(--gray-900)]": 1,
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
  ];
  for (const source of allowed) assert.deepEqual(findForbidden(`className="${source}"`), [], source);
});

test("components와 app에 금지 클래스가 없다", () => {
  const found = [];
  for (const directory of ["../components/", "../app/"]) {
    const root = new URL(directory, import.meta.url);
    for (const entry of readdirSync(root, { recursive: true })) {
      if (!/\.tsx?$/.test(entry)) continue;
      const source = readFileSync(new URL(entry.replaceAll("\\", "/"), root), "utf8");
      found.push(...findForbidden(source).map((hit) => `${directory.slice(3)}${entry}: ${hit}`));
    }
  }
  assert.deepEqual(found, []);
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

test("cn은 거짓 값을 버린다", () => {
  assert.equal(cn("text-strong", false, undefined, null, ["bg-surface-1", { "border-control": true, "z-nav": false }]), "text-strong bg-surface-1 border-control");
});
