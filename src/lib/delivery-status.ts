import "server-only";
import { createHash } from "node:crypto";
import { and, eq, inArray, ne, sql } from "drizzle-orm";
import { db, type Tx } from "@/db";
import {
  auditLog,
  deliveryCompanies,
  deliveryStatusIgnored,
  deliveryStatusUploads,
  orderItems,
  orders,
} from "@/db/schema";
import type { NoteKey, PlanLine, StatusMove, StatusPlan } from "@/lib/delivery-stages";
import type { DeliveryStage } from "@/lib/delivery-stages";
import { formatMoney, orderName } from "@/lib/format";
import { forgetKept, undoExchange } from "@/lib/held-pieces";
import { handedDay, liveLines, type Shipment, stepDay, theirKind, wording } from "@/lib/snapshot";
import { changeStock, piecesShort, StockError } from "@/lib/stock";

// "Delivery Status": the delivery company's own export of every shipment it
// has for us (an Excel file) is uploaded, and the orders are brought up to
// date with it: an order they hold becomes Dispatched, one they delivered
// becomes Delivered, one that was refused or cancelled becomes Cancelled
// with its pieces on their way back. Each order also keeps what they said
// about it and the day they give, which is what the board shows.
//
// An upload only ever moves an order forward. Where the two sides plainly
// disagree (delivered here, coming back there), nothing is changed and the
// order is listed for a person to look at.

// What their wording comes to. Like the snapshot's reading, with a parcel
// that comes back told apart: opened at the door and refused ("Open and
// Cancel"), or simply sent back ("Return to Origin").
export type CourierKind = "waiting" | "out" | "delivered" | "opened" | "returned" | "cancelled";

export function courierKind(status: string): CourierKind {
  const kind = theirKind(status);
  if (kind !== "back") return kind;
  return /open/i.test(status) && /cancel/i.test(status) ? "opened" : "returned";
}

// Which list of the board an order is in; none for an order that has not
// gone out and was not cancelled.
export const stageOf = sql<DeliveryStage | null>`case
  when ${orders.status} = 'shipped' then 'dispatched'
  when ${orders.status} = 'delivered' then
    case when ${orders.exchangeOfId} is not null then 'exchanged' else 'delivered' end
  when ${orders.status} = 'returned' then 'returned'
  when ${orders.status} = 'cancelled' then
    case
      when ${orders.courierKind} = 'opened' or coalesce(${orders.cancelFee}, 0) > 0 then 'opened'
      when ${orders.courierKind} = 'cancelled' then 'cancelled'
      when ${orders.courierKind} = 'returned' or ${orders.dispatchedAt} is not null then 'returned'
      else 'cancelled'
    end
end`;

// The day an order got to where it is: the day the delivery company gives
// for it when their file spoke of this very step, otherwise the day it was
// marked in the system.
export const actionDay = (timezone: string) => sql<string | null>`case
  when ${orders.status} = 'shipped' then coalesce(
    case when ${orders.courierKind} in ('out', 'waiting') then ${orders.courierDay} end,
    (${orders.dispatchedAt} at time zone ${timezone})::date)
  when ${orders.status} = 'delivered' then coalesce(
    case when ${orders.courierKind} = 'delivered' then ${orders.courierDay} end,
    (${orders.deliveredAt} at time zone ${timezone})::date)
  when ${orders.status} = 'cancelled' then coalesce(
    case when ${orders.courierKind} in ('opened', 'returned', 'cancelled') then ${orders.courierDay} end,
    (${orders.cancelledAt} at time zone ${timezone})::date)
  when ${orders.status} = 'returned' then (${orders.returnedAt} at time zone ${timezone})::date
end`;

// A cancelled order whose parcel had left: refused at the door, or sent back.
// (The company's file can say so for one that was never marked as sent out.)
// The same in every report, on the day above.
export const refusedParcel = sql`(${orders.status} = 'cancelled' and (${orders.dispatchedAt} is not null or ${stageOf} in ('opened', 'returned')))`;

const stageName: Record<string, string> = {
  new: "New",
  confirmed: "Created in delivery system",
  packed: "Created in delivery system",
  shipped: "Dispatched",
  delivered: "Delivered",
  cancelled: "Cancelled",
  returned: "Returned",
};

type Found = {
  id: string;
  number: number;
  ref: string | null;
  // The number its FO number stands for.
  n: string | null;
  status: string;
  customer: string;
  exchangeOfId: string | null;
  dispatchedAt: string | null;
  courierStatus: string | null;
  courierKind: string | null;
  courierDay: string | null;
  // With one of our own riders.
  riderId: string | null;
  riderName: string | null;
  // The delivery company it is booked with here, if one was chosen.
  companyId: string | null;
  companyName: string | null;
  payment: string;
  codAmount: string;
  // An exchange was made for it, and stands.
  exchanged: boolean;
  // An accepted statement of the delivery company covers it.
  settled: boolean;
  // The companies whose accepted statements cover it.
  settledBy: string[] | null;
  // The days it was taken, delivered and returned, by the business's calendar.
  createdDay: string;
  deliveredDay: string | null;
  returnedDay: string | null;
  noCharge: boolean;
};

type Company = { id: string; name: string; rate: string; openedFee: string };
// What is put right on an order that is already where their file has it.
type Details = { company?: boolean; day?: string; charge?: boolean };
type Moved = { order: Found; their: Shipment; kind: CourierKind; details?: Details };
type Fix = Moved & { to: StatusMove };
type Who = { id: string; name: string; role?: string };
type By = { company: Company; timezone: string; user: Who };

// What a button of the upload pop-up asks for, on one of its lines:
//   fix      – "Mark as …": the order is put where their file has it
//   ignore   – "Ignore": the line is not listed any more
//   unignore – "Stop ignoring"
export type Act =
  | { type: "fix"; orderId: string; to: string }
  | { type: "ignore"; key: string }
  | { type: "unignore"; key: string };

const chunks = <T,>(rows: T[], size = 400) =>
  Array.from({ length: Math.ceil(rows.length / size) }, (_, index) =>
    rows.slice(index * size, (index + 1) * size),
  );

const moveOrder: StatusMove[] = ["portal", "dispatched", "delivered", "cancelled", "opened", "returned", "details"];
const noteOrder: NoteKey[] = ["conflict", "notPicked", "ownRider", "twice", "cod", "pickup", "notInFile", "notOurs"];

