import "server-only";
import { and, asc, desc, eq, inArray, ne, or, sql, type SQL } from "drizzle-orm";
import { db } from "@/db";
import { customers, orderItems, orders, products, ticketNotes, ticketPhotos, tickets, users, variants } from "@/db/schema";
import { orderName, variantLabel } from "@/lib/format";
import { roleName } from "@/lib/roles";
import type {
  TicketCard,
  TicketKind,
  TicketMark,
  TicketOrder,
  TicketPerson,
  TicketReason,
  TicketStatus,
  TicketWay,
} from "@/lib/ticket-words";

const statusWords: Record<string, string> = {
  new: "New",
  confirmed: "Assigned",
  packed: "Packed",
  shipped: "Dispatched",
  delivered: "Delivered",
  cancelled: "Cancelled",
  returned: "Returned",
};

// A solved ticket stays on the board for this many days.
export const SOLVED_DAYS = 14;

const card = {
  id: tickets.id,
  number: tickets.number,
  kind: tickets.kind,
  status: tickets.status,
  problem: tickets.problem,
  assignedToId: tickets.assignedToId,
  assignedToName: tickets.assignedToName,
  acceptedAt: tickets.acceptedAt,
  reason: tickets.reason,
  startedVia: tickets.startedVia,
  createdByName: tickets.createdByName,
  createdAt: tickets.createdAt,
  solvedAt: tickets.solvedAt,
  outcome: tickets.outcome,
  orderId: tickets.orderId,
  orderNumber: orders.number,
  orderRef: orders.trackingNumber,
  customer: customers.name,
  contactName: tickets.contactName,
  contactPhone: tickets.contactPhone,
  phone: customers.phone,
  photos: sql<number>`(select count(*)::int from ticket_photos p where p.ticket_id = ${tickets.id})`,
  notes: sql<number>`(select count(*)::int from ticket_notes n where n.ticket_id = ${tickets.id} and n.kind = 'note')`,
};

async function cards(where: SQL | undefined, order: SQL[]): Promise<TicketCard[]> {
  const rows = await db
    .select(card)
    .from(tickets)
    .leftJoin(orders, eq(orders.id, tickets.orderId))
    .leftJoin(customers, eq(customers.id, orders.customerId))
    .where(where)
    .orderBy(...order)
    .limit(600);
  return rows.map((row) => ({
    id: row.id,
    number: row.number,
    kind: row.kind as TicketKind,
    status: row.status as TicketStatus,
    problem: row.problem,
    assignedToId: row.assignedToId,
    assignedToName: row.assignedToName,
    acceptedAt: row.acceptedAt ? row.acceptedAt.toISOString() : null,
    reason: row.reason as TicketReason | null,
    startedVia: row.startedVia as TicketWay | null,
    createdByName: row.createdByName,
    createdAt: row.createdAt.toISOString(),
    solvedAt: row.solvedAt ? row.solvedAt.toISOString() : null,
    outcome: row.outcome,
    orderId: row.orderId,
    orderName: row.orderNumber === null ? null : orderName(row.orderRef, row.orderNumber),
    customer: row.customer ?? row.contactName,
    contactPhone: row.orderId ? row.phone : row.contactPhone,
    photos: Number(row.photos),
    notes: Number(row.notes),
  }));
}

// The board: every ticket that is not solved, and the ones solved lately.
export const boardTickets = () =>
  cards(
    or(ne(tickets.status, "solved"), sql`${tickets.solvedAt} > now() - make_interval(days => ${SOLVED_DAYS})`),
    [asc(tickets.createdAt)],
  );

export const oneTicket = async (id: string) => (await cards(eq(tickets.id, id), [asc(tickets.createdAt)]))[0] ?? null;

// Every ticket of an order, the newest first.
export const ticketsOfOrder = (orderId: string) => cards(eq(tickets.orderId, orderId), [desc(tickets.createdAt)]);

