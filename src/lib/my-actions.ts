import "server-only";
import { and, asc, eq, inArray, isNotNull, isNull, ne, sql } from "drizzle-orm";
import { db } from "@/db";
import { customers, orders, riderHandovers, tickets } from "@/db/schema";
import type { DeskUser } from "@/lib/auth";
import { orderName } from "@/lib/format";
import { riderShort } from "@/lib/order-amount";
import { manages } from "@/lib/roles";
import { getPrefs } from "@/lib/settings";
import { ticketName } from "@/lib/ticket-words";
import { cancelledInShopify } from "@/lib/shopify-cancelled";
import { reportDueSql } from "@/lib/tickets";

// "My Actions": everything waiting on the person signed in, one line each.
// A ticket given to them to accept, today's daily report on a ticket they
// handle, a ticket of theirs whose time is over, orders riders escalated
// (for the people who sort them out), orders the Shopify store cancelled that
// are still open here (the same people), rider cash handed to them, and, for
// the Owners, cash a rider did not collect.
export type MyAction =
  | { kind: "accept"; id: string; ticket: string; about: string }
  | { kind: "report"; id: string; ticket: string; about: string }
  | { kind: "late"; id: string; ticket: string; about: string }
  | { kind: "escalated"; count: number }
  | { kind: "shopifyCancelled"; count: number; first: string }
  | { kind: "cash"; count: number }
  | { kind: "short"; count: number };

export async function myActions(user: DeskUser): Promise<MyAction[]> {
  const { timezone } = await getPrefs();
  const mine = and(eq(tickets.assignedToId, user.id), ne(tickets.status, "solved"));
  // Who sorts out what riders escalate: support, the Owners and the System
  // Admin, and the Logistics Manager.
  const sortsEscalations = user.support || manages(user.role) || user.role === "logistics";
  const [rows, [escalated], [cancelled], [cash], [short]] = await Promise.all([
    db
      .select({
        id: tickets.id,
        number: tickets.number,
        problem: tickets.problem,
        acceptedAt: tickets.acceptedAt,
        late: sql<boolean>`(${tickets.dueAt} is not null and ${tickets.dueAt} < now())`,
        reportDue: reportDueSql(timezone),
        customer: customers.name,
        contactName: tickets.contactName,
        orderNumber: orders.number,
        orderRef: orders.trackingNumber,
      })
      .from(tickets)
      .leftJoin(orders, eq(orders.id, tickets.orderId))
      .leftJoin(customers, eq(customers.id, orders.customerId))
      .where(mine)
      .orderBy(asc(tickets.createdAt))
      .limit(200),
    sortsEscalations
      ? db
          .select({ count: sql<number>`count(*)::int` })
          .from(orders)
          .where(
            and(
              isNotNull(orders.riderId),
              isNotNull(orders.riderEscalatedAt),
              inArray(orders.status, ["confirmed", "packed", "shipped"]),
            ),
          )
      : [{ count: 0 }],
    sortsEscalations
      ? db
          .select({ count: sql<number>`count(*)::int`, first: sql<string | null>`(array_agg(${orders.id} order by ${orders.createdAt}))[1]` })
          .from(orders)
          .where(cancelledInShopify)
      : [{ count: 0, first: null as string | null }],
    db
      .select({ count: sql<number>`count(*)::int` })
      .from(riderHandovers)
      .where(and(isNull(riderHandovers.confirmedAt), eq(riderHandovers.toUserId, user.id))),
    manages(user.role)
      ? db
          .select({ count: sql<number>`count(*)::int` })
          .from(orders)
          .where(sql`${orders.riderCash} is not null and ${riderShort} >= 0.01`)
      : [{ count: 0 }],
  ]);
  const actions: MyAction[] = [];
  const about = (row: (typeof rows)[number]) =>
    [row.orderNumber === null ? null : orderName(row.orderRef, row.orderNumber), row.customer ?? row.contactName, row.problem]
      .filter(Boolean)
      .join(" · ");
  for (const row of rows) {
    const line = { id: row.id, ticket: ticketName(row.number), about: about(row) };
    if (row.acceptedAt === null) actions.push({ kind: "accept", ...line });
    else {
      if (row.reportDue === true) actions.push({ kind: "report", ...line });
      if (row.late === true) actions.push({ kind: "late", ...line });
    }
  }
  if (Number(escalated?.count ?? 0) > 0) actions.push({ kind: "escalated", count: Number(escalated.count) });
  if (Number(cancelled?.count ?? 0) > 0 && cancelled.first) {
    actions.push({ kind: "shopifyCancelled", count: Number(cancelled.count), first: cancelled.first });
  }
  if (Number(cash?.count ?? 0) > 0) actions.push({ kind: "cash", count: Number(cash.count) });
  if (Number(short?.count ?? 0) > 0) actions.push({ kind: "short", count: Number(short.count) });
  return actions;
}