// Sets the file against the orders and says what it would do. With `apply`
// it also does it, in one go: either every order is brought up to date or
// (if anything fails) none is. With `act`, one button of the pop-up is
// carried out instead, and the answer is how things stand after it.
export async function updateFromFile(
  shipments: Shipment[],
  input: {
    companyId: string;
    fileName: string;
    timezone: string;
    user: Who;
    apply: boolean;
    // What the pop-up showed it would do (the plan's stamp): the orders are
    // only changed while that still holds.
    stamp?: string;
    act?: Act;
  },
): Promise<StatusPlan | { error: string }> {
  try {
    return await db.transaction(async (tx) => {
      const [company] = await tx
        .select({
          id: deliveryCompanies.id,
          name: deliveryCompanies.name,
          rate: deliveryCompanies.rate,
          openedFee: deliveryCompanies.openedFee,
        })
        .from(deliveryCompanies)
        .where(eq(deliveryCompanies.id, input.companyId));
      if (!company) return { error: "That delivery company no longer exists." };
      const by: By = { company, timezone: input.timezone, user: input.user };
      // Correcting a journey (opening a cancelled order again, or calling a
      // delivered one cancelled) is the System Admin's alone, here as on
      // the order page.
      const file = { shipments, fileName: input.fileName, admin: input.user.role === "admin" };

      const act = input.act;
      if (act) {
        const before = await study(tx, file, company, act.type === "fix", input.timezone);
        if (act.type === "fix") {
          const fix = before.fixes.get(act.orderId);
          if (!fix || fix.to !== act.to) {
            return { error: "That order has changed since the file was read. Have a look at it again." };
          }
          await applyFix(tx, fix, by);
          await keepTheirWord(tx, [fix]);
        } else {
          const line = before.keyed.get(act.key);
          if (!line) return { error: "That line is no longer in the file. Choose the file again." };
          await setIgnored(tx, line, act.type === "ignore", by);
        }
        return (await study(tx, file, company, false, input.timezone)).plan;
      }

      const { plan, moves, seen } = await study(tx, file, company, input.apply, input.timezone);
      if (!input.apply) return plan;
      // Orders changed since the pop-up was put together: nothing is done,
      // and it shows how things stand now.
      if (input.stamp && input.stamp !== plan.stamp) return { ...plan, behind: true };

      await applyMoves(tx, moves, by);
      // Every order in the file keeps what they said about it.
      await keepTheirWord(tx, seen);

      await tx.insert(deliveryStatusUploads).values({
        companyId: company.id,
        companyName: company.name,
        fileName: input.fileName.slice(0, 200),
        shipments: shipments.length,
        matched: plan.matched,
        changed: plan.changed,
        uploadedBy: input.user.id,
        uploadedByName: input.user.name,
      });
      const said = plan.moves
        .map((group) => `${group.lines.length} ${group.key === "portal" ? "created in delivery system" : group.key === "opened" ? "open and cancel" : group.key === "returned" ? "return" : group.key === "details" ? "details put right" : group.key}`)
        .join(", ");
      await tx.insert(auditLog).values({
        userId: input.user.id,
        userName: input.user.name,
        area: "orders",
        action: "orders.delivery_status_upload",
        subject: "Delivery Status",
        summary: (
          `Uploaded ${company.name}'s file (${input.fileName}): ${shipments.length} shipments, ${plan.matched} matched to orders, ` +
          (plan.changed
            ? `${plan.changed} ${plan.changed === 1 ? "order" : "orders"} brought up to date (${said})`
            : "no order needed changing")
        ).slice(0, 1000),
      });
      return { ...plan, applied: true };
    });
  } catch (err) {
    // An order that can't be marked as asked says why.
    if (err instanceof StockError) return { error: err.message };
    throw err;
  }
}

// A line that needs a look, with what it is ignored by.
type Keyed = { note: NoteKey; subject: string; said: string; line: PlanLine; orderId: string | null };

const noMoves = (): Record<StatusMove, Moved[]> => ({
  portal: [],
  dispatched: [],
  delivered: [],
  cancelled: [],
  opened: [],
  returned: [],
  details: [],
});

const isFo = sql`o.tracking_number ~* '^FO[0-9]{1,12}$'`;
// The number an order's FO number stands for; nothing for one without.
const foOf = (table: "o" | "p") =>
  sql`case when ${sql.raw(table)}.tracking_number ~* '^FO[0-9]{1,12}$' then substring(${sql.raw(table)}.tracking_number from 3)::numeric end`;
const among = (numbers: string[]) =>
  sql.join(
    numbers.map((n) => sql`${n}::numeric`),
    sql`, `,
  );

// Which of their lines says where an order's parcel is now. A booking they
// cancelled says nothing while there is another line (it was booked again);
// a delivery stands, whatever else there is; otherwise the latest line is
// the parcel's last word (a parcel that came back and was sent again is on
// its way again).
function lastWord(rows: Shipment[]) {
  // (A spare booking of an order they hold another parcel for says nothing.)
  const real = rows.filter((row) => !row.spare);
  const telling = real.length > 0 ? real : rows;
  const live = telling.filter((row) => courierKind(row.status) !== "cancelled");
  const lines = live.length > 0 ? live : telling;
  const latest = [...lines].sort(
    (a, b) =>
      (b.day ?? "").localeCompare(a.day ?? "") ||
      b.tracking.localeCompare(a.tracking, "en", { numeric: true }),
  );
  return { lines, their: latest.find((row) => courierKind(row.status) === "delivered") ?? latest[0] };
}

