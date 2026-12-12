// Tickets: the words and shapes shared by the screen and the server.
//
// A ticket is something that has to be sorted out and must not be lost:
// a piece of an order that is out of stock (so its size or color has to be
// changed before the order can go), a complaint about an order (it arrived
// torn, broken or wrong), a request to one of us (a size chart, a video of
// a product), or a query (someone asks about wholesale). It is Open, then
// Waiting (for an answer), then Done.

export const ticketKinds = ["stock", "complaint", "request", "query"] as const;
export type TicketKind = (typeof ticketKinds)[number];
export const ticketStatuses = ["open", "waiting", "solved"] as const;
export type TicketStatus = (typeof ticketStatuses)[number];

export const kindLabel: Record<TicketKind, string> = {
  stock: "Stock problem",
  complaint: "Complaint",
  request: "Request",
  query: "Query",
};
// What each is for, as the "New ticket" pop-up says it.
export const kindHint: Record<TicketKind, string> = {
  stock: "A piece of an order is not in stock: the customer has to choose another size or color.",
  complaint: "A customer complains about an order: torn, broken, wrong item.",
  request: "Something one of us has to do: a size chart, a video of a product.",
  query: "Someone asks about something: wholesale, a bulk order.",
};
export const statusLabel: Record<TicketStatus, string> = {
  open: "Open",
  waiting: "Waiting",
  solved: "Done",
};

export const isKind = (value: unknown): value is TicketKind =>
  typeof value === "string" && (ticketKinds as readonly string[]).includes(value);
// A stock problem and a complaint are always about an order.
export const needsOrder = (kind: TicketKind) => kind === "stock" || kind === "complaint";

// "T-12"
export const ticketName = (number: number) => `T-${number}`;

// A ticket of an order, as a small mark on the order.
export type TicketMark = { id: string; number: number; kind: TicketKind; status: TicketStatus };

// A ticket as a row of the board.
export type TicketCard = TicketMark & {
  problem: string;
  assignedToId: string | null;
  assignedToName: string | null;
  createdByName: string;
  // When it was made and done, as the database's clock has them (ISO).
  createdAt: string;
  solvedAt: string | null;
  outcome: string | null;
  // The order it is about, if any, and who it is with (the customer of the
  // order, or the name and number written on a query).
  orderId: string | null;
  orderName: string | null;
  customer: string | null;
  contactPhone: string | null;
  photos: number;
  notes: number;
};

// The order a ticket is about (or would be about), as the pop-ups show it.
export type TicketOrder = {
  id: string;
  name: string;
  customer: string;
  phone: string | null;
  phone2: string | null;
  place: string;
  status: string;
  // Its packing is on hold.
  onHold: boolean;
  items: { label: string; quantity: number }[];
  // Its tickets that are not done yet.
  active: TicketMark[];
};

export type TicketDetail = TicketCard & {
  order: TicketOrder | null;
  lines: { id: string; kind: "note" | "step"; body: string; by: string; at: string }[];
  pictures: { id: string; url: string; by: string }[];
};

// Someone a ticket can be given to.
export type TicketPerson = { id: string; name: string; called: string };
