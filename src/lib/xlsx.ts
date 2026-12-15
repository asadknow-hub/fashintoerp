import { inflateRawSync } from "node:zlib";

// Reads the first sheet of an Excel file (.xlsx) into rows of text.
//
// An .xlsx is a zip of XML files: the sheet holds the cells, and most text
// sits in a shared list the cells point into. Only what is needed to read a
// plain table is done here: no formulas, styles or dates (a date comes out
// as Excel's day number; see excelDay). Nothing is trusted about the file:
// sizes are capped, and anything that does not look right is refused.

const MAX_FILES = 200;
const MAX_UNPACKED = 40 * 1024 * 1024;

// The files inside a zip, by name.
function unzip(bytes: Uint8Array) {
  const data = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // The list of files is at the end, after this mark.
  let end = -1;
  for (let at = data.length - 22; at >= Math.max(0, data.length - 66_000); at--) {
    if (data.readUInt32LE(at) === 0x06054b50) {
      end = at;
      break;
    }
  }
  if (end < 0) throw new Error("not a zip");
  const count = data.readUInt16LE(end + 10);
  let at = data.readUInt32LE(end + 16);
  if (count > MAX_FILES) throw new Error("too many files");
  const packedFiles = new Map<string, { method: number; packed: Buffer }>();
  let unpacked = 0;
  for (let index = 0; index < count; index++) {
    if (at < 0 || at + 46 > data.length) throw new Error("bad zip");
    if (data.readUInt32LE(at) !== 0x02014b50) throw new Error("bad zip");
    const method = data.readUInt16LE(at + 10);
    const packedSize = data.readUInt32LE(at + 20);
    const size = data.readUInt32LE(at + 24);
    const nameLength = data.readUInt16LE(at + 28);
    const extraLength = data.readUInt16LE(at + 30);
    const commentLength = data.readUInt16LE(at + 32);
    const header = data.readUInt32LE(at + 42);
    const name = data.toString("utf8", at + 46, at + 46 + nameLength);
    at += 46 + nameLength + extraLength + commentLength;
    unpacked += size;
    if (unpacked > MAX_UNPACKED) throw new Error("too big");
    if (!/^xl\/(sharedStrings\.xml|worksheets\/[^/]+\.xml)$/.test(name)) continue;
    if (header + 30 > data.length || data.readUInt32LE(header) !== 0x04034b50) throw new Error("bad zip");
    const start = header + 30 + data.readUInt16LE(header + 26) + data.readUInt16LE(header + 28);
    packedFiles.set(name, { method, packed: data.subarray(start, start + packedSize) });
  }
  // Only the parts a sheet is read from are unpacked: the first sheet and the
  // list of texts. What they really unpack to is counted, whatever the file
  // says about its own sizes.
  const sheetName = [...packedFiles.keys()].filter((name) => name.startsWith("xl/worksheets/")).sort()[0];
  const files = new Map<string, Buffer>();
  let room = MAX_UNPACKED;
  for (const name of [sheetName, "xl/sharedStrings.xml"]) {
    const file = name === undefined ? undefined : packedFiles.get(name);
    if (!file) continue;
    if (file.method !== 0 && file.method !== 8) throw new Error("unknown packing");
    if (room <= 0) throw new Error("too big");
    const bytes =
      file.method === 0 ? Buffer.from(file.packed) : inflateRawSync(file.packed, { maxOutputLength: room });
    room -= bytes.length;
    if (room < 0) throw new Error("too big");
    files.set(name!, bytes);
  }
  return files;
}