// Sets the file against the orders as they are right now.
async function study(
  tx: Tx,
  file: { shipments: Shipment[]; fileName: string; admin: boolean },
  company: Company,
  lock: boolean,
  timezone: string,
) {
  // A line that says nothing about where the parcel is tells us nothing.
  const lines = file.shipments.filter((one) => one.status.trim() !== "" && one.status !== "—");
  const numbers = [...new Set(lines.flatMap((one) => one.number ?? []))];
  // An exchange they booked by hand has no FO number, only the tracking
  // number of the shipment it exchanges: that shipment's line says which
  // order was exchanged, and the exchange is the order made for it here.
  const numberOfTracking = new Map<string, string>();
  for (const one of lines) {
    if (one.number !== null && one.tracking && !one.back) numberOfTracking.set(one.tracking, one.number);
  }
  const exchangedNumber = (one: Shipment) =>
    one.number === null && one.exchangeOf ? (numberOfTracking.get(one.exchangeOf) ?? null) : null;
  const exchanged = [...new Set(lines.flatMap((one) => exchangedNumber(one) ?? []))];
  const found = numbers.length
    ? [
        ...(await tx.execute<Found>(sql`
          select o.id, o.number, o.tracking_number as ref, o.status,
            (${foOf("o")})::text as n,
            c.name as customer, o.exchange_of_id as "exchangeOfId",
            o.dispatched_at::text as "dispatchedAt",
            o.courier_status as "courierStatus", o.courier_kind as "courierKind",
            o.courier_day::text as "courierDay",
            o.rider_id as "riderId", o.rider_name as "riderName",
            o.delivery_company_id as "companyId",
            (select d.name from delivery_companies d where d.id = o.delivery_company_id) as "companyName",
            o.payment, o.cod_amount as "codAmount",
            exists (
              select 1 from orders x where x.exchange_of_id = o.id and x.status <> 'cancelled'
            ) as exchanged,
            exists (
              select 1 from delivery_receipt_lines l
              join delivery_receipts r on r.id = l.receipt_id
              where l.order_id = o.id and r.accepted_at is not null
            ) as settled,
            (
              select array_agg(distinct r.company_id::text) from delivery_receipt_lines l
              join delivery_receipts r on r.id = l.receipt_id
              where l.order_id = o.id and r.accepted_at is not null
            ) as "settledBy",
            (o.created_at at time zone ${timezone})::date::text as "createdDay",
            (o.delivered_at at time zone ${timezone})::date::text as "deliveredDay",
            (o.returned_at at time zone ${timezone})::date::text as "returnedDay",
            o.delivery_charge is null as "noCharge"
          from orders o
          join customers c on c.id = o.customer_id
          where (${isFo} and ${foOf("o")} in (${among(numbers)}))
            ${
              exchanged.length
                ? sql`or (o.status <> 'cancelled' and o.exchange_of_id in (
                    select p.id from orders p where ${foOf("p")} in (${among(exchanged)})))`
                : sql``
            }
          order by o.id
          ${lock ? sql`for update of o` : sql``}`)),
      ]
    : [];
  // What someone chose not to be told about again.
  const ignoredNow = new Map(
    (
      await tx
        .select({
          subject: deliveryStatusIgnored.subject,
          note: deliveryStatusIgnored.note,
          said: deliveryStatusIgnored.said,
        })
        .from(deliveryStatusIgnored)
        .where(eq(deliveryStatusIgnored.companyId, company.id))
    ).map((row) => [`${row.note}:${row.subject}`, row.said]),
  );

  // Their lines for each FO number: the parcels on their way out, and the
  // return pick-ups (which say nothing about the order's own way out).
  const byNumber = new Map<string, Shipment[]>();
  const backByNumber = new Map<string, Shipment[]>();
  for (const one of lines) {
    if (one.number === null) continue;
    const list = one.back ? backByNumber : byNumber;
    list.set(one.number, [...(list.get(one.number) ?? []), one]);
  }
  const orderOfNumber = new Map<string, Found>();
  for (const order of found) {
    if (order.n !== null && (byNumber.has(order.n) || backByNumber.has(order.n))) orderOfNumber.set(order.n, order);
  }
  // The lines of exchanges booked by hand, by the order each one is. Only
  // where the order that was exchanged has one exchange here, and that
  // exchange has no line of its own in the file.
  const linked = new Map<string, Shipment[]>();
  for (const one of lines) {
    const number = exchangedNumber(one);
    const first = number === null ? undefined : orderOfNumber.get(number);
    if (!first) continue;
    const exchanges = found.filter((order) => order.exchangeOfId === first.id && order.status !== "cancelled");
    if (exchanges.length !== 1) continue;
    const [exchange] = exchanges;
    if (exchange.n !== null && byNumber.has(exchange.n)) continue;
    linked.set(exchange.id, [...(linked.get(exchange.id) ?? []), one]);
  }
  // The lines of theirs that an order answers to.
  const answered = new Set<Shipment>([...linked.values()].flat());

  const moves = noMoves();
  const planned: Record<StatusMove, PlanLine[]> = {
    portal: [],
    dispatched: [],
    delivered: [],
    cancelled: [],
    opened: [],
    returned: [],
    details: [],
  };
  const notes: Record<NoteKey, PlanLine[]> = {
    conflict: [],
    notPicked: [],
    ownRider: [],
    twice: [],
    cod: [],
    pickup: [],
    notInFile: [],
    notOurs: [],
  };
  const ignored: PlanLine[] = [];
  const keyed = new Map<string, Keyed>();
  const fixes = new Map<string, Fix>();
  // What they said about every order of ours in the file, changed or not.
  const seen: Moved[] = [];
  // The orders their file says something about.
  const spoken = new Set<string>();
  let same = 0;
  let matched = 0;

  // A line that needs a look: listed, unless it was ignored while their
  // file said this very thing. (A shipment that is not ours stays ignored
  // whatever they say about it.)
  const note = (
    key: NoteKey,
    subject: string,
    said: string,
    line: PlanLine,
    orderId: string | null,
    fix?: Fix,
  ) => {
    const name = `${key}:${subject}`;
    line.key = name;
    keyed.set(name, { note: key, subject, said, line, orderId });
    const before = ignoredNow.get(name);
    if (before !== undefined && (key === "notOurs" || before === said)) {
      ignored.push(line);
      return;
    }
    if (fix) {
      line.fix = fix.to;
      fixes.set(fix.order.id, fix);
    }
    notes[key].push(line);
  };

  // (Locked in one fixed order; shown by order number.)
  found.sort((a, b) => a.number - b.number);
  for (const order of found) {
    const own = order.n === null ? [] : (byNumber.get(order.n) ?? []);
    const rows = own.length > 0 ? own : (linked.get(order.id) ?? []);
    const pickups = order.n === null ? [] : (backByNumber.get(order.n) ?? []);
    if (rows.length === 0 && pickups.length === 0) continue;
    matched++;
    spoken.add(order.id);
    const name = orderName(order.ref, order.number);
    const here = stageName[order.status] ?? order.status;
    const { lines: telling, their }: { lines: Shipment[]; their: Shipment } =
      rows.length > 0 ? lastWord(rows) : { lines: [], their: pickups[0] };
    const kind = courierKind(their.status);
    // Several lines that do not say the same thing: an order is never
    // cancelled on the word of one of them.
    const said = [...new Set(telling.map((row) => row.status))];
    const mixed = new Set(telling.map((row) => courierKind(row.status))).size > 1;
    // Everything their file says about the order: a line that was ignored
    // comes back when this changes.
    const word = [...new Set(rows.map((row) => row.status))].sort().join(" | ");
    const line = (text?: string, of: Shipment = their, was = here): PlanLine => ({
      order: name,
      orderId: order.id,
      customer: order.customer,
      was,
      their: wording(of),
      day: of.day,
      note: text,
    });
    const moved: Moved = { order, their, kind };

    // An order that went out with one of our own riders is no delivery
    // company's: their file never changes it. It is listed while they have
    // a parcel for it too, so one of the two can be called off.
    if (order.riderId) {
      if (rows.length === 0 || kind === "cancelled" || kind === "returned" || kind === "opened") {
        same++;
        continue;
      }
      const rider = order.riderName ? `your own rider (${order.riderName})` : "your own rider";
      note(
        "ownRider",
        order.id,
        word,
        line(
          kind === "waiting"
            ? `${name} is with ${rider}, but it is still booked with them. Ask them to cancel it, so it is not picked up and charged. Not changed.`
            : kind === "delivered"
              ? `${name} is with ${rider} in your system, but they say they delivered it. Check who really delivered it, and correct the order. Not changed.`
              : `${name} is with ${rider} in your system, but they say they have the parcel. Check who really has it, and correct the order. Not changed.`,
          their,
          `${here}, with your rider`,
        ),
        order.id,
      );
      continue;
    }

    // An order that is on its way with another delivery company here: this
    // file's line is of an old booking with them, and never changes it (a
    // booking they called off must not cancel an order that someone else is
    // delivering). It is listed while they still have a live parcel for it.
    const stillOut = order.status === "confirmed" || order.status === "packed" || order.status === "shipped";
    if (stillOut && order.companyId !== null && order.companyId !== company.id) {
      if (rows.length === 0 || kind === "cancelled" || kind === "returned" || kind === "opened") {
        same++;
        continue;
      }
      const other = order.companyName ?? "another delivery company";
      note(
        "conflict",
        order.id,
        word,
        line(
          kind === "waiting"
            ? `${name} is with ${other} in your system, but it is still booked with them too. Ask them to cancel it, so it is not picked up and charged. Not changed.`
            : kind === "delivered"
              ? `${name} is with ${other} in your system, but they say they delivered it. Check who really delivered it, and correct the order. Not changed.`
              : `${name} is with ${other} in your system, but they say they have the parcel. Check who really has it, and correct the order. Not changed.`,
          their,
          `${here}, with ${other}`,
        ),
        order.id,
      );
      continue;
    }

    // They are collecting it from the customer, and here it is simply
    // delivered: a return nobody wrote down. (Not for an exchange, whose
    // pick-up brings back the pieces that were exchanged.)
    if (pickups.length > 0 && order.status === "delivered" && !order.exchangeOfId && !order.exchanged) {
      const pickup = pickups[0];
      note(
        "pickup",
        order.id,
        [...new Set(pickups.map((row) => row.status))].sort().join(" | "),
        line(
          `They are collecting ${name} back from the customer (${pickup.tracking || "a return pick-up"}). If the customer is sending it back, create a return on the order.`,
          pickup,
        ),
        order.id,
      );
    }
    if (rows.length === 0) {
      // Only a return pick-up: nothing about the order's own way out.
      same++;
      continue;
    }

    // More than one parcel that could end at the customer's door.
    const live = liveLines(rows, (row) => courierKind(row.status));
    if (live.length > 1) {
      const which = [...new Set(live.map((row) => row.tracking).filter(Boolean))];
      note(
        "twice",
        order.id,
        String(live.length),
        line(
          `${name} is in their file ${live.length} times${which.length > 1 ? ` (${which.join(", ")})` : ""}. Ask them to remove the extra one, so it is not delivered or charged twice.`,
        ),
        order.id,
      );
    }
    seen.push(moved);
    const open = order.status === "new" || order.status === "confirmed" || order.status === "packed";
    const move = (key: StatusMove) => {
      moves[key].push(moved);
      planned[key].push(line());
    };
    // The order is already where their file has it. What may still be wrong
    // on it, and would put it in the wrong place in the reports, is put
    // right: no delivery company, or (when their own accepted statement
    // covers it) another one; the day it was delivered, where their file
    // gives that very day; no delivery charge.
    const agrees = () => {
      const delivered = kind === "delivered" && (order.status === "delivered" || order.status === "returned");
      const left = order.status !== "cancelled" || order.dispatchedAt !== null;
      const paidBy = order.settledBy ?? [];
      const details: Details = {};
      const say: string[] = [];
      if (order.companyId === null ? left : delivered && order.companyId !== company.id) {
        const other = order.companyName ?? "another delivery company";
        if (
          order.companyId === null
            ? paidBy.every((id) => id === company.id)
            : paidBy.includes(company.id) && !paidBy.includes(order.companyId)
        ) {
          details.company = true;
          say.push(
            order.companyId === null
              ? `It has no delivery company: it is put under ${company.name}.`
              : `It is under ${other}, but ${company.name} delivered it and its statement covers it: it is put under ${company.name}.`,
          );
        } else {
          conflict(
            order.companyId === null
              ? `${name} has no delivery company in your system, and another company's statement covers it. Check who really delivered it. Not changed.`
              : `${name} is under ${other} in your system, but ${company.name} says they delivered it. If they are right, put it under ${company.name}. Not changed.`,
            order.companyId !== null && "details",
            { company: true },
          );
          return;
        }
      }
      const day = their.acted;
      if (
        delivered &&
        day &&
        order.deliveredDay !== null &&
        order.deliveredDay !== day &&
        day >= order.createdDay &&
        (order.returnedDay === null || day <= order.returnedDay)
      ) {
        details.day = day;
        say.push(`Delivered on ${day}, not ${order.deliveredDay}.`);
      }
      if (delivered && order.deliveredDay !== null && order.noCharge) {
        details.charge = true;
        say.push(`It has no delivery charge: ${formatMoney(their.charge ?? company.rate)} is recorded.`);
      }
      if (say.length === 0) {
        same++;
        return;
      }
      moves.details.push({ ...moved, details });
      planned.details.push(line(say.join(" ")));
    };
    // The two sides disagree: what the order can be marked as on their
    // word, where that is a plain step. (Not for an order a statement has
    // settled, nor back out of a cancelled exchange: those are put right on
    // the order itself.)
    const conflict = (text: string, to?: StatusMove | false, details?: Details) =>
      note(
        "conflict",
        order.id,
        word,
        line(text),
        order.id,
        to && !order.settled ? { ...moved, to, details } : undefined,
      );
    // A cancelled order opened again, or a delivered one called cancelled.
    const corrects = file.admin;
    // A delivered order that was exchanged: its parcel is on the move again
    // because the exchange brings its pieces back. Nothing to put right.
    const comingBack = order.status === "delivered" && order.exchanged;
    // They would take another amount at the door than the order says, and
    // there is still time to have it corrected.
    const ourCod = order.payment === "cod" || order.exchangeOfId ? Number(order.codAmount) : 0;
    const atDoor = their.door ?? their.cod;
    if (
      (open || order.status === "shipped") &&
      (kind === "waiting" || kind === "out") &&
      atDoor !== null &&
      Math.abs(atDoor - ourCod) > 0.005
    ) {
      note(
        "cod",
        order.id,
        atDoor.toFixed(2),
        line(
          `COD: you have ${formatMoney(ourCod)}, they have ${formatMoney(atDoor)}${their.door ? " (their driver also collects their delivery fee from the customer)" : ""}. Ask them to correct it before it is delivered.`,
        ),
        order.id,
      );
    }

    if (kind === "waiting") {
      if (order.status === "new") move("portal");
      else if (order.status === "shipped") {
        note(
          "notPicked",
          order.id,
          word,
          line("You have it as Dispatched, but they have not picked it up yet. Not changed."),
          order.id,
          { ...moved, to: "portal" },
        );
      } else if (open || comingBack) agrees();
      else if (order.status === "cancelled") {
        conflict(
          `You have it as Cancelled, but it is still booked with them (“${their.status}”). Ask them to cancel it, so it is not picked up. Not changed.`,
        );
      } else conflict(`You have it as ${here}, they say “${their.status}”. Not changed.`);
    } else if (kind === "out") {
      if (open) move("dispatched");
      else if (order.status === "shipped" || comingBack) agrees();
      else if (order.status === "cancelled") {
        conflict(
          `You have it as Cancelled, but they still have the parcel (“${their.status}”). Ask them to send it back` +
            (order.exchangeOfId || !corrects ? "" : "; if it is still going to the customer, mark it as Dispatched") +
            ". Not changed.",
          !order.exchangeOfId && corrects ? "dispatched" : false,
        );
      } else {
        conflict(
          `You have it as ${here}, they say “${their.status}”. Not changed.`,
          order.status === "delivered" ? "dispatched" : false,
        );
      }
    } else if (kind === "delivered") {
      if (open || order.status === "shipped") move("delivered");
      // (Returned: it was delivered first, and came back afterwards.)
      else if (order.status === "delivered" || order.status === "returned") agrees();
      else {
        conflict(
          `You have it as Cancelled, they say “${their.status}”. Not changed.`,
          !order.exchangeOfId && corrects && "delivered",
        );
      }
    } else {
      // Cancelled with them, refused at the door, or on its way back.
      // (The line of an exchange they booked by hand is matched by its
      // tracking number alone: an order is not cancelled on that.)
      const unsure = mixed || own.length === 0;
      if ((open || order.status === "shipped") && unsure) {
        conflict(
          mixed
            ? `${name} is in their file with different statuses (${said.map((one) => `“${one}”`).join(", ")}). Not changed: open the order and decide.`
            : `They say “${their.status}” of the exchange they booked by hand for ${name}. Not changed: open the order and decide.`,
          kind,
        );
      } else if (open || order.status === "shipped") move(kind);
      else if (order.status === "cancelled" || order.status === "returned" || comingBack) agrees();
      else {
        conflict(
          `You have it as Delivered, they say “${their.status}”. Not changed: if the customer is sending it back, create a return on the order.`,
          corrects && kind,
        );
      }
    }
  }

  // Orders that should be with them, of which their file says nothing. (An
  // order with no company yet goes with the only one there is; one with a
  // rider of our own is not theirs to list.)
  const withThem = await tx.execute<{ id: string; number: number; ref: string | null; status: string; customer: string }>(sql`
    select o.id, o.number, o.tracking_number as ref, o.status, c.name as customer
    from orders o
    join customers c on c.id = o.customer_id
    where o.status in ('confirmed', 'packed', 'shipped') and o.rider_id is null
      and (o.delivery_company_id = ${company.id}
        or (o.delivery_company_id is null and (select count(*) from delivery_companies where active) = 1))
    order by o.number`);
  for (const order of withThem) {
    if (spoken.has(order.id)) continue;
    const name = orderName(order.ref, order.number);
    const here = stageName[order.status] ?? order.status;
    note(
      "notInFile",
      order.id,
      "",
      {
        order: name,
        orderId: order.id,
        customer: order.customer,
        was: here,
        their: "Not in their file",
        day: null,
        note:
          order.status === "shipped"
            ? "You have it as Dispatched, but their file has no such shipment."
            : "You have it as created in their system, but their file has no such shipment.",
      },
      order.id,
    );
  }

  // Shipments of theirs that no order answers to.
  for (const one of lines) {
    if (one.number !== null && orderOfNumber.has(one.number)) continue;
    if (answered.has(one)) continue;
    const subject = [one.tracking, one.ref].filter(Boolean).join("/");
    const line: PlanLine = {
      order: one.ref || one.tracking || "no FO number",
      orderId: null,
      customer: one.name,
      was: "—",
      their: wording(one),
      day: one.day,
      note:
        one.number !== null
          ? `${one.ref} is not an order in the system.`
          : one.ref
            ? `“${one.ref}” is not an FO number, so this shipment can't be matched to an order.`
            : one.exchangeOf
              ? `An exchange they booked by hand (for ${one.exchangeOf}), with no FO number. No single exchange of that order was found here: open the exchange order and mark it yourself.`
              : "Their file gives this shipment no FO number, so it can't be matched to an order.",
    };
    if (subject) note("notOurs", subject, "", line, null);
    else notes.notOurs.push(line);
  }

  const changed = Object.values(moves).reduce((sum, list) => sum + list.length, 0);
  // What an upload would do, in one word: "Update the orders" does only
  // what the pop-up showed.
  const stamp = createHash("sha256")
    .update(moveOrder.map((key) => key + ":" + moves[key].map((one) => one.order.id).join(",")).join("|"))
    .digest("hex")
    .slice(0, 24);
  const plan: StatusPlan = {
    company: company.name,
    fileName: file.fileName,
    shipments: file.shipments.length,
    matched,
    same,
    moves: moveOrder.map((key) => ({ key, lines: planned[key] })).filter((group) => group.lines.length > 0),
    changed,
    notes: noteOrder.map((key) => ({ key, lines: notes[key] })).filter((group) => group.lines.length > 0),
    ignored,
    applied: false,
    stamp,
  };
  return { plan, moves, seen, fixes, keyed };
}

