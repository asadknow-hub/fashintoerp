"use server";

import { and, eq, exists, ilike, inArray, like, ne, or, sql } from "drizzle-orm";
import { db } from "@/db";
import { customers, orders, productMedia, shopifyOrderLinks, ticketNotes, ticketPhotos, tickets, users } from "@/db/schema";
import { audit, orderSubject } from "@/lib/audit";
import { requireDesk } from "@/lib/auth";
import { pagesChanged } from "@/lib/changed";
import { isUuid, likeTerm, phoneTerms } from "@/lib/format";
import { inFolder, isOurUrl, removeFile, sameStore } from "@/lib/media";
import {
  asksWay,
  awaitsAccept,
  DEFAULT_RESOLVE_DAYS,
  isResolveDays,
  reportPicks,
  resolveLabel,
  isKind,
  isReason,
  isWay,
  kindLabel,
  needsOrder,
  reasonLabel,
  statusLabel,
  ticketName,
  wayLabel,
  type TicketDetail,
  type TicketKind,
  type TicketOrder,
} from "@/lib/ticket-words";
import { oneTicket, ticketInside, ticketOrders } from "@/lib/tickets";

// Everything about tickets is for the people of the office and the
// Logistics Manager (who is the one that finds a piece is not on the shelf).

type Outcome = { error?: string; ok?: string; id?: string };

const MOST_PHOTOS = 12;
const clean = (typed: unknown, most: number) =>
  String(typed ?? "")
    .replace(/[\u0000-\u0008\u000b-\u001f]/g, " ")
    .trim()
    .slice(0, most);

// The orders that match what was typed (an FO number, a name, a mobile):
// to choose the order a new ticket is about.
export async function findTicketOrders(typed: string): Promise<TicketOrder[]> {
  await requireDesk();
  const q = clean(typed, 80);
  if (q.length < 2) return [];
  const number = /^\d{1,9}$/.test(q) ? Number(q) : null;
  return ticketOrders(
    or(
      ilike(customers.name, likeTerm(q)),
      ilike(customers.phone, likeTerm(q)),
      ilike(orders.trackingNumber, likeTerm(q)),
      // The number the Shopify store gave it ("#1002").
      exists(
        db
          .select({ one: sql`1` })
          .from(shopifyOrderLinks)
          .where(and(eq(shopifyOrderLinks.orderId, orders.id), ilike(shopifyOrderLinks.name, likeTerm(q)))),
      ),
      ...phoneTerms(q).flatMap((term) => [ilike(customers.phone, term), ilike(orders.phone2, term)]),
      number !== null ? eq(orders.number, number) : undefined,
    ),
  );
}

// One order, for a ticket started from that order.
export async function ticketOrder(orderId: string): Promise<TicketOrder | null> {
  await requireDesk();
  if (!isUuid(String(orderId))) return null;
  return (await ticketOrders(eq(orders.id, orderId), 1))[0] ?? null;
}

// The photos handed in with a ticket: only files of ours, from the tickets'
// own folder of the storage.
async function ourPhotos(urls: unknown): Promise<string[] | null> {
  if (!Array.isArray(urls)) return [];
  const list = [...new Set(urls.map((url) => String(url)))];
  if (list.length > MOST_PHOTOS) return null;
  if (!list.every((url) => isOurUrl(url) && inFolder(url, "tickets"))) return null;
  if (list.length === 0) return list;
  // In our own file store, not one that merely looks like it: a product's
  // photo shows which store is ours (as for the products' own files).
  const [known] = await db
    .select({ url: productMedia.url })
    .from(productMedia)
    .where(like(productMedia.url, "https://%"))
    .limit(1);
  return sameStore(list, known?.url) ? list : null;
}

async function personNamed(userId: string | null | undefined) {
  if (!userId) return null;
  if (!isUuid(String(userId))) return undefined;
  const [person] = await db
    .select({ id: users.id, name: users.name })
    .from(users)
    .where(and(eq(users.id, userId), eq(users.active, true), ne(users.role, "rider")));
  return person ?? undefined;
}

