import "server-only";
import { eq, sql } from "drizzle-orm";
import { db, type Tx } from "@/db";
import { auditLog, deliveryCompanies, deliveryStatusUploads, orderItems, orders } from "@/db/schema";
import type { NoteKey, PlanLine, StatusMove, StatusPlan } from "@/lib/delivery-stages";
import type { DeliveryStage } from "@/lib/delivery-stages";
import { formatMoney, orderName } from "@/lib/format";
import { forgetKept, undoExchange } from "@/lib/held-pieces";
import { type Shipment, theirKind } from "@/lib/snapshot";
import { changeStock } from "@/lib/stock";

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
  n: string;
  status: string;
  customer: string;
  exchangeOfId: string | null;
  dispatchedAt: string | null;
  courierStatus: string | null;
  courierKind: string | null;
  courierDay: string | null;
};

const chunks = <T,>(rows: T[], size = 400) =>
  Array.from({ length: Math.ceil(rows.length / size) }, (_, index) =>
    rows.slice(index * size, (index + 1) * size),
  );

// Sets the file against the orders and says what it would do. With `apply`
// it also does it, in one go: either every order is brought up to date or
// (if anything fails) none is.
export async function updateFromFile(
  shipments: Shipment[],
  input: {
    companyId: string;
    fileName: string;
    timezone: string;
    user: { id: string; name: string };
    apply: boolean;
  },
): Promise<StatusPlan | { error: string }> {
  return db.transaction(async (tx) => {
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

    // A line that says nothing about where the parcel is tells us nothing.
    const lines = shipments.filter((one) => one.status.trim() !== "" && one.status !== "—");
    const numbers = [...new Set(lines.flatMap((one) => one.number ?? []))];
    const found = numbers.length
      ? [
          ...(await tx.execute<Found>(sql`
            select o.id, o.number, o.tracking_number as ref, o.status,
              (substring(o.tracking_number from 3)::numeric)::text as n,
              c.name as customer, o.exchange_of_id as "exchangeOfId",
              o.dispatched_at::text as "dispatchedAt",
              o.courier_status as "courierStatus", o.courier_kind as "courierKind",
              o.courier_day::text as "courierDay"
            from orders o
            join customers c on c.id = o.customer_id
            where o.tracking_number ~* '^FO[0-9]{1,12}$'
              and substring(o.tracking_number from 3)::numeric in (${sql.join(
                numbers.map((n) => sql`${n}::numeric`),
                sql`, `,
              )})
            order by o.id
            ${input.apply ? sql`for update of o` : sql``}`)),
        ]
      : [];

    const byNumber = new Map<string, Shipment[]>();
    for (const one of lines) {
      if (one.number === null) continue;
      byNumber.set(one.number, [...(byNumber.get(one.number) ?? []), one]);
    }

    const moves: Record<StatusMove, { order: Found; their: Shipment; kind: CourierKind; line: PlanLine }[]> = {
      portal: [],
      dispatched: [],
      delivered: [],
      cancelled: [],
      opened: [],
      returned: [],
    };
    const notes: Record<NoteKey, PlanLine[]> = { conflict: [], notPicked: [], twice: [], notOurs: [] };
    // What they said about every order of ours in the file, changed or not.
    const seen: { order: Found; their: Shipment; kind: CourierKind }[] = [];
    let same = 0;
    const matched = new Set<string>();

    // (Locked in one fixed order; shown by order number.)
    found.sort((a, b) => a.number - b.number);
    for (const order of found) {
      const rows = byNumber.get(order.n) ?? [];
      if (rows.length === 0) continue;
      matched.add(order.n);
      const name = orderName(order.ref, order.number);
      // The furthest any of their lines has got is what counts. (A shipment
      // they cancelled and booked again is the one they booked again.)
      const rank: Record<CourierKind, number> = {
        cancelled: 0,
        waiting: 1,
        out: 2,
        returned: 3,
        opened: 3,
        delivered: 4,
      };
      const their = [...rows].sort((a, b) => rank[courierKind(b.status)] - rank[courierKind(a.status)])[0];
      const kind = courierKind(their.status);
      // Several lines that do not say the same thing: an order is never
      // cancelled on the word of one of them.
      const said = [...new Set(rows.map((row) => row.status))];
      const mixed = new Set(rows.map((row) => courierKind(row.status))).size > 1;
      const line = (note?: string): PlanLine => ({
        order: name,
        orderId: order.id,
        customer: order.customer,
        was: stageName[order.status] ?? order.status,
        their: their.status,
        day: their.day,
        note,
      });
      if (rows.length > 1) {
        notes.twice.push(
          line(`${name} is in their file ${rows.length} times. Ask them to remove the extra one, so it is not delivered or charged twice.`),
        );
      }
      seen.push({ order, their, kind });
      const open = order.status === "new" || order.status === "confirmed" || order.status === "packed";
      const move = (key: StatusMove) => moves[key].push({ order, their, kind, line: line() });

      if (kind === "waiting") {
        if (order.status === "new") move("portal");
        else if (order.status === "shipped") {
          notes.notPicked.push(line("You have it as Dispatched, but they have not picked it up yet. Not changed."));
        } else if (open) same++;
        else notes.conflict.push(line(`You have it as ${stageName[order.status]}, they say “${their.status}”. Not changed.`));
      } else if (kind === "out") {
        if (open) move("dispatched");
        else if (order.status === "shipped") same++;
        else notes.conflict.push(line(`You have it as ${stageName[order.status]}, they say “${their.status}”. Not changed.`));
      } else if (kind === "delivered") {
        if (open || order.status === "shipped") move("delivered");
        // (Returned: it was delivered first, and came back afterwards.)
        else if (order.status === "delivered" || order.status === "returned") same++;
        else notes.conflict.push(line(`You have it as Cancelled, they say “${their.status}”. Not changed.`));
      } else {
        // Cancelled with them, refused at the door, or on its way back.
        if ((open || order.status === "shipped") && mixed) {
          notes.conflict.push(
            line(
              `${name} is in their file with different statuses (${said.map((one) => `“${one}”`).join(", ")}). Not changed: open the order and decide.`,
            ),
          );
        } else if (open || order.status === "shipped") move(kind);
        else if (order.status === "cancelled" || order.status === "returned") same++;
        else {
          notes.conflict.push(
            line(
              `You have it as Delivered, they say “${their.status}”. Not changed: if the customer is sending it back, create a return on the order.`,
            ),
          );
        }
      }
    }

    // Shipments of theirs that no order answers to.
    for (const one of lines) {
      if (one.number !== null && matched.has(one.number)) continue;
      notes.notOurs.push({
        order: one.ref || one.tracking || "no FO number",
        orderId: null,
        customer: one.name,
        was: "—",
        their: one.status,
        day: one.day,
        note:
          one.number === null
            ? "Their file gives this shipment no FO number, so it can't be matched to an order."
            : `${one.ref} is not an order in the system.`,
      });
    }

    const changed = Object.values(moves).reduce((sum, list) => sum + list.length, 0);
    const moveOrder: StatusMove[] = ["portal", "dispatched", "delivered", "cancelled", "opened", "returned"];
    const noteOrder: NoteKey[] = ["conflict", "notPicked", "twice", "notOurs"];
    const plan: StatusPlan = {
      company: company.name,
      fileName: input.fileName,
      shipments: shipments.length,
      matched: matched.size,
      same,
      moves: moveOrder
        .map((key) => ({ key, lines: moves[key].map((one) => one.line) }))
        .filter((group) => group.lines.length > 0),
      changed,
      notes: noteOrder.map((key) => ({ key, lines: notes[key] })).filter((group) => group.lines.length > 0),
      applied: input.apply,
    };
    if (!input.apply) return plan;

    await applyMoves(tx, moves, { company, timezone: input.timezone, user: input.user });

    // Every order in the file keeps what they said about it.
    for (const part of chunks(seen)) {
      await tx.execute(sql`
        update orders o set
          courier_status = v.status, courier_kind = v.kind, courier_day = v.day::date, courier_at = now()
        from (values ${sql.join(
          part.map(
            (one) =>
              sql`(${one.order.id}::uuid, ${one.their.status.slice(0, 120)}::text, ${one.kind}::text, ${one.their.day}::text)`,
          ),
          sql`, `,
        )}) as v(id, status, kind, day)
        where o.id = v.id`);
    }

    await tx.insert(deliveryStatusUploads).values({
      companyId: company.id,
      companyName: company.name,
      fileName: input.fileName.slice(0, 200),
      shipments: shipments.length,
      matched: matched.size,
      changed,
      uploadedBy: input.user.id,
      uploadedByName: input.user.name,
    });
    const said = plan.moves
      .map((group) => `${group.lines.length} ${group.key === "portal" ? "created in delivery system" : group.key === "opened" ? "open and cancel" : group.key === "returned" ? "return" : group.key}`)
      .join(", ");
    await tx.insert(auditLog).values({
      userId: input.user.id,
      userName: input.user.name,
      area: "orders",
      action: "orders.delivery_status_upload",
      subject: "Delivery Status",
      summary: (
        `Uploaded ${company.name}'s Excel (${input.fileName}): ${shipments.length} shipments, ${matched.size} matched to orders, ` +
        (changed ? `${changed} ${changed === 1 ? "order" : "orders"} brought up to date (${said})` : "no order needed changing")
      ).slice(0, 1000),
    });
    return plan;
  });
}