// Every order keeps what their file said about it, and the day they give.
async function keepTheirWord(tx: Tx, seen: Moved[]) {
  for (const part of chunks(seen)) {
    await tx.execute(sql`
      update orders o set
        courier_status = v.status,
        -- (A parcel refused at the door stays one, once it is on its way back.)
        courier_kind = case
          when o.courier_kind = 'opened' and v.kind = 'returned' and o.status = 'cancelled' then 'opened'
          else v.kind end,
        courier_day = v.day::date, courier_at = now()
      from (values ${sql.join(
        part.map(
          (one) =>
            sql`(${one.order.id}::uuid, ${wording(one.their).slice(0, 120)}::text, ${one.kind}::text, ${one.kind === "cancelled" ? stepDay(one.their) : one.their.day}::text)`,
        ),
        sql`, `,
      )}) as v(id, status, kind, day)
      where o.id = v.id`);
  }
}

// "Ignore" on a line of the pop-up, and "Stop ignoring".
async function setIgnored(tx: Tx, line: Keyed, ignore: boolean, by: By) {
  const { company, user } = by;
  if (ignore) {
    await tx
      .insert(deliveryStatusIgnored)
      .values({
        companyId: company.id,
        subject: line.subject,
        note: line.note,
        said: line.said,
        ignoredBy: user.id,
        ignoredByName: user.name,
      })
      .onConflictDoUpdate({
        target: [deliveryStatusIgnored.companyId, deliveryStatusIgnored.subject, deliveryStatusIgnored.note],
        set: { said: line.said, ignoredBy: user.id, ignoredByName: user.name, createdAt: sql`now()` },
      });
  } else {
    await tx
      .delete(deliveryStatusIgnored)
      .where(
        and(
          eq(deliveryStatusIgnored.companyId, company.id),
          eq(deliveryStatusIgnored.subject, line.subject),
          eq(deliveryStatusIgnored.note, line.note),
        ),
      );
  }
  const what =
    line.note === "notOurs"
      ? `the shipment ${line.line.order} in ${company.name}'s file, which no order answers to`
      : line.note === "twice"
        ? `that it is in ${company.name}'s file ${line.said} times`
        : line.note === "cod"
          ? `that ${company.name}'s file has another COD for it (${formatMoney(line.said)})`
          : line.note === "pickup"
            ? `that ${company.name}'s file has a return pick-up for it`
            : line.note === "notInFile"
              ? `that it is with ${company.name} here, but not in their file`
              : `that ${company.name}'s file says “${line.line.their}” while it is ${line.line.was} here`;
  await tx.insert(auditLog).values({
    userId: user.id,
    userName: user.name,
    area: "orders",
    action: ignore ? "order.status_ignored" : "order.status_not_ignored",
    subject: line.orderId ? `Order ${line.line.order}` : "Delivery Status",
    summary: `${ignore ? "Chose to ignore" : "No longer ignores"} ${what}`.slice(0, 1000),
    orderId: line.orderId,
  });
}

