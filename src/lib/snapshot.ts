import "server-only";
import { readCsv } from "@/lib/csv-read";
import { excelDay, readXlsx } from "@/lib/xlsx";

// Reads the delivery company's own export of every shipment it has for us
// (Turbo Dash's Excel file, or RideNow's CSV file). "Update from File" sets
// it against the orders (see delivery-status.ts). The file is read and
// thrown away.

// Where the delivery company has a shipment, from its own wording.
//   waiting   – booked, not collected yet ("To be Picked Up")
//   out       – in their hands (collected, in their depot, with a driver,
//               on hold, a failed attempt…)
//   delivered – with the customer
//   back      – coming back to us ("Return to Origin"; also "Open and
//               Cancel": the customer opened the parcel and refused it, so
//               it did go out and is on its way back)
//   cancelled – cancelled in their system before it went anywhere
export type TheirKind = "waiting" | "out" | "delivered" | "back" | "cancelled";

export function theirKind(status: string): TheirKind {
  // Booked, and still with us: however they word a pick-up that is yet to
  // happen. ("Picked Up" alone is a parcel they hold.)
  if (
    /to be picked|not (yet )?picked|awaiting pick|pick ?-?up (pending|scheduled|requested|assigned)|(pending|waiting|scheduled|assigned|out) for pick ?-?up/i.test(
      status,
    ) ||
    /^(new|booked|created|(shipment|order|label) created)$/i.test(status.trim())
  ) {
    return "waiting";
  }
  // Opened at the door and refused: it was with the driver, so it had left.
  if (/open/i.test(status) && /cancel/i.test(status)) return "back";
  if (/cancel/i.test(status)) return "cancelled";
  if (/return|\brto\b/i.test(status)) return "back";
  // "Delivered", and only that: "Future Delivery" or "Out for Delivery" is a
  // parcel still on its way, and so is one that is "to be delivered", "not
  // yet delivered", "could not be delivered" or "delivered to the hub".
  if (
    /\bdelivered\b/i.test(status) &&
    !/un-?delivered|not\s+(yet\s+)?delivered|\bbe\s+delivered|delivered\s+to\s+(the\s+|their\s+|our\s+)?(hub|warehouse|origin|shipper|sender|branch|facility|station|office)/i.test(
      status,
    )
  ) {
    return "delivered";
  }
  return "out";
}

export type Shipment = {
  // The FO number as they printed it ("FO041"), and the number in it.
  ref: string;
  number: string | null;
  tracking: string;
  status: string;
  kind: TheirKind;
  cod: number | null;
  day: string | null;
  name: string;
  // What they charge for the shipment, and how many times a driver went.
  charge: number | null;
  attempts: number | null;
  // A return pick-up: a parcel they collect from the customer and bring
  // back to us. It carries the order's FO number, but says nothing about
  // the order's own way out. (Its tracking number starts with "R", where
  // their deliveries start with their own letters: "TD…".)
  back: boolean;
  // An exchange they booked by hand has no FO number: its "shipper ref"
  // names the tracking number of the shipment it exchanges.
  exchangeOf: string | null;
  // Why an attempt failed, in their words ("No answer"), when they say so.
  // Shown beside the status; it never decides anything.
  reason?: string;
  // A booking nobody picked up, of an order they hold another parcel for:
  // the same order booked twice. It counts as an extra line to have
  // removed, but says nothing about where the order's parcel is.
  spare?: boolean;
  // RideNow's file gives the day a shipment was booked, and the day it was
  // delivered or came back, each on its own. `booked` is the first; `acted`
  // the day of the step the file speaks of, nothing when it gives none (a
  // cancellation has no day). Turbo Dash's one day is that of the latest
  // step: these are then left out, and `day` says it.
  booked?: string | null;
  acted?: string | null;
  // What their driver takes at the door, when that is more than the COD:
  // their own fee is collected from the customer too, and not kept from us.
  door?: number;
};

// The day of the step their file speaks of; nothing when it does not say.
export const stepDay = (one: Pick<Shipment, "day" | "acted">) => (one.acted === undefined ? one.day : one.acted);
// The closest their file says to the day it was handed over.
export const handedDay = (one: Pick<Shipment, "day" | "booked">) => one.booked ?? one.day;

// What they say about a shipment, with why when they say why.
export const wording = (one: Pick<Shipment, "status" | "reason">) =>
  one.reason ? `${one.status}: ${one.reason}` : one.status;

// The FO number in what they printed, if it is one: "FO041" → "41". A zero
// typed for the letter ("F0041") is the same number.
export function foNumber(ref: string) {
  const digits = /^F[O0](\d{1,12})$/.exec(ref)?.[1];
  return digits === undefined ? null : String(BigInt(digits));
}

// How many lines a file may have. (Their export holds every shipment they
// ever had for us, so it only grows.)
const MAX_SHIPMENTS = 20_000;