type Company = { id: string; name: string; rate: string; openedFee: string };
type Moved = { order: Found; their: Shipment; kind: CourierKind };

async function applyMoves(
  tx: Tx,
  moves: Record<StatusMove, Moved[]>,
  by: { company: Company; timezone: string; user: { id: string; name: string } },
) {
  const { company, timezone, user } = by;
  // The day a step is dated: the day in their file (at noon, in the
  // business's time zone), never before the order was taken or after now.
  const dated = (day: string | null) =>
    sql`least(now(), greatest(${orders.createdAt}, coalesce((${day}::date + time '12:00') at time zone ${timezone}, now())))`;
  const from = `from ${company.name}'s Excel`;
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
        portalAt: sql`coalesce(${orders.portalAt}, ${dated(one.their.day)})`,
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
        portalAt: sql`coalesce(${orders.portalAt}, ${dated(one.their.day)})`,
        dispatchedAt: sql`coalesce(${orders.dispatchedAt}, ${dated(one.their.day)})`,
        deliveryCompanyId: company.id,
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
        portalAt: sql`coalesce(${orders.portalAt}, ${dated(one.their.day)})`,
        dispatchedAt: sql`coalesce(${orders.dispatchedAt}, ${dated(one.their.day)})`,
        deliveredAt: sql`coalesce(${orders.deliveredAt}, ${dated(one.their.day)})`,
        deliveryCompanyId: company.id,
        deliveryCharge: sql`coalesce(${orders.deliveryCharge}, ${charge}::numeric)`,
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
          cancelledAt: dated(one.their.day),
          cancelFee: fee,
          portalAt: sql`coalesce(${orders.portalAt}, ${dated(one.their.day)})`,
          dispatchedAt: sql`coalesce(${orders.dispatchedAt}, ${dated(one.their.day)})`,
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
          cancelledAt: dated(one.their.day),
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
  const fits = companies.filter((company) => initials(company.name) === top[0]);
  return fits.length === 1 ? fits[0] : null;
}

// The last time each company's Excel was uploaded.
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
