import { eq } from "drizzle-orm";
import { Fresh } from "@/components/fresh";
import { orders } from "@/db/schema";
import { requireDesk } from "@/lib/auth";
import { isUuid } from "@/lib/format";
import { mediaMode } from "@/lib/media";
import { builtAt, heldPage } from "@/lib/page-life";
import { getPrefs } from "@/lib/settings";
import { isKind } from "@/lib/ticket-words";
import { boardTickets, SOLVED_DAYS, ticketOrders, ticketPeople } from "@/lib/tickets";
import { TicketsBoard } from "./tickets-board";

// Tickets: everything that has to be sorted out and must not be lost in a
// chat. A stock problem (a piece of an order is not there: the customer has
// to choose another size or color), a complaint about an order, a request to
// one of us (a size chart, a video of a product), a query (wholesale…). Each
// is Open, then Waiting, then Done, with who it is given to, the notes of
// every call, and photos.
//
// Everyone of the office and the Logistics Manager sees them and works on
// them. A ticket is always made by hand.
//
//   /tickets?new=<order>&kind=stock   starts a ticket about that order
//   /tickets?open=<ticket>            opens that ticket
export default async function TicketsPage({ searchParams }: PageProps<"/tickets">) {
  "use cache: private";
  heldPage();
  const [user, { timezone }, params] = await Promise.all([requireDesk(), getPrefs(), searchParams]);
  const about = typeof params.new === "string" && isUuid(params.new) ? params.new : null;
  const opened = typeof params.open === "string" && isUuid(params.open) ? params.open : null;
  const [cards, people, found] = await Promise.all([
    boardTickets(),
    ticketPeople(),
    about ? ticketOrders(eq(orders.id, about), 1) : [],
  ]);
  return (
    <>
      <Fresh at={builtAt()} />
      <TicketsBoard
        key={`${about ?? ""}|${opened ?? ""}`}
        cards={cards}
        people={people}
        me={user.id}
        timezone={timezone}
        media={mediaMode()}
        ordersOpen={user.role !== "logistics"}
        doneDays={SOLVED_DAYS}
        start={found[0] ? { order: found[0], kind: isKind(params.kind) ? params.kind : "stock" } : null}
        opened={opened}
      />
    </>
  );
}
