import { getDocumentProxy } from "unpdf";

// Reads a settlement statement ("Tax Invoice") from the delivery company
// Turbo Dash: the PDF they send listing every shipment of a period with its
// COD, their charges and what they pay over ("To Settle").
//
// The PDF holds its text with a position for each piece. The table is read
// by those positions: the heading row says where each column sits, and every
// piece of text below it is put in the column it stands under. A row starts
// at each serial number in the "Sr" column.
//
// Nothing is guessed: every row must add up (COD − charges = to settle) and
// the number of rows must be the number the statement itself states,
// otherwise the file is refused rather than half-read.

export type StatementLine = {
  sr: number;
  // The reference as printed, e.g. "FO006" (or "n/a").
  ref: string;
  // Turbo Dash's own tracking number, e.g. "TD00094775".
  tracking: string;
  // As 2026-11-24; nothing when it could not be read.
  day: string | null;
  consignee: string;
  phone: string;
  // Their wording: "Delivered", "Open and Cancel", "Exchange & Delivered"…
  status: string;
  cod: number;
  prepaid: number;
  charges: number;
  toSettle: number;
};

export type Statement = {
  invoiceNo: string;
  // As 2026-11-27.
  invoiceDate: string | null;
  periodFrom: string | null;
  periodTo: string | null;
  // The net total the statement states.
  statedTotal: number;
  lines: StatementLine[];
};

type Piece = { text: string; x: number; y: number; width: number };

const columns = [
  "sr",
  "ref",
  "date",
  "origin",
  "destination",
  "weight",
  "consignee",
  "status",
  "cod",
  "prepaid",
  "unit",
  "vat",
  "charges",
  "settle",
] as const;
type Column = (typeof columns)[number];

// The first line of each column heading, as printed.
const headings: [RegExp, Column][] = [
  [/^Sr$/i, "sr"],
  [/^Ref\b/i, "ref"],
  [/^Date$/i, "date"],
  [/^Orig/i, "origin"],
  [/^Destina/i, "destination"],
  [/^Weight$/i, "weight"],
  [/^Consignee$/i, "consignee"],
  [/^Status$/i, "status"],
  [/^COD$/i, "cod"],
  [/^Pre$/i, "prepaid"],
  [/^Unit$/i, "unit"],
  [/^VAT$/i, "vat"],
  [/^Charge/i, "charges"],
  [/^To$/i, "settle"],
];

const middle = (piece: Piece) => piece.x + piece.width / 2;
const number = (text: string) => {
  const value = Number(text.replace(/,/g, ""));
  return text.trim() !== "" && Number.isFinite(value) ? value : null;
};
const two = (value: string) => value.padStart(2, "0");

// "24-11-26" or "20/11/26" → 2026-11-24; "27-Nov-26" → 2026-11-27.
function day(text: string): string | null {
  const months = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
  const match = /^(\d{1,2})[-/]([A-Za-z]{3}|\d{1,2})[-/](\d{2}|\d{4})$/.exec(text.trim());
  if (!match) return null;
  const month = /^\d+$/.test(match[2]) ? Number(match[2]) : months.indexOf(match[2].toLowerCase()) + 1;
  const year = match[3].length === 2 ? 2000 + Number(match[3]) : Number(match[3]);
  if (month < 1 || month > 12) return null;
  const date = `${year}-${two(String(month))}-${two(match[1])}`;
  return new Date(date + "T00:00:00Z").toISOString().slice(0, 10) === date ? date : null;
}