export async function createTicket(input: {
  kind: string;
  // The order it is about: always for a stock problem and a complaint.
  orderId?: string | null;
  // Who asks, for a query with no order.
  contactName?: string;
  contactPhone?: string;
  // What a complaint is, and how a complaint or a query started.
  reason?: string | null;
  startedVia?: string | null;
  problem: string;
  assignedToId?: string | null;
  photos?: string[];
  // "Seeking resolution in N days" (1 to 10; 3 when not said).
  resolveDays?: number;
}): Promise<Outcome> {
  const user = await requireDesk();
  if (!isKind(input?.kind)) return { error: "Choose what the ticket is." };
  const kind: TicketKind = input.kind;
  const orderId = input.orderId ? String(input.orderId) : null;
  if (orderId !== null && !isUuid(orderId)) return { error: "Choose the order again." };
  if (needsOrder(kind) && orderId === null) return { error: "Choose the order the ticket is about." };
  const contactName = orderId === null ? clean(input.contactName, 80) || null : null;
  const contactPhone = orderId === null ? clean(input.contactPhone, 30) || null : null;
  const reason = kind === "complaint" && isReason(input.reason) ? input.reason : null;
  if (kind === "complaint" && reason === null) return { error: "Choose what the complaint is." };
  const startedVia = asksWay(kind) && isWay(input.startedVia) ? input.startedVia : null;
  if (asksWay(kind) && startedVia === null) return { error: "Choose how it started." };
  const problem = clean(input.problem, 2000);
  if (problem.length < 3) {
    return { error: kind === "request" ? "Write what has to be done." : kind === "query" ? "Write what they ask." : "Write what the problem is." };
  }
  const days = input.resolveDays === undefined ? DEFAULT_RESOLVE_DAYS : input.resolveDays;
  if (!isResolveDays(days)) return { error: "Choose in how many days it should be solved (1 to 10)." };
  const photos = await ourPhotos(input.photos);
  if (photos === null) return { error: `A ticket takes up to ${MOST_PHOTOS} photos, added here.` };
  const person = await personNamed(input.assignedToId);
  if (person === undefined) return { error: "That person can't be given a ticket. Choose someone else." };
  if (orderId !== null) {
    const [order] = await db.select({ id: orders.id }).from(orders).where(eq(orders.id, orderId));
    if (!order) return { error: "That order is no longer there." };
  }

  const made = await db.transaction(async (tx) => {
    const [ticket] = await tx
      .insert(tickets)
      .values({
        orderId,
        kind,
        contactName,
        contactPhone,
        problem,
        reason,
        startedVia,
        assignedToId: person?.id ?? null,
        assignedToName: person?.name ?? null,
        // (A ticket someone makes for themselves is theirs at once.)
        acceptedAt: person?.id === user.id ? sql`now()` : null,
        createdById: user.id,
        createdByName: user.name,
        dueAt: sql`now() + make_interval(days => ${days})`,
      })
      .returning({ id: tickets.id, number: tickets.number });
    if (photos.length > 0) {
      await tx.insert(ticketPhotos).values(photos.map((url) => ({ ticketId: ticket.id, url, userName: user.name })));
    }
    return ticket;
  });
  await audit(user, {
    area: "orders",
    action: "ticket.created",
    ...(await about(orderId, made.number)),
    summary: `Ticket ${ticketName(made.number)} made (${[
      reason ? `${kindLabel[kind]}: ${reasonLabel[reason]}` : kindLabel[kind],
      startedVia ? `by ${wayLabel[startedVia]}` : null,
      person ? `for ${person.name}` : null,
      resolveLabel(days).toLowerCase(),
    ]
      .filter(Boolean)
      .join(", ")}): ${problem}`,
  });
  pagesChanged();
  return { ok: `Ticket ${ticketName(made.number)} is made.`, id: made.id };
}

// Everything a ticket's pop-up shows.
export async function ticketDetail(id: string): Promise<TicketDetail | null> {
  const user = await requireDesk();
  if (!isUuid(String(id))) return null;
  const ticket = await oneTicket(id);
  if (!ticket) return null;
  const [found, inside] = await Promise.all([
    ticket.orderId ? ticketOrders(eq(orders.id, ticket.orderId), 1) : [],
    ticketInside(id, user.id),
  ]);
  return { ...ticket, order: found[0] ?? null, ...inside };
}

// The ticket as it is now, for the checks every change makes.
async function theTicket(id: string) {
  if (!isUuid(String(id))) return null;
  const [ticket] = await db.select().from(tickets).where(eq(tickets.id, id));
  return ticket ?? null;
}