// The columns of their export, whatever the capitals and underscores.
const wanted = {
  ref: ["barcode"],
  tracking: ["trackingno", "trackingnumber", "awb"],
  status: ["trackingstatus", "status"],
  cod: ["costofgoods", "cod", "codamount"],
  day: ["shipmentdate"],
  name: ["recipientname", "consignee"],
  shipperRef: ["shipperref"],
  charge: ["servicecharges", "servicecharge"],
  attempts: ["deliveryattempts"],
} as const;

// A day written out ("2026-12-03 10:15"), when it is a real one of our time.
function writtenDay(text: string) {
  const day = /^\d{4}-\d{2}-\d{2}/.exec(text)?.[0];
  if (!day || day < "2000-01-01" || day > "2100-01-01") return null;
  const real = new Date(day + "T00:00:00Z");
  return !Number.isNaN(real.getTime()) && real.toISOString().slice(0, 10) === day ? day : null;
}

const unreadable = {
  error:
    "This file could not be read as the delivery company's export. Upload the file exactly as you downloaded it (Turbo Dash: Excel, RideNow: CSV).",
};

/* ---------- RideNow's export: a CSV file ---------- */

// Their columns, whatever the capitals and spaces.
const rideNowColumns = {
  date: "date",
  tracking: "tracking",
  ref: "sellerref",
  name: "recipient",
  cod: "cod",
  fee: "shippingfee",
  feeAtDoor: "drivercollectsshipping",
  delivered: "delivereddate",
  returned: "returneddate",
  status: "status",
  reason: "failurereason",
  warehouse: "warehouse",
} as const;

// "13/12/2026" or "13/12/2026, 18:42:07" → 2026-12-13 (day/month/year).
function slashDay(text: string) {
  const match = /^(\d{1,2})\/(\d{1,2})\/(\d{4})\b/.exec(text.trim());
  if (!match) return null;
  return writtenDay(`${match[3]}-${match[2].padStart(2, "0")}-${match[1].padStart(2, "0")}`);
}

// "OUT_FOR_DELIVERY" → "Out for delivery". Their statuses, as they stand on
// 14 Dec 2026: CREATED (booked, not collected), RECEIVED, AT_WAREHOUSE,
// IN_TRANSIT, OUT_FOR_DELIVERY, RESCHEDULED, FAILED (all: in their hands),
// DELIVERED, CANCELLED. Written out like this, theirKind reads each right.
const plainStatus = (status: string) => {
  const words = status.replace(/[_\s]+/g, " ").trim().toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
};

