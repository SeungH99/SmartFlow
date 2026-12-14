import { inflateRawSync } from "node:zlib";

// 내보내기 E2E가 받은 xlsx를 읽는다. 외부 라이브러리 없이 zip(중앙 디렉터리)을 직접 읽고 첫 시트의 셀 값을 행으로 돌려준다.
// 서버(openpyxl write-only)는 문자열을 inlineStr, 숫자를 <v>로 쓴다. 빈 칸은 null이다. 시트에 <f>(수식)가 있으면 던진다: 내보낸 파일에는 수식이 없어야 한다.

export type Cell = string | number | null;

function entries(zip: Buffer): Map<string, Buffer> {
  const end = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (end < 0) throw new Error("xlsx(zip)가 아닙니다");
  const count = zip.readUInt16LE(end + 10);
  let offset = zip.readUInt32LE(end + 16);
  const files = new Map<string, Buffer>();
  for (let index = 0; index < count; index++) {
    const method = zip.readUInt16LE(offset + 10);
    const compressedSize = zip.readUInt32LE(offset + 20);
    const nameLength = zip.readUInt16LE(offset + 28);
    const extraLength = zip.readUInt16LE(offset + 30);
    const commentLength = zip.readUInt16LE(offset + 32);
    const localOffset = zip.readUInt32LE(offset + 42);
    const name = zip.subarray(offset + 46, offset + 46 + nameLength).toString("utf8");
    const localName = zip.readUInt16LE(localOffset + 26);
    const localExtra = zip.readUInt16LE(localOffset + 28);
    const start = localOffset + 30 + localName + localExtra;
    const data = zip.subarray(start, start + compressedSize);
    files.set(name, method === 0 ? data : inflateRawSync(data));
    offset += 46 + nameLength + extraLength + commentLength;
  }
  return files;
}

function unescapeXml(text: string): string {
  return text
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex: string) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, digits: string) => String.fromCodePoint(Number(digits)))
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

function columnIndex(reference: string): number {
  const letters = /^[A-Z]+/.exec(reference)![0];
  return [...letters].reduce((total, letter) => total * 26 + letter.charCodeAt(0) - 64, 0) - 1;
}

export function readXlsxRows(content: Buffer): Cell[][] {
  const files = entries(content);
  const sheetName = [...files.keys()].find((name) => /^xl\/worksheets\/sheet\d+\.xml$/.test(name));
  if (!sheetName) throw new Error("시트가 없습니다");
  const xml = files.get(sheetName)!.toString("utf8");
  if (/<f[ >]/.test(xml)) throw new Error("내보낸 파일에 수식(<f>)이 있습니다");
  const shared = files.has("xl/sharedStrings.xml")
    ? [...files.get("xl/sharedStrings.xml")!.toString("utf8").matchAll(/<si>(.*?)<\/si>/gs)].map((match) =>
        unescapeXml([...match[1].matchAll(/<t[^>]*>(.*?)<\/t>/gs)].map((part) => part[1]).join("")),
      )
    : [];
  const rows: Cell[][] = [];
  for (const row of xml.matchAll(/<row\b[^>]*>(.*?)<\/row>/gs)) {
    const cells: Cell[] = [];
    for (const cell of row[1].matchAll(/<c\b([^>]*?)(?:\/>|>(.*?)<\/c>)/gs)) {
      const reference = /\br="([A-Z]+\d+)"/.exec(cell[1])?.[1];
      const type = /\bt="(\w+)"/.exec(cell[1])?.[1];
      const body = cell[2] ?? "";
      let value: Cell = null;
      if (type === "inlineStr") value = unescapeXml([...body.matchAll(/<t[^>]*>(.*?)<\/t>/gs)].map((part) => part[1]).join(""));
      else if (type === "s") value = shared[Number(/<v>(\d+)<\/v>/.exec(body)![1])];
      else if (/<v>/.test(body)) value = Number(/<v>(.*?)<\/v>/.exec(body)![1]);
      const index = reference ? columnIndex(reference) : cells.length;
      while (cells.length < index) cells.push(null);
      cells[index] = value;
    }
    rows.push(cells);
  }
  return rows;
}