// What a line of the activity log is about: the ticket's order (so it shows
// on the order's page too), or the ticket itself.
const about = async (orderId: string | null, number: number) =>
  orderId ? { subject: await orderSubject(orderId), orderId } : { subject: `Ticket ${ticketName(number)}` };

const step = (ticketId: string, user: { id: string; name: string }, body: string) =>
  db.insert(ticketNotes).values({ ticketId, kind: "step", body, userId: user.id, userName: user.name });

// A ticket given to someone waits until that person accepts it: nobody
// moves it on before.
const notAccepted = (ticket: { status: string; assignedToId: string | null; assignedToName: string | null; acceptedAt: Date | null }) =>
  awaitsAccept(ticket)
    ? { error: `${ticket.assignedToName ?? "The person it is given to"} has to accept this ticket first.` }
    : null;

// "I take it": said by the person the ticket is given to, before the work.
export async function acceptTicket(id: string): Promise<Outcome> {
  const user = await requireDesk();
  const ticket = await theTicket(id);
  if (!ticket) return { error: "That ticket is no longer there." };
  if (ticket.status === "solved") return { error: "This ticket is done already." };
  if (ticket.assignedToId !== user.id) {
    return { error: ticket.assignedToName ? `This ticket is given to ${ticket.assignedToName}.` : "This ticket is not given to anyone." };
  }
  if (ticket.acceptedAt) return { ok: "Accepted already." };
  const taken = await db
    .update(tickets)
    .set({ acceptedAt: sql`now()` })
    .where(and(eq(tickets.id, ticket.id), eq(tickets.assignedToId, user.id), sql`${tickets.acceptedAt} is null`))
    .returning({ id: tickets.id });
  if (taken.length === 0) return { ok: "Accepted already." };
  await step(ticket.id, user, "Accepted");
  await audit(user, {
    area: "orders",
    action: "ticket.accepted",
    ...(await about(ticket.orderId, ticket.number)),
    summary: `Ticket ${ticketName(ticket.number)} accepted by ${user.name}`,
  });
  pagesChanged();
  return { ok: "Accepted." };
}

export async function addTicketNote(id: string, typed: string): Promise<Outcome> {
  const user = await requireDesk();
  const ticket = await theTicket(id);
  if (!ticket) return { error: "That ticket is no longer there." };
  const body = clean(typed, 2000);
  if (!body) return { error: "Write the note first." };
  await db.insert(ticketNotes).values({ ticketId: ticket.id, kind: "note", body, userId: user.id, userName: user.name });
  pagesChanged();
  return { ok: "Note added." };
}

// Open ↔ Waiting for the customer.
export async function moveTicket(id: string, to: string): Promise<Outcome> {
  const user = await requireDesk();
  if (to !== "open" && to !== "waiting") return { error: "Unknown list." };
  const ticket = await theTicket(id);
  if (!ticket) return { error: "That ticket is no longer there." };
  if (ticket.status === "solved") return { error: "This ticket is done. Open it again first." };
  if (ticket.status === to) return { ok: "Nothing to change." };
  const waits = notAccepted(ticket);
  if (waits) return waits;
  await db.update(tickets).set({ status: to }).where(eq(tickets.id, ticket.id));
  await step(ticket.id, user, `Moved to ${statusLabel[to]}`);
  await audit(user, {
    area: "orders",
    action: "ticket.moved",
    ...(await about(ticket.orderId, ticket.number)),
    summary: `Ticket ${ticketName(ticket.number)} moved to ${statusLabel[to]}`,
  });
  pagesChanged();
  return { ok: `Moved to ${statusLabel[to]}.` };
}