// The tickets that are not solved yet, by order: for the mark on a row of
// the Order Board, and to say "this order already has a ticket".
export async function activeTickets(orderIds?: string[]): Promise<Map<string, TicketMark[]>> {
  const found = new Map<string, TicketMark[]>();
  if (orderIds && orderIds.length === 0) return found;
  const rows = await db
    .select({ id: tickets.id, number: tickets.number, kind: tickets.kind, status: tickets.status, orderId: tickets.orderId })
    .from(tickets)
    .where(
      and(
        ne(tickets.status, "solved"),
        orderIds ? inArray(tickets.orderId, orderIds) : sql`${tickets.orderId} is not null`,
      ),
    )
    .orderBy(asc(tickets.createdAt));
  for (const row of rows) {
    if (!row.orderId) continue;
    const list = found.get(row.orderId) ?? [];
    list.push({ id: row.id, number: row.number, kind: row.kind as TicketKind, status: row.status as TicketStatus });
    found.set(row.orderId, list);
  }
  return found;
}

// Orders as a ticket's pop-up shows them: who, where, what is in them, and
// the tickets they already have.
export async function ticketOrders(where: SQL | undefined, limit = 8): Promise<TicketOrder[]> {
  const rows = await db
    .select({
      id: orders.id,
      number: orders.number,
      ref: orders.trackingNumber,
      status: orders.status,
      customer: customers.name,
      phone: customers.phone,
      phone2: orders.phone2,
      city: orders.city,
      area: orders.area,
      holdAt: orders.packHoldAt,
    })
    .from(orders)
    .innerJoin(customers, eq(customers.id, orders.customerId))
    .where(where)
    .orderBy(desc(orders.createdAt))
    .limit(limit);
  if (rows.length === 0) return [];
  const ids = rows.map((row) => row.id);
  const [lines, marks] = await Promise.all([
    db
      .select({
        orderId: orderItems.orderId,
        product: products.name,
        size: variants.size,
        color: variants.color,
        quantity: sql<number>`sum(${orderItems.quantity})::int`,
      })
      .from(orderItems)
      .innerJoin(variants, eq(variants.id, orderItems.variantId))
      .innerJoin(products, eq(products.id, variants.productId))
      .where(and(inArray(orderItems.orderId, ids), sql`${orderItems.backState} is null`))
      .groupBy(orderItems.orderId, products.name, variants.id)
      .orderBy(products.name, variants.color, variants.size),
    activeTickets(ids),
  ]);
  return rows.map((row) => ({
    id: row.id,
    name: orderName(row.ref, row.number),
    customer: row.customer,
    phone: row.phone,
    phone2: row.phone2,
    place: [row.area, row.city].filter(Boolean).join(", "),
    status: statusWords[row.status] ?? row.status,
    onHold: row.holdAt !== null && (row.status === "new" || row.status === "confirmed"),
    items: lines
      .filter((line) => line.orderId === row.id)
      .map((line) => ({
        label: `${line.product} · ${variantLabel(line)}`,
        quantity: Number(line.quantity),
      })),
    active: marks.get(row.id) ?? [],
  }));
}

// What was written on a ticket, and its photos.
export async function ticketInside(id: string) {
  const [lines, pictures] = await Promise.all([
    db.select().from(ticketNotes).where(eq(ticketNotes.ticketId, id)).orderBy(asc(ticketNotes.createdAt)),
    db.select().from(ticketPhotos).where(eq(ticketPhotos.ticketId, id)).orderBy(asc(ticketPhotos.createdAt)),
  ]);
  return {
    lines: lines.map((line) => ({
      id: line.id,
      kind: line.kind as "note" | "step",
      body: line.body,
      by: line.userName,
      at: line.createdAt.toISOString(),
    })),
    pictures: pictures.map((picture) => ({ id: picture.id, url: picture.url, by: picture.userName })),
  };
}

// Who a ticket can be given to: the people of the office who can sign in.
export async function ticketPeople(): Promise<TicketPerson[]> {
  const rows = await db
    .select({ id: users.id, name: users.name, role: users.role, support: users.support })
    .from(users)
    .where(and(eq(users.active, true), ne(users.role, "rider")))
    .orderBy(asc(users.name));
  return rows.map((row) => ({ id: row.id, name: row.name, called: roleName(row.role, row.support) }));
}

// How many tickets are not solved yet (for the menu).
export async function openTicketCount() {
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(tickets)
    .where(ne(tickets.status, "solved"));
  return Number(row?.n ?? 0);
}
