import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { compile } from "tailwindcss";
import { cn, tokenNames } from "../lib/utils.ts";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const tokens = read("../app/tokens.css");
const globals = read("../app/globals.css");

// "{ ... }" 안의 선언을 { 이름: 값 }으로 읽는다. 중괄호 짝을 맞춰 블록 끝을 찾고,
// 안에 든 블록(@theme 안의 @keyframes pulse 등)은 건너뛴다.
function declarations(css, opening) {
  const start = css.search(opening);
  assert.notEqual(start, -1, `블록을 찾지 못했다: ${opening}`);
  const from = css.indexOf("{", start) + 1;
  let depth = 1;
  let end = from;
  let own = "";
  for (; depth > 0 && end < css.length; end += 1) {
    const char = css[end];
    if (char === "{") depth += 1;
    else if (char === "}") depth -= 1;
    else if (depth === 1) own += char;
  }
  return Object.fromEntries(
    [...own.matchAll(/(--[\w*-]+)\s*:\s*([^;]+);/g)].map(([, name, value]) => [name, value.trim()]),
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
  if (/^--chart-\d$/.test(variable)) return { name: variable.slice(2), role: "chart" };
  return { name: variable.slice(2), role: "bg" };
}

// 3층(scale)의 :root 블록. 값은 이 파일 안에 상수로 적고 tokens.css와 맞춘다(Design/은 CI에 없다).
const scaleTokens = declarations(tokens.slice(tokens.indexOf("3. scale")), /:root\s*\{/);

const colorVariables = Object.keys(semantic).filter((name) => name !== "--focus-ring" && !name.startsWith("--shadow-"));
const colors = colorVariables.map((variable) => ({ variable, ...colorToken(variable) }));
const textStyles = scale("fs");

test("tokens.css에서 semantic 변수를 읽는다", () => {
  assert.equal(semantic["--text-strong"], "var(--fog-100)");
  assert.equal(colors.length, 40);
  assert.equal(new Set(colors.map(({ name }) => name)).size, colors.length, "역할 접두를 뗀 이름이 겹친다");
  assert.equal(textStyles.length, 14);
});

test("tokens.css의 :root는 v2 다크 값이고 v1 primitive가 없다", () => {
  assert.doesNotMatch(tokens, /--(?:gray|lavender|cyan)-\d/);
  assert.doesNotMatch(tokens, /jetbrains/i);
  // semantic 값은 모두 primitive를 var()로 가리킨다. 그림자만 값을 직접 쓴다.
  for (const [name, value] of Object.entries(semantic)) {
    if (name === "color-scheme" || name.startsWith("--shadow-")) continue;
    assert.match(value, /^var\(--[\w-]+\)$/, name);
  }
  assert.equal(semantic["--shadow-popover"], "0 8px 24px rgba(2, 4, 8, 0.5)");
  assert.equal(semantic["--shadow-overlay"], "0 16px 48px rgba(2, 4, 8, 0.6)");
  assert.equal(semantic["--focus-ring"], "var(--sky-500)");
});

// ---------- 라이트 테마(T17, Decisions 132) ----------

// 라이트 값의 원본은 Design/ds/project/tokens.css의 [data-theme="light"]다. Design/은 CI에 없으므로 값을 여기에도 적는다.
const lightSemantic = {
  "--bg-canvas": "var(--fog-25)", "--bg-surface-1": "var(--white)", "--bg-surface-2": "var(--fog-50)",
  "--bg-surface-3": "var(--fog-130)", "--bg-surface-4": "var(--fog-150)", "--bg-inverse": "var(--night-850)",
  "--bg-scrim": "var(--black-a40)", "--border-hairline": "var(--fog-110)", "--border-panel": "var(--fog-160)",
  "--border-control": "var(--night-430)", "--border-control-hover": "var(--night-540)",
  "--text-strong": "var(--night-950)", "--text-default": "var(--night-650)", "--text-muted": "var(--night-560)",
  "--text-subtle": "var(--night-530)", "--text-disabled": "var(--fog-300)", "--text-on-accent": "var(--white)",
  "--text-on-inverse": "var(--white)", "--text-link": "var(--sky-840)", "--text-link-hover": "var(--sky-880)",
  "--accent": "var(--sky-820)", "--accent-hover": "var(--sky-850)", "--accent-active": "var(--sky-880)",
  "--focus-ring": "var(--sky-820)", "--success-text": "var(--green-850)", "--success-bg": "var(--green-50)",
  "--success-border": "var(--green-700)", "--info-text": "var(--sky-840)", "--info-bg": "var(--sky-50)",
  "--info-border": "var(--sky-700)", "--warning-text": "var(--amber-850)", "--warning-bg": "var(--amber-50)",
  "--warning-border": "var(--amber-700)", "--danger-text": "var(--red-700)", "--danger-bg": "var(--red-50)",
  "--danger-border": "var(--red-550)", "--danger-solid": "var(--red-650)", "--danger-solid-hover": "var(--red-720)",
  "--danger-solid-active": "var(--red-850)",
  "--chart-1": "var(--sky-820)", "--chart-2": "var(--orange-750)",
  "--shadow-popover": "0 8px 24px rgba(16, 24, 40, 0.12)", "--shadow-overlay": "0 16px 48px rgba(16, 24, 40, 0.18)",
};
const lightPrimitives = {
  "--fog-25": "#f2f4f7", "--fog-50": "#eef1f5", "--fog-110": "#e3e7ed", "--fog-130": "#e1e6ee", "--fog-150": "#d4dbe5",
  "--fog-160": "#d0d6df", "--fog-300": "#a3a9b4", "--night-430": "#7a8190", "--night-530": "#5f6676", "--night-540": "#5c6371",
  "--night-560": "#555c6a", "--black-a40": "rgba(10, 13, 20, 0.4)", "--sky-50": "#e7f1fb", "--sky-700": "#5286b8",
  "--orange-750": "#c2570c", "--sky-820": "#0b6cc0", "--sky-840": "#0a62ad", "--sky-850": "#095ea8", "--sky-880": "#084e8c", "--green-50": "#e8f5ed",
  "--green-700": "#4f9469", "--green-850": "#18703c", "--amber-50": "#fbf2df", "--amber-700": "#9c7832", "--amber-850": "#7f5300",
  "--red-50": "#fcebe9", "--red-550": "#cf6b62", "--red-650": "#c0392b", "--red-700": "#b3261e", "--red-720": "#a83226",
  "--red-850": "#8f2a20",
};
const lightByAttribute = declarations(tokens, /\[data-theme="light"\]\s*\{/);
const lightBySystem = declarations(tokens, /:root:not\(\[data-theme\]\)\s*\{/);
// 선언의 이름과 값을 쓴 순서대로 읽는다(선언 순서도 두 블록이 같아야 한다).
const entries = (block) => Object.entries(block);

test("라이트 값은 [data-theme=\"light\"]와 기기 설정(prefers-color-scheme: light, 속성 없음) 두 곳에 있고 서로 같다", () => {
  assert.deepEqual(entries(lightBySystem), entries(lightByAttribute));
  // 두 번째 블록은 기기가 밝은 설정이고 data-theme 속성이 없을 때만 걸린다. 명시한 다크는 이 규칙에 걸리지 않는다.
  assert.match(squash(tokens), /@media \(prefers-color-scheme: light\) \{ :root:not\(\[data-theme\]\) \{ color-scheme: light;/);
  assert.equal(tokens.match(/\[data-theme="light"\]\s*\{/g).length, 1);
  assert.equal(tokens.match(/:root:not\(\[data-theme\]\)\s*\{/g).length, 1);
  assert.equal(tokens.match(/prefers-color-scheme/g).length, 2, "주석의 설명 한 번과 미디어 쿼리 한 번");
  // 나중에 오는 규칙이 이긴다: 라이트는 다크 :root 뒤에 있다. 속성 규칙([data-theme="light"])은 :root와 구체성이 같다.
  assert.ok(tokens.indexOf('[data-theme="light"] {') > tokens.indexOf('[data-theme="dark"] {'));
  assert.ok(tokens.indexOf("@media (prefers-color-scheme: light)") > tokens.indexOf('[data-theme="dark"] {'));
});

test("라이트 값은 디자인 시스템의 [data-theme=\"light\"] 블록과 같다(semantic 색 41개와 그림자 2개, primitive 31개)", () => {
  assert.equal(Object.keys(lightSemantic).length, 41 + 2);
  assert.equal(Object.keys(lightPrimitives).length, 31);
  assert.deepEqual(lightByAttribute, { ...lightPrimitives, ...lightSemantic });
  // color-scheme은 원본에 없다. 브라우저 기본 컨트롤(스크롤바, 입력)을 테마에 맞춰 밝게 그리려고 더했다. 두 블록 모두에 있다.
  assert.match(squash(tokens), /\[data-theme="light"\] \{ color-scheme: light;/);
  assert.match(squash(tokens), /:root:not\(\[data-theme\]\) \{ color-scheme: light;/);
});

test("라이트는 다크와 같은 semantic 이름을 모두 다시 매핑하고 primitive는 값만 바꾸지 않는다", () => {
  const light = Object.keys(lightByAttribute).filter((name) => Object.hasOwn(lightSemantic, name));
  assert.deepEqual(sorted(light), sorted(Object.keys(semantic)));
  // 라이트의 primitive 이름은 다크 primitive와 겹치지 않는다(겹치면 다크 값이 바뀐다). 겹치는 night-850, night-650, white는 다크에서 가져다 쓴다.
  const rootPrimitives = declarations(tokens, /:root\s*\{/);
  for (const name of Object.keys(lightPrimitives)) assert.equal(name in rootPrimitives, false, name);
  // 라이트가 가리키는 var()는 라이트 primitive나 다크 :root의 primitive(white, night-650, night-850, night-950)로 풀린다.
  for (const value of Object.values(lightSemantic)) {
    const name = value.match(/^var\((--[\w-]+)\)$/)?.[1];
    if (name) assert.ok(name in lightPrimitives || name in rootPrimitives, value);
  }
  assert.match(squash(tokens), /:root, \[data-theme="dark"\] \{ color-scheme: dark;/);
});

test("디자인 시스템 원본이 이 저장소에 있으면 라이트 블록이 원본과 같다", { skip: !existsSync(new URL("../../Design/ds/project/tokens.css", import.meta.url)) }, () => {
  const source = read("../../Design/ds/project/tokens.css");
  const original = declarations(source, /\[data-theme="light"\]\s*\{/);
  // 그래프 색(chart-1, chart-2)과 그 primitive(orange-750)는 1.0 대시보드에서 이 저장소가 먼저 더했다(Decisions 164, 원본에는 아직 없다).
  const { "--chart-1": chart1, "--chart-2": chart2, "--orange-750": orange, ...rest } = lightByAttribute;
  assert.deepEqual(rest, original);
  assert.deepEqual([chart1, chart2, orange], ["var(--sky-820)", "var(--orange-750)", "#c2570c"]);
});

// WCAG 상대 휘도 대비. 라이트 값을 옮기다 틀린 글자를 잡는 표본 검사다(전체 96쌍은 Design/contrast-check.md 9절).
function luminance(hex) {
  const [red, green, blue] = [1, 3, 5].map((index) => {
    const channel = Number.parseInt(hex.slice(index, index + 2), 16) / 255;
    return channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}
function contrast(foreground, background) {
  const [high, low] = [luminance(foreground), luminance(background)].sort((a, b) => b - a);
  return (high + 0.05) / (low + 0.05);
}
// 라이트 semantic 이름의 색을 hex로 푼다. 다크 :root에서 가져오는 primitive(white, night-650 등)도 푼다.
const rootPrimitiveValues = declarations(tokens, /:root\s*\{/);
function lightHex(name) {
  const ref = lightSemantic[name].match(/^var\((--[\w-]+)\)$/)[1];
  return lightPrimitives[ref] ?? rootPrimitiveValues[ref];
}

test("라이트 대비 표본: 본문 7:1, 보조 글자 4.5:1, 경계와 강조 3:1(contrast-check.md 9절)", () => {
  const surfaces = ["--bg-canvas", "--bg-surface-1", "--bg-surface-2", "--bg-surface-3"];
  for (const surface of surfaces) {
    for (const text of ["--text-strong", "--text-default"]) assert.ok(contrast(lightHex(text), lightHex(surface)) >= 7, `${text} on ${surface}`);
    for (const text of ["--text-muted", "--text-subtle", "--text-link"]) {
      if (text === "--text-link" && surface === "--bg-surface-3") continue;
      assert.ok(contrast(lightHex(text), lightHex(surface)) >= 4.5, `${text} on ${surface}`);
    }
  }
  assert.ok(contrast(lightHex("--text-on-accent"), lightHex("--accent")) >= 4.5, "주요 버튼 라벨");
  assert.ok(contrast(lightHex("--text-on-accent"), lightHex("--accent-active")) >= 7);
  assert.ok(contrast(lightHex("--text-on-inverse"), lightHex("--bg-inverse")) >= 7);
  for (const surface of ["--bg-canvas", "--bg-surface-1", "--bg-surface-2"]) {
    for (const edge of ["--border-control", "--accent", "--focus-ring"]) assert.ok(contrast(lightHex(edge), lightHex(surface)) >= 3, `${edge} on ${surface}`);
  }
  for (const tone of ["success", "info", "warning", "danger"]) {
    assert.ok(contrast(lightHex(`--${tone}-text`), lightHex(`--${tone}-bg`)) >= 4.5, `${tone} 글자`);
    assert.ok(contrast(lightHex(`--${tone}-border`), lightHex(`--${tone}-bg`)) >= 3, `${tone} 테두리`);
  }
  // 여유가 가장 적은 쌍: bg-surface-3 위 text-subtle 4.59:1.
  assert.ok(Math.abs(contrast(lightHex("--text-subtle"), lightHex("--bg-surface-3")) - 4.59) < 0.01);
});

test("간격 토큰은 4px 단위 여덟 개뿐이고 20px와 40px가 없다", () => {
  assert.deepEqual(scale("space"), ["1", "2", "3", "4", "6", "8", "12", "16"]);
  const pixels = { 1: 4, 2: 8, 3: 12, 4: 16, 6: 24, 8: 32, 12: 48, 16: 64 };
  for (const [name, value] of Object.entries(pixels)) assert.equal(scaleTokens[`--space-${name}`], `${value}px`, name);
  for (const name of ["--space-5", "--space-10"]) assert.equal(name in scaleTokens, false, name);
});

test("모션 토큰은 v2 값 15개와 필수 칸 흔들림의 shift-shake 하나다", () => {
  const motion = {
    "--dur-press": "90ms", "--dur-hover": "150ms", "--dur-control": "200ms", "--dur-overlay": "300ms",
    "--loop-spin": "800ms", "--loop-pulse": "1600ms", "--hold-toast": "4000ms", "--fade-row-mark": "1600ms",
    "--ease-enter": "cubic-bezier(0.2, 0.8, 0.2, 1)", "--ease-move": "cubic-bezier(0.65, 0, 0.35, 1)",
    "--shift-dialog": "8px", "--shift-popover": "4px", "--shift-btn": "1px", "--shift-shake": "4px",
    "--scale-btn-press": "0.985", "--opacity-pulse-min": "0.45",
  };
  const names = ["dur-", "loop-", "hold-", "fade-", "ease-", "shift-", "scale-", "opacity-"];
  const found = Object.keys(scaleTokens).filter((name) => names.some((prefix) => name.startsWith(`--${prefix}`)));
  assert.deepEqual(sorted(found), sorted(Object.keys(motion)));
  assert.deepEqual(Object.fromEntries(found.map((name) => [name, scaleTokens[name]])), motion);
});

test("층 토큰: z-popover는 대화상자 위의 65다", () => {
  const layers = { sticky: "10", nav: "20", panel: "40", dialog: "60", popover: "65", toast: "70" };
  for (const [name, value] of Object.entries(layers)) assert.equal(scaleTokens[`--z-${name}`], value, name);
  assert.deepEqual(sorted(scale("z")), sorted(Object.keys(layers)));
});

test("자간 토큰은 page-title의 -0.01em 하나뿐이다", () => {
  const spacing = Object.keys(scaleTokens).filter((name) => name.startsWith("--ls-"));
  assert.deepEqual(spacing, ["--ls-page-title"]);
  assert.equal(scaleTokens["--ls-page-title"], "-0.01em");
  assert.equal(theme["--text-page-title--letter-spacing"], "var(--ls-page-title)");
  // 다른 글자 스타일에는 자간을 노출하지 않는다.
  assert.deepEqual(Object.keys(theme).filter((name) => name.endsWith("--letter-spacing")), ["--text-page-title--letter-spacing"]);
  // Tailwind 4.3.5가 --text-*--letter-spacing을 text-page-title 규칙에 낸다.
  assert.match(ruleOf("text-page-title"), /letter-spacing: var\(--tw-tracking, var\(--ls-page-title\)\)/);
  // h1은 클래스 없이 쓰이므로 기본 규칙에도 건다.
  assert.match(globals, /h1\s*\{[^}]*letter-spacing: var\(--ls-page-title\);/);
});

test("글자 굵기는 400과 500뿐이고 최소 글자 크기는 13px이다", () => {
  for (const [name, value] of Object.entries(scaleTokens)) {
    if (name.startsWith("--fw-")) assert.match(value, /^(?:400|500)$/, name);
    if (name.startsWith("--fs-")) assert.ok(Number.parseInt(value, 10) >= 13, name);
  }
  const styles = {
    "page-title": ["24px", "32px", "400"], "section-title": ["18px", "26px", "500"], "panel-title": ["16px", "24px", "500"],
    body: ["14px", "22px", "400"], "body-strong": ["14px", "22px", "500"], label: ["13px", "18px", "500"],
    caption: ["13px", "18px", "400"], button: ["14px", "20px", "500"], num: ["14px", "20px", "400"],
    "num-key": ["16px", "22px", "500"], "num-lg": ["20px", "28px", "500"], mono: ["13px", "20px", "400"],
    "mono-sm": ["13px", "18px", "400"], "mono-title": ["22px", "32px", "400"],
  };
  assert.deepEqual(sorted(textStyles), sorted(Object.keys(styles)));
  for (const [name, [size, line, weight]] of Object.entries(styles)) {
    assert.deepEqual([scaleTokens[`--fs-${name}`], scaleTokens[`--lh-${name}`], scaleTokens[`--fw-${name}`]], [size, line, weight], name);
  }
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
  assert.deepEqual(radii, ["xs", "sm", "md", "lg", "btn"]);
  const pixels = { xs: "6px", sm: "8px", md: "12px", lg: "20px", full: "9999px", btn: "9999px" };
  for (const [name, value] of Object.entries(pixels)) assert.equal(scaleTokens[`--radius-${name}`], value, name);
  for (const name of radii) assert.equal(theme[`--radius-${name}`], `var(--radius-${name})`);
  assert.deepEqual(sorted(tokenNames.radius), sorted(radii));

  const shadows = Object.keys(semantic).filter((name) => name.startsWith("--shadow-"));
  assert.deepEqual(shadows, ["--shadow-popover", "--shadow-overlay"]);
  for (const name of shadows) assert.equal(theme[name], `var(${name})`);
  assert.deepEqual(sorted(tokenNames.shadow), ["overlay", "popover"]);

  for (const name of ["--font-sans", "--font-mono", "--ease-enter", "--ease-move"]) {
    assert.equal(theme[name], `var(${name})`);
  }
  // IBM Plex Mono의 리거처를 끈다. font-mono 하나로 식별자 서체 규칙이 모두 적용된다.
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
  const widths = { dialog: "--dialog-width", panel: "--panel-width", "panel-narrow": "--panel-width-narrow", form: "--form-width", items: "--items-max" };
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
  assert.equal(cn("max-w-full", "max-w-form"), "max-w-form");
});

test("반복 애니메이션은 스피너와 스켈레톤 두 가지만 있다", () => {
  const animations = Object.keys(theme).filter((name) => name.startsWith("--animate-") && !name.endsWith("*"));
  assert.deepEqual(sorted(animations), ["--animate-pulse", "--animate-spin"]);
  // DESIGN Motion: 스피너는 한 바퀴 loop-spin(800ms) linear, 스켈레톤 맥박은 loop-pulse(1600ms) 주기 ease-move.
  assert.equal(theme["--animate-spin"], "spin var(--loop-spin) linear infinite");
  assert.equal(theme["--animate-pulse"], "pulse var(--loop-pulse) var(--ease-move) infinite");
  const css = compiler.build(["motion-safe:animate-spin", "motion-safe:animate-pulse"]);
  assert.match(css, /@keyframes spin\s*\{/);
  assert.match(css, /@keyframes pulse\s*\{/);
  assert.match(ruleOf("motion-safe:animate-spin"), /animation: spin var\(--loop-spin\) linear infinite/);
  assert.match(ruleOf("motion-safe:animate-pulse"), /animation: pulse var\(--loop-pulse\) var\(--ease-move\) infinite/);
  // pulse의 keyframes는 Tailwind 기본(투명도 0.5)을 덮어써 opacity-pulse-min 토큰을 읽는다.
  // Tailwind는 기본 pulse를 먼저 내고 덮어쓴 것을 뒤에 낸다. 같은 이름의 @keyframes는 뒤의 것이 이기므로 마지막 것을 본다.
  const pulses = [...css.matchAll(/@keyframes pulse\s*\{\s*50%\s*\{\s*opacity: ([^;]+);/g)].map(([, value]) => value);
  assert.equal(pulses.at(-1), "var(--opacity-pulse-min)");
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
  assert.equal(semantic["--focus-ring"], "var(--sky-500)");
});

test("focus-ring-inset은 focus-ring과 같은 2px 불투명 outline을 안쪽으로 그린다(목록 행이 잘리지 않게)", () => {
  const [inset] = atRules(globals, "utility").filter(({ name }) => name === "focus-ring-inset");
  assert.ok(inset, "focus-ring-inset 유틸리티가 없다");
  assert.equal(
    squash(inset.body),
    "outline: var(--focus-width) solid var(--focus-ring); outline-offset: calc(var(--focus-width) * -1);",
  );
});

test("bottom-bar는 768px 미만에서만 화면 아래에 붙고, 위 경계는 border-panel이며, 안쪽 아래 여백에 안전 영역을 더한다", () => {
  const [bar] = atRules(globals, "utility").filter(({ name }) => name === "bottom-bar");
  assert.ok(bar, "bottom-bar 유틸리티가 없다");
  const body = squash(bar.body);
  assert.match(body, /^@media \(max-width: 767px\) \{/);
  for (const part of [
    "position: fixed;",
    "inset-inline: 0;",
    "bottom: 0;",
    "z-index: var(--z-nav);",
    "padding: var(--space-3) var(--space-4) calc(var(--space-3) + env(safe-area-inset-bottom, 0px));",
    "background: var(--bg-surface-1);",
    "border-top: 1px solid var(--border-panel);",
  ]) assert.ok(body.includes(part), part);
  // 막대가 있는 화면(data-bottom-bar)은 토스트의 기준 높이를 정하고 본문 아래에 막대만큼 여백을 둔다. 768px 이상에는 영향이 없다.
  const page = squash(globals);
  assert.match(page, /@media \(max-width: 767px\) \{ :root:has\(\[data-bottom-bar\]\) \{ --bottom-bar-height: calc\(var\(--space-3\) \* 2 \+ var\(--touch-target\) \+ env\(safe-area-inset-bottom, 0px\)\);/);
  assert.match(page, /:root:has\(\[data-bottom-bar\]\) main \{ padding-bottom: calc\(var\(--space-1\) \* 24 \+ env\(safe-area-inset-bottom, 0px\)\);/);
});

test("border-invalid는 오류 입력 테두리를 danger-text로 칠한다", () => {
  // 사용자 결정(D76): 오류 입력의 테두리는 danger-text다. border-danger-text는 역할 검사가 막으므로 이름을 따로 둔다.
  const [invalid] = atRules(globals, "utility").filter(({ name }) => name === "border-invalid");
  assert.ok(invalid, "border-invalid 유틸리티가 없다");
  assert.equal(squash(invalid.body), "border-color: var(--danger-text);");
  assert.equal(semantic["--danger-text"], "var(--red-400)");
  assert.match(ruleOf("aria-invalid:border-invalid"), /border-color: var\(--danger-text\)/);
});

test("press-motion은 모든 포인터에서 색만 전환하고, 정밀 포인터와 no-preference에서만 shift-btn과 scale-btn-press로 움직인다", () => {
  const [pressMotion] = atRules(globals, "utility").filter(({ name }) => name === "press-motion");
  assert.ok(pressMotion, "press-motion 유틸리티가 없다");
  const body = squash(pressMotion.body);
  assert.ok(body.includes("@media (hover: hover) and (pointer: fine)"));
  assert.ok(body.includes("@media (prefers-reduced-motion: no-preference)"));
  assert.ok(body.includes("var(--shift-btn)"));
  assert.ok(body.includes("var(--scale-btn-press)"));
  const css = squash(compiler.build(["press-motion"]));
  const colors = "color, background-color, border-color, text-decoration-color, fill, stroke";
  // 조건 밖(터치 포함): 색 전환만 있고 transform은 목록에 없다. 시간은 dur-hover라 reduced-motion에서는 0ms다.
  const base = `.press-motion { transition-property: ${colors}; transition-duration: var(--tw-duration, var(--dur-hover)); transition-timing-function: var(--ease-enter);`;
  assert.ok(css.includes(base), "조건 밖에 색 전환이 있어야 한다");
  const opening = `${base} @media (hover: hover) and (pointer: fine) { @media (prefers-reduced-motion: no-preference) { transition-property: ${colors}, transform;`;
  assert.ok(css.includes(opening), "transform은 두 조건 안에서만 전환 목록에 더해진다");
  // transform을 바꾸는 규칙은 두 조건 안에만 있다.
  const compiled = css.slice(css.indexOf(".press-motion"));
  assert.equal(compiled.indexOf("transform: translateY"), compiled.indexOf(opening) + compiled.slice(compiled.indexOf(opening)).indexOf("transform: translateY"));
  assert.ok(compiled.indexOf("transform: translateY") > compiled.indexOf(opening));
  assert.match(compiled, /:hover[^{]*\{ transform: translateY\(calc\(var\(--shift-btn\) \* -1\)\);/);
  assert.match(compiled, /:active[^{]*\{ transform: translateY\(var\(--shift-btn\)\) scale\(var\(--scale-btn-press\)\);/);
  // 이름이 motion-으로 시작하면 진입·퇴장 모션 검사와 섞인다.
  assert.equal(pressMotion.name.startsWith("motion-"), false);
  // 시간은 hover가 dur-hover, 누름이 dur-press, 곡선은 ease-enter.
  assert.ok(body.includes("var(--dur-hover)"));
  assert.ok(body.includes("transition-duration: var(--dur-press)"));
  assert.ok(body.includes("transition-timing-function: var(--ease-enter)"));
});

test("page-enter는 이동 없이 투명도만 dur-control, ease-enter로 들어오고 퇴장과 transition이 없다", () => {
  const [pageEnter] = atRules(globals, "utility").filter(({ name }) => name === "page-enter");
  assert.ok(pageEnter, "page-enter 유틸리티가 없다");
  // 이름이 motion-으로 시작하면 진입·퇴장 모션 검사(motion-* 여섯 개)와 섞인다.
  assert.equal(pageEnter.name.startsWith("motion-"), false);
  const declared = [...pageEnter.body.matchAll(/([\w-]+)\s*:\s*([^;]+);/g)].map(([, property, value]) => [property, value.trim()]);
  assert.deepEqual(declared, [["animation", "motion-enter var(--dur-control) var(--ease-enter)"]]);
  assert.doesNotMatch(pageEnter.body, /transition|--motion-[xy]|motion-exit|forwards/);
  // motion-enter의 transform은 위치 변수가 없으면 translate(0, 0)이다. page-enter는 변수를 정하지 않는다.
  const enter = atRules(globals, "keyframes").find(({ name }) => name === "motion-enter").body;
  assert.match(squash(enter), /transform: translate\(var\(--motion-x, 0\), var\(--motion-y, 0\)\)/);
  assert.equal(properties["--motion-x"].inherits, "false");
  const css = squash(compiler.build(["page-enter"]));
  assert.match(css, /\.page-enter \{ animation: motion-enter var\(--dur-control\) var\(--ease-enter\); \}/);
});

test("motion-shake는 가로 이동만 0, -4, 4, -3, 3, 0으로 dur-overlay(300ms) 한 번 흔들고 reduced-motion에서는 없다", () => {
  const [shake] = atRules(globals, "utility").filter(({ name }) => name === "motion-shake");
  assert.ok(shake, "motion-shake 유틸리티가 없다");
  assert.equal(scaleTokens["--shift-shake"], "4px");
  assert.equal(scaleTokens["--dur-overlay"], "300ms");
  // 숫자를 직접 쓰지 않는다. 거리는 shift-shake, 시간은 dur-overlay, 곡선은 ease-move다.
  assert.doesNotMatch(shake.body, /\d+px|\d+ms/);
  assert.match(squash(shake.body), /@media \(prefers-reduced-motion: no-preference\) \{ animation: motion-shake var\(--dur-overlay\) var\(--ease-move\); \}/);
  assert.doesNotMatch(shake.body, /infinite|forwards|opacity|scale|rotate/);
  // 단계: 0%, 20%, 40%, 60%, 80%, 100%가 0, -1, 1, -0.75, 0.75, 0배의 shift-shake다.
  const frames = squash(atRules(globals, "keyframes").find(({ name }) => name === "motion-shake").body);
  assert.match(frames, /^0%, 100% \{ transform: translateX\(0\); \}/);
  assert.match(frames, /20% \{ transform: translateX\(calc\(var\(--shift-shake\) \* -1\)\); \}/);
  assert.match(frames, /40% \{ transform: translateX\(var\(--shift-shake\)\); \}/);
  assert.match(frames, /60% \{ transform: translateX\(calc\(var\(--shift-shake\) \* -0\.75\)\); \}/);
  assert.match(frames, /80% \{ transform: translateX\(calc\(var\(--shift-shake\) \* 0\.75\)\); \}/);
  // 컴파일하면 클래스가 CSS를 만들고, reduced-motion이 아닐 때만 건다.
  const css = squash(compiler.build(["motion-shake"]));
  assert.match(css, /@media \(prefers-reduced-motion: no-preference\) \{ \.motion-shake \{ animation: motion-shake var\(--dur-overlay\) var\(--ease-move\); \} \}/);
});

test("세그먼트 알약은 등록한 길이 속성이 dur-control, ease-move로 옮겨 가고 칸의 ink 층을 알약 모양으로 자른다", () => {
  // 알약의 자리 속성은 길이로 등록해야 transition이 된다. 칸이 clip-path에서 읽으므로 상속한다.
  for (const name of ["--seg-x", "--seg-w"]) {
    assert.deepEqual(properties[name], { syntax: '"<length>"', inherits: "true", "initial-value": "0px" }, name);
  }
  const rule = (name) => squash(atRules(globals, "utility").find((utility) => utility.name === name).body);
  const track = rule("segment-track");
  assert.ok(track.includes("transition-property: --seg-x, --seg-w;"));
  assert.ok(track.includes("transition-duration: var(--dur-control);"));
  assert.ok(track.includes("transition-timing-function: var(--ease-move);"));
  assert.ok(track.includes("padding: 2px; gap: 2px;"));
  // 처음 그릴 때와 크기가 바뀔 때는 data-instant로 즉시 놓는다.
  assert.ok(track.includes('&[data-instant] { transition-property: none; }'));
  const ink = rule("segment-ink");
  assert.ok(ink.includes("clip-path: inset("));
  assert.ok(ink.includes("round var(--radius-btn)"));
  assert.ok(ink.includes("var(--seg-x)") && ink.includes("var(--seg-w)") && ink.includes("var(--item-x, 0px)"));
  // Windows 고대비: 선택된 칸은 시스템 색으로 구분된다(open-items 16).
  assert.match(ink, /@media \(forced-colors: active\) \{ forced-color-adjust: none; background-color: Highlight; color: HighlightText; \}/);
  // 이름이 motion-으로 시작하지 않는다(진입·퇴장 모션 검사와 섞이지 않는다).
  assert.ok(!"segment-track".startsWith("motion-") && !"segment-ink".startsWith("motion-"));
  const css = squash(compiler.build(["segment-track", "segment-ink"]));
  assert.match(css, /\.segment-track \{[^}]*transition-property: --seg-x, --seg-w;/);
  assert.match(css, /\.segment-ink \{ clip-path: inset\(/);
  // 알약을 옮기는 transition은 scale과 transform을 쓰지 않는다. 움직이는 것은 알약 자리 하나다.
  assert.doesNotMatch(track + ink, /scale|transform/);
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
    // motion-shake는 진입·퇴장이 아니라 한 번 흔드는 모션이다. 아래 별도 시험이 본다.
    if (name === "motion-shake") continue;
    const animations = [...body.matchAll(/animation:\s*([^;]+);/g)].map(([, value]) => value);
    assert.equal(animations.length, 2, `${name}: 진입과 퇴장`);
    // 진입은 닫힘이 아닌 모든 상태(open, delayed-open, instant-open)에, 퇴장은 닫힘 상태에 건다.
    // DESIGN Motion: 진입 dur-overlay(popover와 toast는 dur-control), 퇴장 dur-control. 퇴장은 forwards로 끝 상태에 머문다.
    // forwards가 없으면 Radix가 요소를 내리기 전에 한 번 다시 보인다.
    const enter = body.match(/&:not\(\[data-state="closed"\]\)\s*\{\s*animation:\s*([^;]+);/)?.[1];
    const exit = body.match(/&\[data-state="closed"\]\s*\{\s*animation:\s*([^;]+);/)?.[1];
    assert.equal(enter, `motion-enter var(--dur-${["motion-popover", "motion-toast"].includes(name) ? "control" : "overlay"}) var(--ease-enter)`, name);
    assert.equal(exit, "motion-exit var(--dur-control) var(--ease-enter) forwards", name);
    // Radix Presence는 animationend를 기다린다. transition으로 만들면 퇴장이 잘린다.
    assert.doesNotMatch(body, /transition/, name);
    // 이동 거리는 shift-dialog, shift-popover 토큰이 정한다. 숫자를 직접 쓰지 않는다.
    assert.doesNotMatch(body, /\d+px/, name);
  }
  const shifts = (name) => atRules(globals, "utility").find((rule) => rule.name === name).body;
  assert.match(shifts("motion-dialog"), /--motion-y: var\(--shift-dialog\)/);
  // 토스트는 대화상자와 같은 shift-dialog(8px)다(SB-05-6).
  assert.match(shifts("motion-toast"), /--motion-y: var\(--shift-dialog\)/);
  assert.equal([...shifts("motion-popover").matchAll(/var\(--shift-popover\)/g)].length, 4);
  const keyframes = atRules(globals, "keyframes");
  assert.deepEqual(sorted(keyframes.map(({ name }) => name)), ["motion-enter", "motion-exit", "motion-shake", "pulse", "row-mark-fade"]);
  for (const { name, body } of keyframes) {
    const properties = [...body.matchAll(/([\w-]+)\s*:\s*([^;]+);/g)].map(([, property, value]) => [property, value]);
    // pulse는 Tailwind 기본을 덮어쓴 맥박이다. 투명도만 바꾼다.
    if (name === "pulse") {
      assert.deepEqual(properties, [["opacity", "var(--opacity-pulse-min)"]], name);
      continue;
    }
    // row-mark-fade: 방금 바뀐 행의 틴트. 등록한 색 속성 하나만 보간하고 숫자나 위치는 건드리지 않는다.
    if (name === "row-mark-fade") {
      assert.deepEqual(properties, [["--row-mark", "var(--success-bg)"], ["--row-mark", "transparent"]], name);
      continue;
    }
    // motion-shake: 가로 이동만. 각 단계가 transform 하나다(별도 시험이 값을 본다).
    if (name === "motion-shake") {
      assert.ok(properties.every(([property]) => property === "transform"), name);
      continue;
    }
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
  assert.doesNotMatch(globals, /var\(--(gray|lavender|night|fog|sky|green|cyan|amber|red|white|black)\b/);
});

test("disabled·제출 중·오류 모양은 hover·active·포커스 모양보다 뒤에 와서 이긴다", () => {
  // 변형 클래스는 구체성이 같아 CSS에서 뒤에 오는 규칙이 이긴다. Button과 Input은 Tailwind가 변형을
  // hover → focus-visible → active → disabled → aria-* 순서로 내는 것에 기대어, disabled 버튼이
  // hover 색을 받지 않게 한다(옛 .button 규칙에서 실제로 났던 버그다).
  const order = [
    "hover:bg-accent-hover", "focus-visible:border-control-hover", "active:bg-accent-active",
    "disabled:bg-surface-2", "aria-busy:bg-accent-active", "aria-invalid:border-invalid",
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
// SVG의 칠(fill)과 선(stroke)도 같은 토큰을 쓴다(그래프, 1.0 대시보드): 글자 색 토큰은 SVG 글자의 fill, 면 토큰은 점 둘레의 stroke에 쓸 수 있고,
// 그래프 계열 색(chart-1, chart-2)은 칠하는 모든 곳에 쓴다(text-chart-1은 stroke="currentColor"로 선이 읽는 색이다).
const allowedPrefixes = {
  text: ["text", "caret", "decoration", "fill"],
  bg: ["bg", "stroke"],
  border: ["border", "divide", "outline", "stroke"],
  chart: ["bg", "fill", "stroke", "text"],
};
const shadcnNames = [
  "background", "foreground", "card", "card-foreground", "popover", "popover-foreground", "primary",
  "primary-foreground", "secondary", "secondary-foreground", "muted-foreground", "accent-foreground",
  "destructive", "destructive-foreground", "input", "ring", "border", "sidebar[\\w-]*",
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
  // v2의 굵기는 400과 500뿐이다. 그 밖의 굵기는 가변 서체가 그대로 그려 규칙이 깨진다.
  ["400, 500 밖의 글자 굵기", `${start}font-(?:thin|extralight|light|semibold|bold|extrabold|black)${end}`],
  // v2의 간격은 1, 2, 3, 4, 6, 8, 12, 16(4px 단위)이다. 5, 7, 9, 10, 11, 13, 14, 15와 소수(3.5 등)는 막는다.
  // 접두는 p*, m*, gap*, space-*만 본다. min-h-9, w-11 같은 크기는 대상이 아니다.
  ["간격 토큰 밖의 패딩·마진·간격", `${start}-?(?:p[xytblrse]?|m[xytblrse]?|gap(?:-[xy])?|space-[xy])-(?:5|7|9|1[01345]|\\d+\\.\\d+)${end}`],
  ["숫자 duration·delay", `${start}(?:duration|delay)-[\\d\\[(]`],
  ["토큰에 없는 easing", `${start}ease-(?:(?:in|out|in-out|linear)${end}|[\\[(])`],
  [
    "색 값 직접 쓰기",
    `#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3,4})${end}|${start}(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color-mix)\\(|\\(--(?:gray|lavender|night|fog|sky|green|cyan|amber|red|white|black)\\b`,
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
    "bg-[#5ab9fc]": 2,
    "bg-[var(--night-900)]": 2,
    "bg-(--night-900)": 2,
    "bg-(--gray-900)": 2,
    "bg-[rgb(0,0,0)] bg-[oklch(0.5_0.1_250)] bg-[red] bg-[color:#fff]": 7,
    "#162624": 1,
    "text-[13px] border-[3px]": 2,
    "text-lg leading-none font-semibold tracking-tight": 3,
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
    "font-semibold font-bold font-light font-black": 4,
    "bg-inverse text-on-inverse": 0,
    "text-inverse": 1,
    "bg-on-inverse": 1,
    // 간격: 5, 7, 9, 10, 11, 13, 14, 15 단위와 소수(3.5)는 p*, m*, gap*, space-* 접두에서만 막는다.
    "p-5 px-3.5 gap-10 -mt-7 space-y-9": 5,
    "hover:py-11 gap-x-2.5 ms-13 pe-14 mb-15 pl-0.5": 6,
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
    "text-caption font-medium font-normal outline-offset-2 shadow-none",
    "bg-surface-4 bg-inverse text-on-inverse rounded-btn max-w-form duration-hover press-motion text-mono-title",
    // 간격 토큰(1, 2, 3, 4, 6, 8, 12, 16)과 크기 클래스는 막지 않는다.
    "min-h-9 w-11 h-5.5 size-10 p-4 gap-3 px-6 py-12 mt-16 -mx-2 gap-x-8 space-y-1 p-0 pb-px",
    "max-w-5xl top-1.5 inset-x-0.5 basis-14 text-body-strong",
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
      // playwright-report와 test-results는 E2E가 만드는 산출물이다(.gitignore 대상이라 Tailwind도 읽지 않는다).
      if (["node_modules", ".next", "tests", "playwright-report", "test-results"].includes(entry.name)) continue;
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
    "bg-surface-4", "bg-inverse", "text-on-inverse", "rounded-btn", "max-w-form", "duration-hover", "press-motion",
    "text-mono-title", "rounded-xs", "rounded-md", "rounded-t-lg", "shadow-popover", "shadow-overlay", "z-dialog", "z-sticky",
    "focus-visible:focus-ring", "border-invalid", "motion-dialog", "motion-scrim", "motion-drawer-left", "motion-drawer-right",
    "motion-sheet", "motion-popover", "duration-press", "duration-control", "duration-overlay", "ease-enter", "ease-move",
    "transition-colors", "motion-safe:animate-spin", "motion-safe:animate-pulse", "placeholder:text-subtle", "bg-scrim",
    "page-enter", "segment-track", "segment-ink", "shell-nav", "shell-rail", "shell-topbar", "current-mark", "toast-viewport",
    "motion-toast", "w-60", "w-16", "w-70", "max-w-(--content-max)", "pointer-coarse:min-h-11", "group-open:rotate-90",
    "font-sans", "font-mono", "font-medium", "num", "p-4",
  ];
  for (const name of names) assert.notEqual(ruleOf(name), "", name);
  // 유틸리티는 tokens.css의 변수를 직접 읽는다.
  assert.match(ruleOf("text-strong"), /color: var\(--text-strong\)/);
  assert.match(ruleOf("p-4"), /padding: calc\(var\(--space-1\) \* 4\)/);
  assert.match(ruleOf("bg-surface-4"), /background-color: var\(--bg-surface-4\)/);
  assert.match(ruleOf("text-on-inverse"), /color: var\(--text-on-inverse\)/);
  assert.match(ruleOf("rounded-btn"), /border-radius: var\(--radius-btn\)/);
  assert.match(ruleOf("duration-hover"), /transition-duration: var\(--dur-hover\)/);
  assert.match(ruleOf("text-mono-title"), /font-size: var\(--fs-mono-title\)/);
});

test("앱 셸 유틸리티: 폭마다 보이는 내비가 하나이고 이력 패널이 열리면 레일로 접힌다", () => {
  const nav = squash(compiler.build(["shell-nav"]));
  assert.match(nav, /display: none/);
  assert.match(nav, /@media \(min-width: 1024px\)/);
  assert.match(nav, /\[data-shell\]:has\(\[data-history-open\]\)/);
  const rail = squash(compiler.build(["shell-rail"]));
  assert.match(rail, /@media \(min-width: 768px\) and \(max-width: 1023px\)/);
  assert.match(rail, /\[data-shell\]:has\(\[data-history-open\]\)/);
  const top = squash(compiler.build(["shell-topbar"]));
  assert.match(top, /display: flex/);
  assert.match(top, /@media \(min-width: 768px\)/);
  // 폭 토큰이 셸의 폭이다.
  assert.match(ruleOf("w-60"), /width: calc\(var\(--space-1\) \* 60\)/);
  assert.match(tokens, /--nav-width: 240px/);
  assert.match(tokens, /--rail-width: 64px/);
  assert.match(tokens, /--nav-drawer-width: 280px/);
});

test("앱 셸 유틸리티: 토스트 자리는 하단 막대를 피해 가운데에 놓이고 현재 항목은 forced-colors에서 윤곽이 남는다", () => {
  const viewport = squash(compiler.build(["toast-viewport"]));
  assert.match(viewport, /z-index: var\(--z-toast\)/);
  assert.match(viewport, /pointer-events: none/);
  assert.match(viewport, /--bottom-bar-height/);
  assert.match(squash(compiler.build(["current-mark"])), /forced-colors: active.*Highlight/);
  const toast = squash(compiler.build(["motion-toast"]));
  assert.match(toast, /--motion-y: var\(--shift-dialog\)/);
  assert.match(toast, /animation: motion-enter var\(--dur-control\)/);
  assert.match(toast, /animation: motion-exit var\(--dur-control\)/);
});

test("토스트 자리는 본문 열의 가운데다: 내비게이션이나 레일 오른쪽에서 시작하고 폭은 본문과 같다", () => {
  const css = squash(compiler.build(["toast-viewport"]));
  // 뷰포트 전체(inset-inline: 0)가 아니라 내비게이션 폭만큼 안쪽에서 시작한다.
  assert.doesNotMatch(css, /inset-inline: 0/);
  assert.match(css, /--toast-inset: 0px;/);
  assert.match(css, /inset-inline-start: var\(--toast-inset\)/);
  // 본문(main)의 폭: 남는 폭과 content-max 중 작은 쪽. 가운데 정렬은 이 폭 안에서다.
  assert.match(css, /width: min\(calc\(100% - var\(--toast-inset\)\), var\(--content-max\)\)/);
  assert.match(css, /justify-content: center/);
  // 768px 미만: 내비게이션 열이 없다(0px). 768px 이상 레일, 1024px 이상 내비게이션.
  assert.match(css, /@media \(min-width: 768px\) \{ bottom: var\(--space-6\); --toast-inset: var\(--rail-width\); \}/);
  assert.match(css, /@media \(min-width: 1024px\) \{ --toast-inset: var\(--nav-width\); \}/);
  // 1024~1279px에서 이력 패널이 열려 내비게이션이 레일로 접히면 자리도 레일 기준이다(shell-nav와 같은 조건).
  assert.match(
    css,
    /@media \(min-width: 1024px\) and \(max-width: 1279px\) \{ :root:has\(\[data-shell\] \[data-history-open\]\) & \{ --toast-inset: var\(--rail-width\); \} \}/,
  );
  // 높이는 그대로다: 하단 막대 위 16px, 768px 이상은 아래에서 24px.
  assert.match(css, /bottom: calc\(var\(--bottom-bar-height, env\(safe-area-inset-bottom, 0px\)\) \+ var\(--space-4\)\)/);
  // 레일과 내비게이션의 폭 값이 토큰이다.
  assert.match(tokens, /--nav-width: 240px/);
  assert.match(tokens, /--rail-width: 64px/);
  assert.match(tokens, /--content-max: 1440px/);
});

test("방금 바뀐 행 표시(row-mark): success-bg 틴트가 fade-row-mark 동안 ease-move로 한 번 빠진다", () => {
  const css = squash(compiler.build(["row-mark"]));
  const rule = squash(ruleOf("row-mark"));
  // 틴트는 배경색이 아니라 배경 이미지 층이라 hover와 선택의 면이 그대로 남는다.
  assert.match(css, /background-image: linear-gradient\(var\(--row-mark\), var\(--row-mark\)\)/);
  assert.doesNotMatch(rule, /background-color/);
  assert.match(css, /animation: row-mark-fade var\(--fade-row-mark\) var\(--ease-move\) both/);
  assert.doesNotMatch(rule, /infinite/);
  // 색으로 등록해야 keyframes가 보간한다. 틴트의 색은 success-bg이고 끝은 투명이다.
  assert.match(css, /@property --row-mark \{ syntax: "<color>"; inherits: false; initial-value: transparent; \}/);
  assert.match(css, /@keyframes row-mark-fade \{ from \{ --row-mark: var\(--success-bg\); \} to \{ --row-mark: transparent; \} \}/);
  // 다른 상태가 틴트보다 먼저 보인다: hover, 선택, 미확정·오류 행.
  assert.match(css, /&:hover, &\[aria-selected="true"\], &\[data-row-state\] \{ background-image: none; \}/);
  // reduced-motion: 같은 시간 그대로 있다가 한 번에 사라진다.
  assert.match(css, /@media \(prefers-reduced-motion: reduce\) \{ animation-timing-function: steps\(1, end\); \}/);
  // 시간 토큰은 reduced-motion에서도 1600ms다(dur 넷만 0ms가 된다).
  assert.match(tokens, /--fade-row-mark: 1600ms/);
  assert.doesNotMatch(squash(tokens.slice(tokens.indexOf("prefers-reduced-motion"))), /--fade-row-mark/);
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
  assert.equal(cn("bg-surface-3", "bg-surface-4"), "bg-surface-4");
  assert.equal(cn("bg-surface-4", "bg-inverse"), "bg-inverse");
  assert.equal(cn("text-strong", "text-on-inverse"), "text-on-inverse");
  assert.equal(cn("text-strong", "text-mono-title"), "text-strong text-mono-title");
  assert.equal(cn("rounded-md", "rounded-btn"), "rounded-btn");
  assert.equal(cn("duration-press", "duration-hover"), "duration-hover");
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

test("체크박스(checkbox-box): 막힌 상자도 선택과 일부 선택이 보인다(면 text-disabled, 표시 bg-canvas), 고대비에서는 GrayText다", () => {
  const css = squash(compiler.build(["checkbox-box"]));
  // 막힘의 면(bg-canvas)이 선택의 면을 덮으면 bg-canvas 표시가 사라진다: 선택과 막힘이 겹친 상태를 따로 정한다.
  assert.match(css, /:checked:disabled, [^{}]*:indeterminate:disabled \{ background: var\(--text-disabled\); border-color: var\(--text-disabled\); \}/);
  assert.match(css, /:checked::after \{[^}]*border-left: 2px solid var\(--bg-canvas\)/);
  assert.match(css, /:indeterminate::after \{[^}]*background: var\(--bg-canvas\)/);
  // 겹친 상태의 규칙은 막힘의 규칙보다 뒤에 있어 이긴다. 새 색 값은 없다.
  assert.ok(css.indexOf(":checked:disabled") > css.indexOf(":disabled {"));
  assert.match(css, /@media \(forced-colors: active\) \{[^]*:checked:disabled, [^{}]*:indeterminate:disabled \{ background: GrayText; border-color: GrayText; \}/);
  const own = css.slice(css.indexOf(":checked:disabled"), css.indexOf("@media (forced-colors"));
  assert.doesNotMatch(own, /#[0-9a-f]{3,8}|rgb\(|hsl\(|oklch\(/i);
});