// Solved: how it ended is written down. A stock problem that is solved can
// take the order off hold for packing in the same go, so it can be packed.
export async function solveTicket(id: string, typed: string, offHold: boolean): Promise<Outcome> {
  const user = await requireDesk();
  const ticket = await theTicket(id);
  if (!ticket) return { error: "That ticket is no longer there." };
  if (ticket.status === "solved") return { ok: "This ticket is done already." };
  const waits = notAccepted(ticket);
  if (waits) return waits;
  const outcome = clean(typed, 1000);
  // (How a stock problem or a complaint ended is always written down.)
  if (outcome.length < 2 && ticket.kind !== "request" && ticket.kind !== "query") {
    return { error: "Write how it was solved." };
  }
  const orderId = ticket.orderId;
  let released = false;
  await db.transaction(async (tx) => {
    await tx
      .update(tickets)
      .set({ status: "solved", solvedAt: sql`now()`, solvedByName: user.name, outcome: outcome || null })
      .where(eq(tickets.id, ticket.id));
    await tx
      .insert(ticketNotes)
      .values({ ticketId: ticket.id, kind: "step", body: outcome ? `Done: ${outcome}` : "Done", userId: user.id, userName: user.name });
    if (offHold === true && orderId) {
      const freed = await tx
        .update(orders)
        .set({ packHoldAt: null, packHoldByName: null })
        .where(
          and(
            eq(orders.id, orderId),
            inArray(orders.status, ["new", "confirmed"]),
            sql`${orders.packHoldAt} is not null`,
          ),
        )
        .returning({ id: orders.id });
      released = freed.length > 0;
    }
  });
  const what = await about(orderId, ticket.number);
  await audit(user, {
    area: "orders",
    action: "ticket.solved",
    ...what,
    summary: `Ticket ${ticketName(ticket.number)} done${outcome ? `: ${outcome}` : ""}`,
  });
  if (released) {
    await audit(user, {
      area: "orders",
      action: "order.pack_hold",
      ...what,
      summary: `Taken off hold for packing (ticket ${ticketName(ticket.number)} done)`,
    });
  }
  pagesChanged();
  return { ok: released ? "Done. The order is off hold for packing." : "Done." };
}

export async function reopenTicket(id: string): Promise<Outcome> {
  const user = await requireDesk();
  const ticket = await theTicket(id);
  if (!ticket) return { error: "That ticket is no longer there." };
  if (ticket.status !== "solved") return { ok: "This ticket is open already." };
  await db
    .update(tickets)
    // (A fresh start: it is to be solved in the usual time from now.)
    .set({
      status: "open",
      solvedAt: null,
      solvedByName: null,
      outcome: null,
      dueAt: sql`now() + make_interval(days => ${DEFAULT_RESOLVE_DAYS})`,
    })
    .where(eq(tickets.id, ticket.id));
  await step(ticket.id, user, "Opened again");
  await audit(user, {
    area: "orders",
    action: "ticket.reopened",
    ...(await about(ticket.orderId, ticket.number)),
    summary: `Ticket ${ticketName(ticket.number)} opened again`,
  });
  pagesChanged();
  return { ok: "Opened again." };
}

// Whose job it is (nobody's, with no one chosen).
export async function assignTicket(id: string, userId: string | null): Promise<Outcome> {
  const user = await requireDesk();
  const ticket = await theTicket(id);
  if (!ticket) return { error: "That ticket is no longer there." };
  const person = await personNamed(userId);
  if (person === undefined) return { error: "That person can't be given a ticket. Choose someone else." };
  if ((person?.id ?? null) === ticket.assignedToId) return { ok: "Nothing to change." };
  await db
    .update(tickets)
    .set({
      assignedToId: person?.id ?? null,
      assignedToName: person?.name ?? null,
      // (The new person has to accept it; someone who takes it themselves has.)
      acceptedAt: person?.id === user.id ? sql`now()` : null,
    })
    .where(eq(tickets.id, ticket.id));
  await step(ticket.id, user, person ? `Given to ${person.name}` : "No longer given to anyone");
  await audit(user, {
    area: "orders",
    action: "ticket.assigned",
    ...(await about(ticket.orderId, ticket.number)),
    summary: person
      ? `Ticket ${ticketName(ticket.number)} given to ${person.name}`
      : `Ticket ${ticketName(ticket.number)} is no longer given to anyone`,
  });
  pagesChanged();
  return { ok: person ? `Given to ${person.name}.` : "No longer given to anyone." };
}

