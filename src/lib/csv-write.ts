import type { Cell } from "@/lib/xlsx-write";

// Writes a plain CSV file: one line for each row, the cells with commas
// between them. A cell with a comma, a quote or a line break in it is put in
// quotes (a quote inside it doubled), the way every program reads them.
export function writeCsv(rows: Cell[][]): Buffer {
  const cell = (value: Cell) => {
    if (value === null) return "";
    const text = String(value);
    return /[",\r\n]|^\s|\s$/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  };
  return Buffer.from(rows.map((row) => row.map(cell).join(",")).join("\n") + "\n", "utf8");
}
