import type { Statement, StatementLine } from "@/lib/turbodash";
import { readXlsx } from "@/lib/xlsx";

// Reads a "COD Settlement Statement" from the delivery company RideNow: the
// Excel sheet they send listing every shipment they settle, with the COD
// they collected, their charge and what they pay over ("Payable Amount").
//
//   Settlement Ref: MPO-…            the statement's own number
//   Billing period: 09/12/2026 – 09/12/2026      (day/month/year)
//   No. | Shipment No | Seller Ref No | City | Area | Shipment Charge |
//   VAT % | VAT Amount | COD Amount | Payable Amount | Total
//   …
//   TOTAL
//   Net paid to merchant
//
// The columns are found by their headings, not by where they stand. Nothing
// is guessed: every row must add up (COD − their total charge = payable),
// the rows must be numbered 1, 2, 3… with none missing, and they must add up
// to the totals the sheet itself states. Otherwise the file is refused
// rather than half-read.
//
// The sheet has no status for a shipment. It settles COD that was
// collected, so a line with COD is a delivery; a line with none can't be
// told (a delivery paid beforehand, or a parcel that came back) and is left
// for a person to look at.

export const NO_COD = "No COD collected";

const columns = {
  no: /^No\.?$/i,
  shipment: /^Shipment\s*No/i,
  ref: /^Seller\s*Ref/i,
  cod: /^COD\s*Amount/i,
  payable: /^Payable\s*Amount/i,
  total: /^Total\b/i,
} as const;
type Column = keyof typeof columns;

const number = (text: string | undefined) => {
  const said = (text ?? "").replace(/,/g, "").trim();
  const value = Number(said);
  return said !== "" && Number.isFinite(value) ? value : null;
};

// "09/12/2026" → 2026-12-09.
function day(text: string): string | null {
  const match = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(text.trim());
  if (!match) return null;
  const date = `${match[3]}-${match[2].padStart(2, "0")}-${match[1].padStart(2, "0")}`;
  const read = new Date(date + "T00:00:00Z");
  return !Number.isNaN(read.getTime()) && read.toISOString().slice(0, 10) === date ? date : null;
}

// Is this an Excel file at all? (An .xlsx is a zip: it starts with "PK".)
export const looksLikeXlsx = (bytes: Uint8Array) => bytes.length > 4 && bytes[0] === 0x50 && bytes[1] === 0x4b;

export function readRideNow(bytes: Uint8Array): Statement | { error: string } {
  const unreadable = {
    error: "This file could not be read as a RideNow statement. Upload the Excel sheet exactly as they sent it.",
  };
  let rows: string[][];
  try {
    rows = readXlsx(bytes);
  } catch {
    return unreadable;
  }
  const headAt = rows.findIndex(
    (row) => row.some((cell) => columns.shipment.test(cell)) && row.some((cell) => columns.ref.test(cell)),
  );
  if (headAt < 0) return unreadable;
  const at = {} as Record<Column, number>;
  for (const column of Object.keys(columns) as Column[]) {
    at[column] = rows[headAt].findIndex((cell) => columns[column].test(cell));
    if (at[column] < 0) return unreadable;
  }
  const above = rows.slice(0, headAt).flat();
  const said = (pattern: RegExp) => above.map((cell) => pattern.exec(cell)).find(Boolean) ?? null;
  const invoiceNo = said(/^Settlement\s*Ref\s*:\s*(\S+)/i)?.[1] ?? "";
  if (!invoiceNo) return unreadable;
  const period = said(/^Billing\s*period\s*:\s*(\S+)\s*[–—-]\s*(\S+)/i);
  const periodFrom = period ? day(period[1]) : null;
  const periodTo = period ? day(period[2]) : null;

  const lines: StatementLine[] = [];
  let ends = rows.length;
  for (let index = headAt + 1; index < rows.length; index++) {
    const row = rows[index];
    if (row.every((cell) => cell === "")) continue;
    if (!/^\d+$/.test(row[at.no] ?? "")) {
      ends = index;
      break;
    }
    const sr = Number(row[at.no]);
    const cod = number(row[at.cod]);
    const charges = number(row[at.total]);
    const toSettle = number(row[at.payable]);
    const ref = (row[at.ref] ?? "").toUpperCase().replace(/\s+/g, "");
    if (cod === null || charges === null || toSettle === null || cod < 0 || charges < 0) {
      return {
        error: `Line ${sr} of the statement could not be read. Nothing was saved; send this file to be looked at.`,
      };
    }
    if (sr !== lines.length + 1) {
      return {
        error: `The lines of the statement are not numbered in turn: after line ${lines.length} comes line ${sr}. Nothing was saved; send this file to be looked at.`,
      };
    }
    // What they pay over is the COD they collected less their charge.
    if (Math.abs(cod - charges - toSettle) > 0.011) {
      return {
        error: `Line ${sr} (${ref || "no reference"}) does not add up on the statement: COD ${cod.toFixed(2)} less charges ${charges.toFixed(2)} is not ${toSettle.toFixed(2)}. Nothing was saved.`,
      };
    }
    lines.push({
      sr,
      ref: ref || "n/a",
      tracking: (row[at.shipment] ?? "").toUpperCase().replace(/\s+/g, ""),
      // The sheet gives no day for a shipment: the last day of the period
      // it settles is the closest it says.
      day: periodTo,
      consignee: "",
      phone: "",
      status: cod > 0 ? "Delivered" : NO_COD,
      cod,
      prepaid: 0,
      charges,
      toSettle,
    });
  }
  if (lines.length === 0) return unreadable;

  // What the sheet states under its lines: the "TOTAL" row, and what is paid.
  const under = rows.slice(ends);
  const totals = under.find((row) => row.some((cell) => /^TOTAL$/i.test(cell)));
  const last = (pattern: RegExp) => {
    const row = under.find((cells) => cells.some((cell) => pattern.test(cell)));
    return row ? number([...row].reverse().find((cell) => cell !== "" && !pattern.test(cell))) : null;
  };
  const netPaid = last(/^Net\s*paid/i);
  const statedTotal = netPaid ?? (totals ? number(totals[at.payable]) : null);
  if (statedTotal === null) return unreadable;
  const sum = (pick: (line: StatementLine) => number) => lines.reduce((all, line) => all + pick(line), 0);
  const added = sum((line) => line.toSettle);
  if (Math.abs(added - statedTotal) > 0.05) {
    return {
      error: `The lines of the statement add up to ${added.toFixed(2)}, but it says ${statedTotal.toFixed(2)} is paid. Nothing was saved; send this file to be looked at.`,
    };
  }
  if (totals) {
    const theirs = { cod: number(totals[at.cod]), charges: number(totals[at.total]), payable: number(totals[at.payable]) };
    const ours = { cod: sum((line) => line.cod), charges: sum((line) => line.charges), payable: added };
    for (const [key, name] of [["cod", "COD"], ["charges", "charges"], ["payable", "payable amounts"]] as const) {
      if (theirs[key] !== null && Math.abs(theirs[key] - ours[key]) > 0.05) {
        return {
          error: `The ${name} of the lines add up to ${ours[key].toFixed(2)}, but the statement's total says ${theirs[key].toFixed(2)}. Nothing was saved; send this file to be looked at.`,
        };
      }
    }
  }
  return { invoiceNo: invoiceNo.toUpperCase(), invoiceDate: null, periodFrom, periodTo, statedTotal, lines };
}