export async function addTicketPhotos(id: string, urls: string[]): Promise<Outcome> {
  const user = await requireDesk();
  const ticket = await theTicket(id);
  if (!ticket) return { error: "That ticket is no longer there." };
  const photos = await ourPhotos(urls);
  if (photos === null || photos.length === 0) return { error: "Those photos could not be added. Try again." };
  const [has] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(ticketPhotos)
    .where(eq(ticketPhotos.ticketId, ticket.id));
  if (Number(has.n) + photos.length > MOST_PHOTOS) {
    return { error: `A ticket takes up to ${MOST_PHOTOS} photos.` };
  }
  await db.insert(ticketPhotos).values(photos.map((url) => ({ ticketId: ticket.id, url, userName: user.name })));
  await step(ticket.id, user, photos.length === 1 ? "Added a photo" : `Added ${photos.length} photos`);
  pagesChanged();
  return { ok: "Added." };
}

export async function removeTicketPhoto(photoId: string): Promise<Outcome> {
  const user = await requireDesk();
  if (!isUuid(String(photoId))) return { error: "That photo is no longer there." };
  const [gone] = await db.delete(ticketPhotos).where(eq(ticketPhotos.id, photoId)).returning();
  if (!gone) return { error: "That photo is no longer there." };
  await removeFile(gone.url);
  await step(gone.ticketId, user, "Removed a photo");
  pagesChanged();
  return { ok: "Removed." };
}

// Today's daily report on a ticket: where it stands, in a few words or a
// press of the usual ones ("Still no answer"). Everyone can write one; the
// person on the ticket owes one every day it is open.
export async function addTicketReport(id: string, picks: string[], typed: string): Promise<Outcome> {
  const user = await requireDesk();
  const ticket = await theTicket(id);
  if (!ticket) return { error: "That ticket is no longer there." };
  if (ticket.status === "solved") return { error: "This ticket is done: no report is needed." };
  const chosen = (Array.isArray(picks) ? picks : []).filter((one): one is string =>
    (reportPicks as readonly string[]).includes(String(one)),
  );
  const words = clean(typed, 2000);
  const body = [[...new Set(chosen)].join(" · "), words].filter(Boolean).join("\n");
  if (!body) return { error: "Press one of the buttons or write where it stands." };
  await db.insert(ticketNotes).values({ ticketId: ticket.id, kind: "report", body, userId: user.id, userName: user.name });
  await audit(user, {
    area: "orders",
    action: "ticket.report",
    ...(await about(ticket.orderId, ticket.number)),
    summary: `Daily report on ticket ${ticketName(ticket.number)}: ${body.replace(/\n/g, " · ")}`,
  });
  pagesChanged();
  return { ok: "Report saved." };
}

// A note only its writer ever sees: kept off the activity log as well.
export async function addPrivateTicketNote(id: string, typed: string): Promise<Outcome> {
  const user = await requireDesk();
  const ticket = await theTicket(id);
  if (!ticket) return { error: "That ticket is no longer there." };
  const body = clean(typed, 2000);
  if (!body) return { error: "Write the note first." };
  await db.insert(ticketNotes).values({ ticketId: ticket.id, kind: "private", body, userId: user.id, userName: user.name });
  return { ok: "Saved. Only you can see it." };
}

// The time a ticket has to be solved in: set again, from today ("needs 2
// more days"). When its time is over, saying why is a must: that is how it
// is escalated instead of being left.
export async function setTicketTime(id: string, days: number, typed: string): Promise<Outcome> {
  const user = await requireDesk();
  const ticket = await theTicket(id);
  if (!ticket) return { error: "That ticket is no longer there." };
  if (ticket.status === "solved") return { error: "This ticket is done. Open it again first." };
  if (!isResolveDays(days)) return { error: "Choose in how many days it should be solved (1 to 10)." };
  const why = clean(typed, 500);
  const late = ticket.dueAt !== null && ticket.dueAt.getTime() < Date.now();
  if (late && why.length < 3) return { error: "Its time is over: write why it needs more time." };
  await db
    .update(tickets)
    .set({ dueAt: sql`now() + make_interval(days => ${days})` })
    .where(eq(tickets.id, ticket.id));
  const said = `${late ? "More time" : "Time changed"}: ${resolveLabel(days).toLowerCase()}${why ? ` (${why})` : ""}`;
  await step(ticket.id, user, said);
  await audit(user, {
    area: "orders",
    action: "ticket.time",
    ...(await about(ticket.orderId, ticket.number)),
    summary: `Ticket ${ticketName(ticket.number)}: ${said}`,
  });
  pagesChanged();
  return { ok: late ? "More time given." : "Saved." };
}
