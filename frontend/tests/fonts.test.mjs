import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";

// Design/는 CI에 없으므로 frontend/app/fonts/만 본다. 값은 README.md의 표와 같다.
const fontsUrl = (name) => new URL(`../app/fonts/${name}`, import.meta.url);
const bytes = (name) => readFileSync(fontsUrl(name));
const sha256 = (buffer) => createHash("sha256").update(buffer).digest("hex");
const text = (path) => readFileSync(new URL(path, import.meta.url), "utf8").replace(/\r\n/g, "\n");

const fontFiles = {
  "FamiljenGrotesk-Variable.woff2": [33452, "69d24575708ae0eaf4aabe199987fd45a1afea40106e386f15dc508a9ad0dc9c"],
  "IBMPlexMono-Regular.woff2": [49248, "ba204497f16b6d334cee9d1e963a831b73e3a56e1d6300a8489d18df7214b350"],
  "IBMPlexMono-Medium.woff2": [50400, "33faf307fa6031fb4062276d7320a6d632de890cbb347576fd80cfa01077bc25"],
  "PretendardVariable.woff2": [2057688, "9599f12fd42fc0bce1cd50b47a0c022e108d7aa64dd0d1bb0ed44f3282d900b4"],
};

const licenseFiles = {
  "FamiljenGrotesk-OFL.txt": [4408, "9708dd560d1f8aa1f006461aa447a31fda7b9aff662d152837654a388e0eb2ee"],
  "IBMPlexMono-OFL.txt": [4456, "7e6b2818edbd8f6a01ae80641cc8f16a51080d08fb4e532be3a0b6f74adb07da"],
  "Pretendard-OFL.txt": [4816, "82e9c8a4b203261f10ddba1296422d64914ff3d4b7bd8a12896d03f0f088d70a"],
};

test("서체 파일 네 개가 있고 크기와 sha256이 받은 공식 파일과 같다", () => {
  for (const [name, [size, hash]] of Object.entries(fontFiles)) {
    assert.ok(existsSync(fontsUrl(name)), `${name} 없음`);
    const buffer = bytes(name);
    assert.equal(buffer.subarray(0, 4).toString("latin1"), "wOF2", `${name}이 woff2가 아니다`);
    assert.equal(buffer.length, size, `${name} 크기`);
    assert.equal(sha256(buffer), hash, `${name} sha256(공식 파일을 고쳤거나 줄 끝이 바뀌었다)`);
  }
});

test("라이선스 세 파일이 있고 OFL 1.1 문구를 담으며 받은 바이트 그대로다", () => {
  for (const [name, [size, hash]] of Object.entries(licenseFiles)) {
    assert.ok(existsSync(fontsUrl(name)), `${name} 없음`);
    const buffer = bytes(name);
    assert.ok(buffer.toString("utf8").includes("SIL OPEN FONT LICENSE Version 1.1"), `${name}에 OFL 1.1 문구가 없다`);
    assert.equal(buffer.length, size, `${name} 크기`);
    assert.equal(sha256(buffer), hash, `${name} sha256`);
  }
});

test("README.md가 모든 서체와 라이선스 파일의 이름과 sha256을 적는다", () => {
  const readme = text("../app/fonts/README.md");
  for (const [name, [, hash]] of [...Object.entries(fontFiles), ...Object.entries(licenseFiles)]) {
    assert.ok(readme.includes(`\`${name}\``), `README에 ${name}이 없다`);
    assert.ok(readme.includes(hash), `README에 ${name}의 sha256이 없다`);
  }
});

test("fonts.ts는 세 서체를 next/font/local로 싣고 Pretendard만 preload하지 않는다", () => {
  const source = text("../app/fonts.ts").replace(/\/\/.*$/gm, "");
  const calls = source.split("localFont(").slice(1);
  assert.equal(calls.length, 3);
  const call = (variable) => {
    const found = calls.find((body) => body.includes(`variable: "${variable}"`));
    assert.ok(found, `${variable} 호출이 없다`);
    return found;
  };
  assert.match(call("--font-familjen-grotesk"), /FamiljenGrotesk-Variable\.woff2/);
  assert.match(call("--font-familjen-grotesk"), /weight: "400 700"/);
  assert.match(call("--font-ibm-plex-mono"), /IBMPlexMono-Regular\.woff2[^}]*weight: "400"/);
  assert.match(call("--font-ibm-plex-mono"), /IBMPlexMono-Medium\.woff2[^}]*weight: "500"/);
  assert.match(call("--font-pretendard"), /PretendardVariable\.woff2/);
  assert.match(call("--font-pretendard"), /weight: "45 920"/);
  assert.match(call("--font-pretendard"), /preload: false/);
  assert.doesNotMatch(call("--font-familjen-grotesk"), /preload/);
  assert.doesNotMatch(call("--font-ibm-plex-mono"), /preload/);
  // Plex Mono는 비례폭 Arial 대체를 끼우지 않는다. 고정폭 대체는 --font-mono 스택이 맡는다.
  assert.match(call("--font-ibm-plex-mono"), /adjustFontFallback: false/);
  // src는 fonts.ts 기준 상대 경로이고 실제 파일을 가리킨다.
  for (const [, path] of source.matchAll(/"\.\/fonts\/([^"]+)"/g)) {
    assert.ok(existsSync(fontsUrl(path)), `${path} 없음`);
  }
});

test("layout.tsx가 세 서체의 variable 클래스를 <html>에 붙인다", () => {
  const layout = text("../app/layout.tsx");
  assert.match(layout, /from "\.\/fonts"/);
  for (const name of ["familjenGrotesk", "ibmPlexMono", "pretendard"]) {
    assert.ok(layout.includes(`${name}.variable`), `${name}.variable`);
  }
  assert.match(layout, /<html lang="ko" className=\{fontVariables\} data-theme=\{themeFromCookie\(stored\)\}>/);
});

test("tokens.css의 서체 스택이 layout이 만드는 세 CSS 변수를 읽는다", () => {
  const tokens = text("../app/tokens.css");
  const stack = (name) => {
    const match = tokens.match(new RegExp(`--${name}:\\s*([^;]+);`));
    assert.ok(match, `--${name}`);
    return match[1];
  };
  const fonts = text("../app/fonts.ts");
  const exposed = [...fonts.matchAll(/variable: "(--font-[a-z-]+)"/g)].map((m) => m[1]).sort();
  assert.deepEqual(exposed, ["--font-familjen-grotesk", "--font-ibm-plex-mono", "--font-pretendard"]);

  const sans = stack("font-sans");
  assert.ok(sans.startsWith('var(--font-familjen-grotesk, "Familjen Grotesk"), var(--font-pretendard, "Pretendard Variable")'));
  const mono = stack("font-mono");
  assert.ok(mono.startsWith('var(--font-ibm-plex-mono, "IBM Plex Mono"), var(--font-pretendard, "Pretendard Variable")'));
  for (const name of exposed) {
    assert.ok(sans.includes(`var(${name},`) || mono.includes(`var(${name},`), `${name}을 읽는 스택이 없다`);
  }
});
