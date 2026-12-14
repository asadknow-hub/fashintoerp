import "server-only";
import { and, eq, inArray, or, sql } from "drizzle-orm";
import { db } from "@/db";
import { customers, deliveryCompanies, orders } from "@/db/schema";
import { formatMoney, orderName } from "@/lib/format";
import { readCsv } from "@/lib/csv-read";
import { excelDay, readXlsx } from "@/lib/xlsx";

// "Compare Snapshot" on the Order Board: the delivery company's own export
// of every shipment it has for us (Turbo Dash's Excel file, or RideNow's
// CSV file), set against the orders
// in the system. The point is to catch orders the two sides have at
// different steps: above all an order still waiting "to be picked up" here
// that they already hold. The file is read and thrown away; nothing is
// stored, and nothing is changed except by the buttons on the screen.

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
  // parcel still on its way.
  if (/\bdelivered\b/i.test(status) && !/un-?delivered|not\s+delivered/i.test(status)) return "delivered";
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
};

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
    shipments.push({
      ref,
      number: foNumber(ref),
      tracking,
      status: status || "—",
      kind,
      cod: figure(cell(row, at.cod)),
      // The day of the step their file speaks of: the day it was delivered
      // or came back, else the day it was booked.
      day:
        (kind === "delivered" ? slashDay(cell(row, at.delivered)) : null) ??
        (kind === "back" ? slashDay(cell(row, at.returned)) : null) ??
        slashDay(cell(row, at.date)),
      name: cell(row, at.name),
      charge: figure(cell(row, at.fee)),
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

/* ---------- Setting it against the orders ---------- */

export type GroupKey = "have" | "notPicked" | "notInFile" | "notOurs" | "twice" | "cod" | "other";

export type SnapshotRow = {
  key: string;
  ours: { id: string; name: string; customer: string; status: string; cod: string; company: string | null } | null;
  theirs: { ref: string; tracking: string; status: string; cod: string; day: string | null; name: string }[];
  notes: string[];
  // What "Mark Dispatched" sends, when the row can be put right in one click.
  dispatch?: { orderId: string; was: string; companyId: string };
};

export type SnapshotResult = {
  shipments: number;
  agree: number;
  groups: { key: GroupKey; rows: SnapshotRow[] }[];
};

const stageName: Record<string, string> = {
  new: "New",
  confirmed: "Created in delivery system",
  packed: "Created in delivery system",
  shipped: "Dispatched",
  delivered: "Delivered",
  cancelled: "Cancelled",
  returned: "Returned",
};

export async function compareSnapshot(shipments: Shipment[]): Promise<SnapshotResult> {
  const numbers = [...new Set(shipments.flatMap((one) => one.number ?? []))];
  const digits = sql`(substring(${orders.trackingNumber} from 3)::numeric)::text`;
  const isFo = sql`${orders.trackingNumber} ~* '^FO[0-9]{1,12}$'`;
  const [found, companies] = await Promise.all([
    db
      .select({
        id: orders.id,
        number: orders.number,
        ref: orders.trackingNumber,
        n: sql<string | null>`case when ${isFo} then ${digits} end`,
        status: orders.status,
        payment: orders.payment,
        codAmount: orders.codAmount,
        exchangeOfId: orders.exchangeOfId,
        companyId: orders.deliveryCompanyId,
        company: deliveryCompanies.name,
        customer: customers.name,
      })
      .from(orders)
      .innerJoin(customers, eq(customers.id, orders.customerId))
      .leftJoin(deliveryCompanies, eq(deliveryCompanies.id, orders.deliveryCompanyId))
      .where(
        or(
          // Every order that should be with a delivery company right now…
          inArray(orders.status, ["confirmed", "packed", "shipped"]),
          // …and every order their file names.
          numbers.length
            ? and(
                isFo,
                sql`substring(${orders.trackingNumber} from 3)::numeric in (${sql.join(
                  numbers.map((n) => sql`${n}::numeric`),
                  sql`, `,
                )})`,
              )
            : undefined,
        ),
      )
      .orderBy(orders.createdAt),
    db.select({ id: deliveryCompanies.id }).from(deliveryCompanies).where(eq(deliveryCompanies.active, true)),
  ]);
  // An order with no company yet goes with the only one there is.
  const onlyCompany = companies.length === 1 ? companies[0].id : null;

  const byNumber = new Map<string, Shipment[]>();
  for (const one of shipments) {
    // A line that says nothing about where the parcel is tells us nothing;
    // nor does a return pick-up, about the order's own way out.
    if (one.number === null || one.status === "—" || one.back) continue;
    byNumber.set(one.number, [...(byNumber.get(one.number) ?? []), one]);
  }
  const groups: Record<GroupKey, SnapshotRow[]> = {
    have: [],
    notPicked: [],
    notInFile: [],
    notOurs: [],
    twice: [],
    cod: [],
    other: [],
  };
  const money = (value: number | string | null) => (value === null ? "—" : formatMoney(value));
  const theirSide = (one: Shipment) => ({
    ref: one.ref || "no FO number",
    tracking: one.tracking,
    status: wording(one),
    cod: money(one.cod),
    day: one.day,
    name: one.name,
  });
  let agree = 0;
  const matched = new Set<string>();
  const known = new Set(found.flatMap((order) => order.n ?? []));

  for (const order of found) {
    const rows = order.n ? (byNumber.get(order.n) ?? []) : [];
    const name = orderName(order.ref, order.number);
    const ourCod = order.payment === "cod" || order.exchangeOfId ? Number(order.codAmount) : 0;
    const ours = {
      id: order.id,
      name,
      customer: order.customer,
      status: stageName[order.status],
      cod: order.payment === "cod" || order.exchangeOfId ? formatMoney(order.codAmount) : "Paid",
      company: order.company,
    };
    const here =
      order.status === "new"
        ? "new"
        : order.status === "confirmed" || order.status === "packed"
          ? "portal"
          : order.status === "shipped"
            ? "dispatched"
            : order.status;
    if (rows.length === 0) {
      // Only an order that should be with them is missed in their file.
      if (here === "portal" || here === "dispatched") {
        groups.notInFile.push({
          key: order.id,
          ours,
          theirs: [],
          notes: [
            here === "dispatched"
              ? "You have it as Dispatched, but their file has no such shipment."
              : "You have it as created in their system, but their file has no such shipment.",
          ],
        });
      }
      continue;
    }
    matched.add(order.n!);
    const row: SnapshotRow = { key: order.id, ours, theirs: rows.map(theirSide), notes: [] };
    const live = liveLines(rows);
    if (live.length > 1) {
      groups.twice.push({
        ...row,
        key: order.id + ":twice",
        notes: [`${name} is in their file ${live.length} times. Ask them to remove the extra one, so it is not delivered or charged twice.`],
      });
    }
    // The furthest any of their lines has got is what counts.
    const rank: Record<TheirKind, number> = { waiting: 0, cancelled: 1, out: 2, back: 3, delivered: 4 };
    const their = [...rows].sort((a, b) => rank[b.kind] - rank[a.kind])[0];
    const differs =
      (here === "new" || here === "portal" || here === "dispatched") &&
      (their.kind === "waiting" || their.kind === "out") &&
      their.cod !== null &&
      Math.abs(their.cod - ourCod) > 0.005;
    if (differs) {
      row.notes.push(`COD: you have ${money(ourCod)}, they have ${money(their.cod)}.`);
    }

    if ((here === "new" || here === "portal") && their.kind !== "waiting" && their.kind !== "cancelled") {
      const companyId = order.companyId ?? onlyCompany;
      row.notes.unshift(
        their.kind === "delivered"
          ? `They say “${their.status}”. Mark it Dispatched; their statement marks it delivered.`
          : their.kind === "back"
            ? `They say “${their.status}”: it went out with them, and is coming back.`
            : `They already have it (“${their.status}”).`,
      );
      if (companyId) row.dispatch = { orderId: order.id, was: order.status, companyId };
      else row.notes.push("Open the order to choose the delivery company and mark it Dispatched.");
      groups.have.push(row);
    } else if (here === "dispatched" && their.kind === "waiting") {
      row.notes.unshift("You have it as Dispatched, but they have not picked it up yet.");
      groups.notPicked.push(row);
    } else if (here === "new" && their.kind === "waiting") {
      row.notes.unshift("It is booked with them, but still New in your system.");
      groups.other.push(row);
    } else if ((here === "new" || here === "portal" || here === "dispatched") && their.kind === "cancelled") {
      row.notes.unshift("They cancelled this shipment. It is still open in your system.");
      groups.other.push(row);
    } else if (here === "dispatched" && their.kind === "back") {
      row.notes.unshift(`They are sending it back (“${their.status}”). It is still Dispatched in your system.`);
      groups.other.push(row);
    } else if (here === "delivered" && their.kind !== "delivered") {
      row.notes.unshift(`You have it as Delivered, they say “${their.status}”.`);
      groups.other.push(row);
    } else if (here === "cancelled" && (their.kind === "out" || their.kind === "waiting" || their.kind === "delivered")) {
      row.notes.unshift(`You have it as Cancelled, they say “${their.status}”.`);
      groups.other.push(row);
    } else if (here === "returned" && (their.kind === "out" || their.kind === "waiting")) {
      row.notes.unshift(`You have it as Returned, they say “${their.status}”.`);
      groups.other.push(row);
    } else if (differs) {
      groups.cod.push(row);
    } else {
      // The same on both sides (a delivery of theirs that the system does
      // not know yet counts: their statement brings it).
      agree++;
    }
  }

  // Shipments of theirs that no order answers to.
  for (const one of shipments) {
    if (one.number !== null && matched.has(one.number)) continue;
    // (A return pick-up of an order that is here is no shipment to look for.)
    if (one.back && one.number !== null && known.has(one.number)) continue;
    groups.notOurs.push({
      key: `theirs:${one.tracking || one.ref}:${groups.notOurs.length}`,
      ours: null,
      theirs: [theirSide(one)],
      notes: [
        one.number === null
          ? "Their file gives this shipment no FO number, so it can't be matched to an order."
          : `${one.ref} is not an order in the system.`,
      ],
    });
  }

  const order: GroupKey[] = ["have", "notPicked", "notInFile", "notOurs", "twice", "cod", "other"];
  return {
    shipments: shipments.length,
    agree,
    groups: order.map((key) => ({ key, rows: groups[key] })).filter((group) => group.rows.length > 0),
  };
}