function readRideNowExport(bytes: Uint8Array): Shipment[] | { error: string } {
  let rows: string[][];
  try {
    rows = readCsv(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    return unreadable;
  }
  const tidy = (cell: string) => cell.toLowerCase().replace(/[^a-z0-9]/g, "");
  const head = rows.findIndex((row) => {
    const names = row.map(tidy);
    return names.includes("tracking") && names.includes("sellerref") && names.includes("status");
  });
  if (head < 0) return unreadable;
  const names = rows[head].map(tidy);
  const at = Object.fromEntries(
    Object.entries(rideNowColumns).map(([key, name]) => [key, names.indexOf(name)]),
  ) as Record<keyof typeof rideNowColumns, number>;
  // (No control characters: the database refuses them in text.)
  const cell = (row: string[], index: number) =>
    index >= 0 ? (row[index] ?? "").replace(/[\u0000-\u001f]/g, " ").trim() : "";
  const figure = (text: string) => {
    const value = Number(text.replace(/,/g, ""));
    return text !== "" && Number.isFinite(value) && value >= 0 ? value : null;
  };
  const shipments: Shipment[] = [];
  for (const row of rows.slice(head + 1)) {
    // Under the shipments the file sums itself up: that is not a shipment.
    if (/^export summary$/i.test(cell(row, 0))) break;
    const tracking = cell(row, at.tracking).toUpperCase();
    const said = cell(row, at.status);
    if (!tracking && !said) continue;
    const ref = cell(row, at.ref).toUpperCase().replace(/\s+/g, "");
    const status = plainStatus(said);
    const kind = theirKind(status);
    const reason = cell(row, at.reason).slice(0, 80);
    const booked = slashDay(cell(row, at.date));
    const acted =
      kind === "delivered"
        ? slashDay(cell(row, at.delivered))
        : kind === "back"
          ? slashDay(cell(row, at.returned))
          : kind === "waiting"
            ? booked
            : null;
    const cod = figure(cell(row, at.cod));
    const fee = figure(cell(row, at.fee));
    // (Their driver collects the fee from the customer: they then pay the
    // whole COD over, and charge us nothing.)
    const feeAtDoor = /^(yes|true|1)$/i.test(cell(row, at.feeAtDoor));
    shipments.push({
      ref,
      number: foNumber(ref),
      tracking,
      status: status || "—",
      kind,
      cod,
      // The day of the step their file speaks of: the day it was delivered
      // or came back, else the day it was booked.
      day: acted ?? booked,
      booked,
      acted,
      name: cell(row, at.name),
      charge: feeAtDoor ? 0 : fee,
      ...(feeAtDoor && cod !== null && fee ? { door: cod + fee } : {}),
      // (They do not count the times a driver went. A parcel that reached
      // their warehouse did leave us: cancelled after that, it comes back.)
      attempts: cell(row, at.warehouse) !== "" ? 1 : null,
      back: false,
      exchangeOf: null,
      ...(reason ? { reason } : {}),
    });
    if (shipments.length > MAX_SHIPMENTS) {
      return { error: "That file has too many rows to be the delivery company's export." };
    }
  }
  if (shipments.length === 0) return unreadable;
  // The same order booked twice: while they hold (or delivered) a parcel
  // for it, a booking nobody collected is a spare one.
  const held = new Set(
    shipments.flatMap((one) => (one.number !== null && (one.kind === "out" || one.kind === "delivered") ? [one.number] : [])),
  );
  for (const one of shipments) {
    if (one.kind === "waiting" && one.number !== null && held.has(one.number)) one.spare = true;
  }
  return shipments;
}

/* ---------- Reading the file, whoever it is from ---------- */

export function readSnapshot(bytes: Uint8Array): Shipment[] | { error: string } {
  // An Excel file is a zip (it starts with "PK"); RideNow's is plain text.
  if (!(bytes.length > 4 && bytes[0] === 0x50 && bytes[1] === 0x4b)) return readRideNowExport(bytes);
  let rows: string[][];
  try {
    rows = readXlsx(bytes);
  } catch {
    return unreadable;
  }
  const head = rows.findIndex((row) => row.some((cell) => /^barcode$/i.test(cell.trim())));
  if (head < 0) return unreadable;
  const names = rows[head].map((cell) => cell.toLowerCase().replace(/[^a-z0-9]/g, ""));
  const column = (key: keyof typeof wanted) =>
    names.findIndex((name) => (wanted[key] as readonly string[]).includes(name));
  const at = Object.fromEntries(Object.keys(wanted).map((key) => [key, column(key as keyof typeof wanted)])) as Record<
    keyof typeof wanted,
    number
  >;
  if (at.ref < 0 || at.status < 0) return unreadable;
  const cell = (row: string[], index: number) => (index >= 0 ? (row[index] ?? "").trim() : "");
  const shipments: Shipment[] = [];
  for (const row of rows.slice(head + 1)) {
    // (No control characters: the database refuses them in text.)
    const status = cell(row, at.status).replace(/[\u0000-\u001f]/g, " ").trim();
    const tracking = cell(row, at.tracking);
    let ref = cell(row, at.ref).toUpperCase().replace(/\s+/g, "");
    if (!ref && !tracking && !status) continue;
    // A shipment made by uploading a sheet may carry the FO number as their
    // "shipper ref" instead: it is taken from there when it is plainly one.
    // (An exchange made by hand has neither: its shipper ref reads
    // "TD… ( F0006)", and nothing is guessed from that.)
    const fromRef = cell(row, at.shipperRef).toUpperCase().replace(/\s+/g, "");
    if (!ref && foNumber(fromRef) !== null) ref = fromRef;
    const number = foNumber(ref);
    // "TD00094775(F0006)": the shipment this one exchanges.
    const exchanged = number === null ? /^[A-Z]{1,5}\d{5,}/.exec(fromRef)?.[0] : undefined;
    const amount = Number(cell(row, at.cod).replace(/,/g, ""));
    const figure = (text: string) => {
      const value = Number(text.replace(/,/g, ""));
      return text !== "" && Number.isFinite(value) && value >= 0 ? value : null;
    };
    shipments.push({
      ref,
      number,
      tracking: tracking.toUpperCase(),
      status: status || "—",
      kind: theirKind(status),
      cod: cell(row, at.cod) !== "" && Number.isFinite(amount) ? amount : null,
      day: excelDay(cell(row, at.day)) ?? writtenDay(cell(row, at.day)),
      name: cell(row, at.name),
      charge: figure(cell(row, at.charge)),
      attempts: figure(cell(row, at.attempts)),
      back: false,
      exchangeOf: exchanged && exchanged !== tracking.toUpperCase() ? exchanged : null,
    });
    if (shipments.length > MAX_SHIPMENTS) {
      return { error: "That file has too many rows to be the delivery company's export." };
    }
  }
  if (shipments.length === 0) return unreadable;
  // Their return pick-ups: "R…", in a file whose deliveries start otherwise.
  const letters = (one: Shipment) => /^[A-Z]+(?=\d)/.exec(one.tracking)?.[0] ?? "";
  if (shipments.some((one) => letters(one) !== "R" && letters(one) !== "")) {
    for (const one of shipments) one.back = letters(one) === "R";
  }
  return shipments;
}

// Of the lines their file has for one order, the ones that could each end
// at the customer's door: booked, on their way, or delivered. More than one
// is an order that may be delivered, and charged, twice. (A parcel that came
// back and was sent again is one that came back, and one on its way.)
export const liveLines = (rows: Shipment[], kindOf: (one: Shipment) => string = (one) => one.kind) =>
  rows.filter((one) => !one.back && ["waiting", "out", "delivered"].includes(kindOf(one)));