// The name of the order that replaced this one in an exchange, if there is
// one that was not cancelled.
async function liveExchange(tx: Tx, orderId: string) {
  const [next] = await tx
    .select({ number: orders.number, ref: orders.trackingNumber })
    .from(orders)
    .where(and(eq(orders.exchangeOfId, orderId), ne(orders.status, "cancelled")))
    .limit(1);
  return next ? orderName(next.ref, next.number) : null;
}

// "Mark as …" on a line where the two sides disagree: the order is put
// where their file has it, the way correcting it on the order page would.
async function applyFix(tx: Tx, fix: Fix, by: By) {
  const { company, timezone, user } = by;
  const { order, their, to } = fix;
  const name = orderName(order.ref, order.number);
  const dated = (day: string | null) =>
    sql`least(now(), greatest(${orders.createdAt}, coalesce((${day}::date + time '12:00') at time zone ${timezone}, now())))`;
  const word = `as ${company.name}'s file says “${their.status}”${their.day ? ` on ${their.day}` : ""}`;
  const record = (action: string, summary: string) =>
    tx.insert(auditLog).values({
      userId: user.id,
      userName: user.name,
      area: "orders",
      action,
      subject: `Order ${name}`,
      summary: `${summary}, ${word}`.slice(0, 1000),
      orderId: order.id,
    });
  const cancels = to === "cancelled" || to === "opened" || to === "returned";

  // Only the delivery company was wrong: it is put under the one whose file
  // says it delivered it.
  if (to === "details") {
    await applyMoves(tx, { ...noMoves(), details: [fix] }, by);
    return;
  }

  // Not delivered yet: cancelled like any other order their file cancels.
  if (cancels && order.status !== "delivered") {
    await applyMoves(tx, { ...noMoves(), [to]: [fix] }, by);
    return;
  }

  if (to === "portal") {
    // Dispatched here, still to be picked up there.
    await tx.update(orders).set({ status: "confirmed", dispatchedAt: null }).where(eq(orders.id, order.id));
    await record("order.steps_undone", "Moved back from Dispatched to In portal");
    return;
  }

  if (order.status === "delivered") {
    // A delivered order that was exchanged, or whose pieces have started
    // coming back, stays delivered: its money and stock are settled.
    const swapped = await liveExchange(tx, order.id);
    const [settledItem] = await tx
      .select({ id: orderItems.id })
      .from(orderItems)
      .where(and(eq(orderItems.orderId, order.id), inArray(orderItems.backState, ["stock", "discarded"])))
      .limit(1);
    if (swapped || settledItem) {
      throw new StockError(
        swapped
          ? `${name} was exchanged with ${swapped}, so it has to stay delivered.`
          : `Pieces of ${name} have already come back, so it has to stay delivered.`,
      );
    }
    await forgetKept(tx, order.id);
    if (cancels) {
      // In truth it never reached the customer: it is on its way back.
      const fee = to === "opened" ? company.openedFee : null;
      await tx
        .update(orders)
        .set({
          status: "cancelled",
          cancelledAt: dated(stepDay(their)),
          cancelFee: fee,
          deliveredAt: null,
          deliveryCharge: null,
          deliveryCompanyId: sql`coalesce(${orders.deliveryCompanyId}, ${company.id}::uuid)`,
        })
        .where(eq(orders.id, order.id));
      // A cancelled exchange brings nothing back from the order it replaced.
      if (order.exchangeOfId) await undoExchange(tx, order.id, order.exchangeOfId);
      await record(
        "order.corrected",
        "Corrected the journey: Delivered → Cancelled" +
          (fee && Number(fee) > 0 ? `, ${formatMoney(fee)} charged for the opened parcel` : "") +
          "; its pieces are on their way back",
      );
    } else {
      await tx
        .update(orders)
        .set({ status: "shipped", deliveredAt: null, deliveryCharge: null })
        .where(eq(orders.id, order.id));
      await record("order.steps_undone", "Moved back from Delivered to Dispatched");
    }
    return;
  }

  // Cancelled here, but the parcel is with them (or with the customer): the
  // order is open again, and the pieces put back into stock for it come out
  // again. Like a new order, it may be for pieces that are no longer there:
  // the stock then goes below zero by those.
  const items = await tx.select().from(orderItems).where(eq(orderItems.orderId, order.id)).for("update");
  let takenOut = 0;
  let notThere = 0;
  for (const item of [...items].sort((a, b) => a.variantId.localeCompare(b.variantId) || a.id.localeCompare(b.id))) {
    if (item.backState !== "stock") continue;
    const after = await changeStock(tx, {
      variantId: item.variantId,
      change: -item.quantity,
      reason: "sale",
      note: `Order ${name}: journey corrected`,
      orderId: order.id,
      userId: user.id,
      short: true,
    });
    notThere += piecesShort(item.quantity, after);
    takenOut += item.quantity;
  }
  await tx
    .update(orderItems)
    .set({ backState: null, backAt: null, backFor: null, backReturn: false })
    .where(eq(orderItems.orderId, order.id));
  const reached = to === "delivered";
  // What they charge for it, as their file says; else the agreed rate.
  const charge = (their.charge ?? Number(company.rate)).toFixed(2);
  await tx
    .update(orders)
    .set({
      status: reached ? "delivered" : "shipped",
      cancelledAt: null,
      cancelFee: null,
      cancelReason: null,
      cancelNote: null,
      portalAt: sql`coalesce(${orders.portalAt}, ${dated(handedDay(their))})`,
      dispatchedAt: sql`coalesce(${orders.dispatchedAt}, ${dated(handedDay(their))})`,
      deliveredAt: reached ? dated(stepDay(their)) : null,
      deliveryCompanyId: company.id,
      deliveryCharge: reached ? charge : null,
      refundSentAt: null,
    })
    .where(eq(orders.id, order.id));
  await record(
    "order.corrected",
    `Corrected the journey: Cancelled → ${reached ? `Delivered: delivery charge ${formatMoney(charge)}` : "Dispatched"}` +
      (takenOut > 0
        ? `; ${takenOut} ${takenOut === 1 ? "piece" : "pieces"} taken out of stock again` +
          (notThere > 0 ? ` (${notThere} of them not in stock)` : "")
        : ""),
  );
}

