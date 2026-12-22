import "server-only";
import { and, asc, desc, eq, inArray, ne, or, sql, type SQL } from "drizzle-orm";
import { db } from "@/db";
import { customers, orderItems, orders, products, ticketNotes, ticketPhotos, tickets, users, variants } from "@/db/schema";
import { orderName, variantLabel } from "@/lib/format";
import { roleName } from "@/lib/roles";
import { getPrefs } from "@/lib/settings";
import type {
  TicketCard,
  TicketKind,
  TicketLineKind,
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

// The person on a ticket owes today's daily report: it is accepted (before
// today) and not done, and they have not written one today. Days are the
// business's own (its time zone).
export const reportDueSql = (timezone: string) => sql<boolean>`(
  ${tickets.status} <> 'solved' and ${tickets.assignedToId} is not null and ${tickets.acceptedAt} is not null
  and (${tickets.acceptedAt} at time zone ${timezone})::date < (now() at time zone ${timezone})::date
  and not exists (
    select 1 from ticket_notes r where r.ticket_id = ${tickets.id} and r.kind = 'report'
      and r.user_id = ${tickets.assignedToId}
      and (r.created_at at time zone ${timezone})::date = (now() at time zone ${timezone})::date
  )
)`;

const card = (timezone: string) => ({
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
  reports: sql<number>`(select count(*)::int from ticket_notes n where n.ticket_id = ${tickets.id} and n.kind = 'report')`,
  dueAt: tickets.dueAt,
  // (A private note is nobody else's business: it does not count.)
  updatedAt: sql<string>`greatest(${tickets.createdAt}, ${tickets.acceptedAt}, ${tickets.solvedAt},
    (select max(n.created_at) from ticket_notes n where n.ticket_id = ${tickets.id} and n.kind <> 'private'))::text`,
  reportDue: reportDueSql(timezone),
});

async function cards(where: SQL | undefined, order: SQL[]): Promise<TicketCard[]> {
  const { timezone } = await getPrefs();
  const rows = await db
    .select(card(timezone))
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
    reports: Number(row.reports),
    dueAt: row.dueAt ? row.dueAt.toISOString() : null,
    updatedAt: new Date(row.updatedAt).toISOString(),
    reportDue: row.reportDue === true,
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
        print: orderItems.print,
        quantity: sql<number>`sum(${orderItems.quantity})::int`,
      })
      .from(orderItems)
      .innerJoin(variants, eq(variants.id, orderItems.variantId))
      .innerJoin(products, eq(products.id, variants.productId))
      .where(and(inArray(orderItems.orderId, ids), sql`${orderItems.backState} is null`))
      .groupBy(orderItems.orderId, products.name, variants.id, orderItems.print)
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

// What was written on a ticket, and its photos. Private notes are only
// ever read for the one who wrote them.
export async function ticketInside(id: string, viewerId: string) {
  const [lines, secret, pictures] = await Promise.all([
    db
      .select()
      .from(ticketNotes)
      .where(and(eq(ticketNotes.ticketId, id), ne(ticketNotes.kind, "private")))
      .orderBy(asc(ticketNotes.createdAt)),
    db
      .select({ id: ticketNotes.id, body: ticketNotes.body, createdAt: ticketNotes.createdAt })
      .from(ticketNotes)
      .where(and(eq(ticketNotes.ticketId, id), eq(ticketNotes.kind, "private"), eq(ticketNotes.userId, viewerId)))
      .orderBy(asc(ticketNotes.createdAt)),
    db.select().from(ticketPhotos).where(eq(ticketPhotos.ticketId, id)).orderBy(asc(ticketPhotos.createdAt)),
  ]);
  return {
    lines: lines.map((line) => ({
      id: line.id,
      kind: line.kind as TicketLineKind,
      body: line.body,
      by: line.userName,
      at: line.createdAt.toISOString(),
    })),
    secret: secret.map((line) => ({ id: line.id, body: line.body, at: line.createdAt.toISOString() })),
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