export async function readTurboDash(bytes: Uint8Array): Promise<Statement | { error: string }> {
  const unreadable = {
    error:
      "This file could not be read as a Turbo Dash statement. Upload the PDF exactly as they sent it.",
  };
  let pages: Piece[][];
  try {
    const pdf = await getDocumentProxy(bytes);
    pages = [];
    for (let index = 1; index <= pdf.numPages; index++) {
      const content = await (await pdf.getPage(index)).getTextContent();
      pages.push(
        content.items.flatMap((item) =>
          "str" in item && item.str.trim()
            ? [{ text: item.str.trim(), x: item.transform[4], y: item.transform[5], width: item.width }]
            : [],
        ),
      );
    }
  } catch {
    return unreadable;
  }
  const everything = pages.flat().map((piece) => piece.text).join(" ");
  if (!/turbo\s*dash/i.test(everything) || !/Settlement/i.test(everything)) return unreadable;

  const invoiceNo = /Invoice No\s*:\s*(\S+)/i.exec(everything)?.[1] ?? "";
  if (!invoiceNo) return unreadable;
  const period = /Settlement Period\s*:\s*(\S+)\s*to\s*(\S+)/i.exec(everything);
  const stated =
    number(/Net Total\s*:\s*(-?[\d,.]+)/i.exec(everything)?.[1] ?? "") ??
    number(/Settlement Amount\s*:\s*(-?[\d,.]+)/i.exec(everything)?.[1] ?? "");
  const shipments = number(/Total Shipments\s*:\s*(\d+)/i.exec(everything)?.[1] ?? "");
  if (stated === null) return unreadable;

  const lines: StatementLine[] = [];
  // Where each column sits. A later page may print the headings again, or
  // carry on without them: then the last ones seen still hold.
  let centers: Partial<Record<Column, number>> = {};
  let ended = false;
  for (const pieces of pages) {
    if (ended) break;
    const head = pieces.find((piece) => /^Sr$/i.test(piece.text));
    let top = Infinity;
    if (head) {
      const row = pieces.filter((piece) => Math.abs(piece.y - head.y) < 3);
      const found: Partial<Record<Column, number>> = {};
      for (const piece of row) {
        const column = headings.find(([pattern]) => pattern.test(piece.text))?.[1];
        if (column) found[column] = middle(piece);
      }
      if (columns.every((column) => found[column] !== undefined)) {
        centers = found;
        // The headings take two lines.
        top = head.y - 10;
      }
    }
    if (centers.sr === undefined) continue;
    const at = centers as Record<Column, number>;
    const under = (piece: Piece): Column =>
      columns.reduce((best, column) =>
        Math.abs(middle(piece) - at[column]) < Math.abs(middle(piece) - at[best]) ? column : best,
      );

    // Everything from the table's "Total :" row down is not a shipment.
    const total = pieces.find((piece) => /^Total\s*:?$/i.test(piece.text) && piece.y < top);
    const bottom = total ? total.y + 3 : -Infinity;
    if (total) ended = true;
    const body = pieces.filter(
      (piece) => piece.y < top && piece.y > bottom && !/^Page \d+/i.test(piece.text),
    );
    const starts = body
      .filter((piece) => under(piece) === "sr" && /^\d+$/.test(piece.text))
      .sort((a, b) => b.y - a.y);

    for (const [index, start] of starts.entries()) {
      const until = starts[index + 1]?.y ?? -Infinity;
      const cells = body.filter((piece) => piece.y <= start.y + 3 && piece.y > until + 3);
      const first = cells.filter((piece) => Math.abs(piece.y - start.y) < 3);
      const firstIn = (column: Column) =>
        first
          .filter((piece) => under(piece) === column)
          .sort((a, b) => a.x - b.x)
          .map((piece) => piece.text)
          .join(" ");
      // Names, the status and the tracking number can run over several lines.
      const allIn = (column: Column) =>
        cells
          .filter((piece) => under(piece) === column)
          .sort((a, b) => b.y - a.y || a.x - b.x)
          .map((piece) => piece.text);

      const refCell = allIn("ref");
      const tracking = refCell.find((text) => /^TD\d+$/i.test(text)) ?? "";
      const ref = refCell.filter((text) => text !== tracking).join(" ");
      const who = allIn("consignee");
      const phone = who.find((text) => /^\+?\d{7,15}$/.test(text)) ?? "";
      const cod = firstIn("cod") === "" ? 0 : number(firstIn("cod"));
      const prepaid = firstIn("prepaid") === "" ? 0 : number(firstIn("prepaid"));
      const charges = number(firstIn("charges"));
      const toSettle = number(firstIn("settle"));
      if (cod === null || prepaid === null || charges === null || toSettle === null || !ref) {
        return {
          error: `Line ${start.text} of the statement could not be read. Nothing was saved; send this file to be looked at.`,
        };
      }
      // What they pay over is the COD they collected less their charges.
      if (Math.abs(cod - charges - toSettle) > 0.011) {
        return {
          error: `Line ${start.text} (${ref}) does not add up on the statement: COD ${cod.toFixed(2)} less charges ${charges.toFixed(2)} is not ${toSettle.toFixed(2)}. Nothing was saved.`,
        };
      }
      lines.push({
        sr: Number(start.text),
        ref: ref.toUpperCase() === "N/A" ? "n/a" : ref.toUpperCase().replace(/\s+/g, ""),
        tracking: tracking.toUpperCase(),
        day: day(firstIn("date")),
        consignee: who.filter((text) => text !== phone).join(" "),
        phone,
        status: allIn("status").join(" ").replace(/\s+/g, " "),
        cod,
        prepaid,
        charges,
        toSettle,
      });
    }
  }

  if (lines.length === 0) return unreadable;
  if (shipments !== null && shipments !== lines.length) {
    return {
      error: `The statement says ${shipments} shipments, but ${lines.length} could be read. Nothing was saved; send this file to be looked at.`,
    };
  }
  const added = lines.reduce((sum, line) => sum + line.toSettle, 0);
  if (Math.abs(added - stated) > 0.05) {
    return {
      error: `The lines of the statement add up to ${added.toFixed(2)}, but its net total says ${stated.toFixed(2)}. Nothing was saved; send this file to be looked at.`,
    };
  }
  return {
    invoiceNo: invoiceNo.toUpperCase(),
    invoiceDate: day(/\bDate\s*:\s*(\d{1,2}-[A-Za-z]{3}-\d{2,4})/.exec(everything)?.[1] ?? ""),
    periodFrom: period ? day(period[1]) : null,
    periodTo: period ? day(period[2]) : null,
    statedTotal: stated,
    lines,
  };
}
