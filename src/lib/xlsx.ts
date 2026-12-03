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
  const files = new Map<string, Buffer>();
  let unpacked = 0;
  for (let index = 0; index < count; index++) {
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
    // Only the parts a sheet is read from are unpacked.
    if (!/^xl\/(workbook\.xml|sharedStrings\.xml|worksheets\/[^/]+\.xml)$/.test(name)) continue;
    if (data.readUInt32LE(header) !== 0x04034b50) throw new Error("bad zip");
    const start = header + 30 + data.readUInt16LE(header + 26) + data.readUInt16LE(header + 28);
    const packed = data.subarray(start, start + packedSize);
    if (method === 0) files.set(name, Buffer.from(packed));
    else if (method === 8) files.set(name, inflateRawSync(packed, { maxOutputLength: MAX_UNPACKED }));
    else throw new Error("unknown packing");
  }
  return files;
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
const textIn = (xml: string) =>
  [...xml.replace(/<rPh[\s\S]*?<\/rPh>/g, "").matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)]
    .map((match) => plain(match[1]))
    .join("");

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
  const shared = [...(files.get("xl/sharedStrings.xml")?.toString("utf8") ?? "").matchAll(/<si>([\s\S]*?)<\/si>|<si\/>/g)].map(
    (match) => textIn(match[1] ?? ""),
  );
  const sheet = files.get(sheetName)!.toString("utf8");
  const rows: string[][] = [];
  for (const row of sheet.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
    const cells: string[] = [];
    let next = 0;
    for (const cell of row[1].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const attributes = cell[1];
      const ref = /\br="([A-Z]+\d+)"/i.exec(attributes)?.[1];
      const column = ref ? columnOf(ref) : next;
      if (column < 0 || column > 500) continue;
      next = column + 1;
      const kind = /\bt="(\w+)"/.exec(attributes)?.[1];
      const inner = cell[2] ?? "";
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
    if (rows.length > 20_000) throw new Error("too many rows");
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
