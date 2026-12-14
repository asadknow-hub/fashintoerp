// Reads a CSV file into rows of text: commas between the cells, a cell in
// double quotes when it holds a comma, a line break or a quote (written
// twice). Nothing is trusted about the file: its size is capped.

const MAX_ROWS = 50_000;
const MAX_CELLS = 600;

export function readCsv(text: string): string[][] {
  // (A mark some programs put at the very start of a file.)
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  const endCell = () => {
    if (row.length < MAX_CELLS) row.push(cell.trim());
    cell = "";
  };
  const endRow = () => {
    endCell();
    rows.push(row);
    row = [];
    if (rows.length > MAX_ROWS) throw new Error("too many rows");
  };
  for (let at = 0; at < text.length; at++) {
    const letter = text[at];
    if (quoted) {
      if (letter !== '"') cell += letter;
      else if (text[at + 1] === '"') {
        cell += '"';
        at++;
      } else quoted = false;
    } else if (letter === '"' && cell === "") quoted = true;
    else if (letter === ",") endCell();
    else if (letter === "\n") endRow();
    else if (letter !== "\r") cell += letter;
  }
  if (quoted) throw new Error("a quote is not closed");
  if (cell !== "" || row.length > 0) endRow();
  return rows;
}