async function applyMoves(tx: Tx, moves: Record<StatusMove, Moved[]>, by: By) {
  const { company, timezone, user } = by;
  // The day a step is dated: the day in their file (at noon, in the
  // business's time zone), never before the order was taken or after now.
  const dated = (day: string | null) =>
    sql`least(now(), greatest(${orders.createdAt}, coalesce((${day}::date + time '12:00') at time zone ${timezone}, now())))`;
  const from = `from ${company.name}'s file`;
  const history: (typeof auditLog.$inferInsert)[] = [];
  const record = (one: Moved, action: string, summary: string) =>
    history.push({
      userId: user.id,
      userName: user.name,
      area: "orders",
      action,
      subject: `Order ${orderName(one.order.ref, one.order.number)}`,
      summary: `${summary} ${from}: they say “${one.their.status}”${one.their.day ? ` on ${one.their.day}` : ""}`.slice(0, 1000),
      orderId: one.order.id,
    });

  for (const one of moves.portal) {
    await tx
      .update(orders)
      .set({
        status: "confirmed",
        portalAt: sql`coalesce(${orders.portalAt}, ${dated(handedDay(one.their))})`,
        deliveryCompanyId: company.id,
        awbExportedAt: null,
        awbExportedByName: null,
        awbCompanyId: null,
      })
      .where(eq(orders.id, one.order.id));
    record(one, "order.portal", `Created in the delivery portal (${company.name}),`);
  }

  for (const one of moves.dispatched) {
    await tx
      .update(orders)
      .set({
        status: "shipped",
        portalAt: sql`coalesce(${orders.portalAt}, ${dated(handedDay(one.their))})`,
        dispatchedAt: sql`coalesce(${orders.dispatchedAt}, ${dated(handedDay(one.their))})`,
        deliveryCompanyId: company.id,
        // (A parcel that went out is no longer on hold for packing.)
        packHoldAt: null,
        packHoldByName: null,
        awbExportedAt: null,
        awbExportedByName: null,
        awbCompanyId: null,
      })
      .where(eq(orders.id, one.order.id));
    record(one, "order.dispatched", "Marked as dispatched");
  }

  for (const one of moves.delivered) {
    // What they charge for it, as their file says; else the agreed rate.
    const charge = (one.their.charge ?? Number(company.rate)).toFixed(2);
    await tx
      .update(orders)
      .set({
        status: "delivered",
        portalAt: sql`coalesce(${orders.portalAt}, ${dated(handedDay(one.their))})`,
        dispatchedAt: sql`coalesce(${orders.dispatchedAt}, ${dated(handedDay(one.their))})`,
        deliveredAt: sql`coalesce(${orders.deliveredAt}, ${dated(stepDay(one.their))})`,
        deliveryCompanyId: company.id,
        deliveryCharge: sql`coalesce(${orders.deliveryCharge}, ${charge}::numeric)`,
        packHoldAt: null,
        packHoldByName: null,
        awbExportedAt: null,
        awbExportedByName: null,
        awbCompanyId: null,
      })
      .where(eq(orders.id, one.order.id));
    record(one, "order.delivered", `Marked as delivered, delivery charge ${formatMoney(charge)},`);
  }

  for (const one of [...moves.cancelled, ...moves.opened, ...moves.returned]) {
    // Did the parcel leave the building? It did if it was dispatched here,
    // if it is coming back, or if a driver already went out with it.
    const wasOut =
      one.order.dispatchedAt !== null || one.kind !== "cancelled" || (one.their.attempts ?? 0) > 0;
    const fee = one.kind === "opened" ? company.openedFee : null;
    if (wasOut) {
      await tx
        .update(orders)
        .set({
          status: "cancelled",
          cancelledAt: dated(stepDay(one.their)),
          cancelFee: fee,
          portalAt: sql`coalesce(${orders.portalAt}, ${dated(handedDay(one.their))})`,
          dispatchedAt: sql`coalesce(${orders.dispatchedAt}, ${dated(handedDay(one.their))})`,
          deliveryCompanyId: sql`coalesce(${orders.deliveryCompanyId}, ${company.id}::uuid)`,
          awbExportedAt: null,
          awbExportedByName: null,
          awbCompanyId: null,
        })
        .where(eq(orders.id, one.order.id));
    } else {
      // It never left: its pieces go straight back into stock.
      const items = await tx
        .select()
        .from(orderItems)
        .where(eq(orderItems.orderId, one.order.id))
        .for("update");
      const inOrder = [...items].sort(
        (a, b) => a.variantId.localeCompare(b.variantId) || a.id.localeCompare(b.id),
      );
      for (const item of inOrder) {
        // A piece that was already put back or thrown away is settled.
        if (item.backState === "stock" || item.backState === "discarded") continue;
        await changeStock(tx, {
          variantId: item.variantId,
          change: item.quantity,
          reason: "cancelled",
          note: `Order ${orderName(one.order.ref, one.order.number)}`,
          orderId: one.order.id,
          userId: user.id,
        });
        await tx
          .update(orderItems)
          .set({ backState: "stock", backAt: sql`now()` })
          .where(eq(orderItems.id, item.id));
      }
      await tx
        .update(orders)
        .set({
          status: "cancelled",
          cancelledAt: dated(stepDay(one.their)),
          cancelFee: null,
          awbExportedAt: null,
          awbExportedByName: null,
          awbCompanyId: null,
        })
        .where(eq(orders.id, one.order.id));
    }
    // Nothing of it is "not coming back" any more: every piece that is out
    // is awaited.
    await forgetKept(tx, one.order.id);
    // A cancelled exchange brings nothing back from the order it replaced.
    if (one.order.exchangeOfId) await undoExchange(tx, one.order.id, one.order.exchangeOfId);
    record(
      one,
      "order.cancelled",
      "Marked as cancelled" +
        (fee && Number(fee) > 0 ? `, ${formatMoney(fee)} charged for the opened parcel` : "") +
        (wasOut ? "; its pieces are on their way back," : "; its pieces went back into stock,"),
    );
  }

  // Already where their file has it: only what was missing or wrong on it.
  for (const one of moves.details) {
    const { company: theirs, day, charge } = one.details ?? {};
    const fee = (one.their.charge ?? Number(company.rate)).toFixed(2);
    await tx
      .update(orders)
      .set({
        ...(theirs ? { deliveryCompanyId: company.id } : {}),
        ...(day ? { deliveredAt: dated(day) } : {}),
        ...(charge ? { deliveryCharge: fee } : {}),
      })
      .where(eq(orders.id, one.order.id));
    record(
      one,
      "order.delivery_updated",
      [
        theirs ? `delivery company ${one.order.companyName ?? "none"} → ${company.name}` : "",
        day ? `delivered on ${day} instead of ${one.order.deliveredDay}` : "",
        charge ? `delivery charge ${formatMoney(fee)}` : "",
      ]
        .filter(Boolean)
        .join(", ")
        .replace(/^/, "Put right: ") + ",",
    );
  }

  for (const part of chunks(history)) await tx.insert(auditLog).values(part);
}