// Every <tag …>…</tag> (or <tag …/>) of the text, in turn: what stands in
// its opening, and what is inside it. Read in one pass from left to right,
// so a file made to be slow to read is not: a piece that never closes ends
// the reading.
function* pieces(xml: string, tag: string): Generator<[string, string]> {
  const open = "<" + tag;
  const close = "</" + tag + ">";
  let at = 0;
  for (;;) {
    const start = xml.indexOf(open, at);
    if (start < 0) return;
    // ("<c" is not "<col".)
    const after = xml.charCodeAt(start + open.length);
    if (after !== 62 && after !== 47 && after !== 32 && after !== 9 && after !== 10 && after !== 13) {
      at = start + open.length;
      continue;
    }
    const headEnd = xml.indexOf(">", start);
    if (headEnd < 0) return;
    const attributes = xml.slice(start + open.length, headEnd);
    if (attributes.endsWith("/")) {
      yield [attributes.slice(0, -1), ""];
      at = headEnd + 1;
      continue;
    }
    const end = xml.indexOf(close, headEnd);
    if (end < 0) return;
    yield [attributes, xml.slice(headEnd + 1, end)];
    at = end + close.length;
  }
}

// The text without its <tag>…</tag> pieces.
function without(xml: string, tag: string) {
  const open = "<" + tag;
  const close = "</" + tag + ">";
  if (!xml.includes(open)) return xml;
  let out = "";
  let at = 0;
  for (;;) {
    const start = xml.indexOf(open, at);
    const end = start < 0 ? -1 : xml.indexOf(close, start);
    if (end < 0) break;
    out += xml.slice(at, start);
    at = end + close.length;
  }
  return out + xml.slice(at);
}

const plain = (xml: string) =>
  xml
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, digits) => String.fromCodePoint(Number(digits)))
    .replace(/&amp;/g, "&");

// The text of a cell or shared string: every <t> in it, without the
// pronunciation hints some languages carry.
function textIn(xml: string) {
  let text = "";
  for (const [, inner] of pieces(without(xml, "rPh"), "t")) text += plain(inner);
  return text;
}

// "AB12" → 27 (the column, counted from 0).
function columnOf(ref: string) {
  let column = 0;
  for (const letter of ref.replace(/[^A-Z]/gi, "").toUpperCase()) column = column * 26 + (letter.charCodeAt(0) - 64);
  return column - 1;
}

export function readXlsx(bytes: Uint8Array): string[][] {
  const files = unzip(bytes);
  const sheetName = [...files.keys()].filter((name) => name.startsWith("xl/worksheets/")).sort()[0];
  if (!sheetName) throw new Error("no sheet");
  const shared: string[] = [];
  for (const [, inner] of pieces(files.get("xl/sharedStrings.xml")?.toString("utf8") ?? "", "si")) {
    shared.push(textIn(inner));
  }
  const sheet = files.get(sheetName)!.toString("utf8");
  const rows: string[][] = [];
  for (const [, inside] of pieces(sheet, "row")) {
    const cells: string[] = [];
    let next = 0;
    for (const [attributes, inner] of pieces(inside, "c")) {
      const ref = /\br="([A-Z]+\d+)"/i.exec(attributes)?.[1];
      const column = ref ? columnOf(ref) : next;
      if (column < 0 || column > 500) continue;
      next = column + 1;
      const kind = /\bt="(\w+)"/.exec(attributes)?.[1];
      const value = /<v>([\s\S]*?)<\/v>/.exec(inner)?.[1] ?? "";
      const said =
        kind === "s"
          ? (shared[Number(value)] ?? "")
          : kind === "inlineStr"
            ? textIn(inner)
            : kind === "b"
              ? value === "1"
                ? "TRUE"
                : "FALSE"
              : plain(value);
      while (cells.length < column) cells.push("");
      cells[column] = said.trim();
    }
    rows.push(cells);
    // (Above what a status file may hold, so that one too long is told so
    // in plain words by whoever reads it, not turned away as unreadable.)
    if (rows.length > 25_000) throw new Error("too many rows");
  }
  return rows;
}

// Excel writes a date as the number of days since the end of 1899:
// 46359 → "2026-12-03". Nothing when it is not such a number.
export function excelDay(value: string): string | null {
  const days = Number(value);
  if (!value || !Number.isFinite(days) || days < 20_000 || days > 80_000) return null;
  return new Date(Date.UTC(1899, 11, 30) + Math.floor(days) * 86_400_000).toISOString().slice(0, 10);
}