// The company a file is most likely from: their tracking numbers start with
// the company's initials ("TD…" for Turbo Dash). Nothing when that is not
// plain.
export function guessCompany<T extends { id: string; name: string }>(shipments: Shipment[], companies: T[]) {
  const prefixes = new Map<string, number>();
  for (const one of shipments) {
    const prefix = /^[A-Z]{2,4}(?=\d)/.exec(one.tracking)?.[0];
    if (prefix) prefixes.set(prefix, (prefixes.get(prefix) ?? 0) + 1);
  }
  const [top] = [...prefixes.entries()].sort((a, b) => b[1] - a[1]);
  if (!top || top[1] < shipments.length / 2) return null;
  const initials = (name: string) =>
    name
      .split(/[^A-Za-z0-9]+/)
      .filter(Boolean)
      .map((word) => word[0].toUpperCase())
      .join("");
  // ("RideNow", written as one word, is "RN" by its capitals.)
  const capitals = (name: string) => name.replace(/[^A-Z]/g, "");
  const fits = companies.filter(
    (company) => initials(company.name) === top[0] || capitals(company.name) === top[0],
  );
  return fits.length === 1 ? fits[0] : null;
}

// The last time each company's file was uploaded.
export async function lastUploads() {
  return db
    .selectDistinctOn([deliveryStatusUploads.companyName], {
      id: deliveryStatusUploads.id,
      companyId: deliveryStatusUploads.companyId,
      company: deliveryStatusUploads.companyName,
      fileName: deliveryStatusUploads.fileName,
      shipments: deliveryStatusUploads.shipments,
      matched: deliveryStatusUploads.matched,
      changed: deliveryStatusUploads.changed,
      by: deliveryStatusUploads.uploadedByName,
      at: deliveryStatusUploads.createdAt,
    })
    .from(deliveryStatusUploads)
    .orderBy(deliveryStatusUploads.companyName, sql`${deliveryStatusUploads.createdAt} desc`);
}
