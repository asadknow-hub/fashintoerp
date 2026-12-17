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

// What a complaint is.
export const ticketReasons = ["defective", "wrong_item", "size_change", "color_change"] as const;
export type TicketReason = (typeof ticketReasons)[number];
export const reasonLabel: Record<TicketReason, string> = {
  defective: "Defective item",
  wrong_item: "Wrong item sent",
  size_change: "Size change request",
  color_change: "Color change request",
};
export const isReason = (value: unknown): value is TicketReason =>
  typeof value === "string" && (ticketReasons as readonly string[]).includes(value);

// How it started: the way the customer reached us.
export const ticketWays = ["whatsapp", "sms", "call", "in_person"] as const;
export type TicketWay = (typeof ticketWays)[number];
export const wayLabel: Record<TicketWay, string> = {
  whatsapp: "WhatsApp",
  sms: "SMS",
  call: "Call",
  in_person: "In person",
};
export const isWay = (value: unknown): value is TicketWay =>
  typeof value === "string" && (ticketWays as readonly string[]).includes(value);
// A complaint and a query come from a customer: how they started is asked.
export const asksWay = (kind: TicketKind) => kind === "complaint" || kind === "query";

// How long a ticket may take to be solved: "Seeking resolution in 3 days".
// When that time is over and it is not done, the person on it marks it done
// or asks for more time (saying why).
export const RESOLVE_DAYS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10] as const;
export const DEFAULT_RESOLVE_DAYS = 3;
export const resolveLabel = (days: number) => `Seeking resolution in ${days} ${days === 1 ? "day" : "days"}`;
export const isResolveDays = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 10;

// The daily report: every day a ticket is open, the person on it says where
// it stands. A few things are said so often that they are one press.
export const reportPicks = [
  "Still no answer",
  "No address",
  "Stock issue",
  "Customer will reply later",
  "Waiting for the courier",
] as const;

export const isKind = (value: unknown): value is TicketKind =>
  typeof value === "string" && (ticketKinds as readonly string[]).includes(value);
// A stock problem and a complaint are always about an order.
export const needsOrder = (kind: TicketKind) => kind === "stock" || kind === "complaint";

// It is given to someone who has not accepted it yet: it can't be moved on.
export const awaitsAccept = (ticket: { status: string; assignedToId: string | null; acceptedAt: string | Date | null }) =>
  ticket.status !== "solved" && ticket.assignedToId !== null && ticket.acceptedAt === null;

// "T-12"
export const ticketName = (number: number) => `T-${number}`;

// A ticket of an order, as a small mark on the order.
export type TicketMark = { id: string; number: number; kind: TicketKind; status: TicketStatus };

// A ticket as a row of the board.
export type TicketCard = TicketMark & {
  problem: string;
  // When it should be solved by (ISO), and since when anything last
  // happened on it (a note, a report, a step).
  dueAt: string | null;
  updatedAt: string;
  // The person on it owes today's daily report.
  reportDue: boolean;
  assignedToId: string | null;
  assignedToName: string | null;
  // When the person it is given to accepted it (ISO); until then it waits.
  acceptedAt: string | null;
  // What a complaint is, and how a complaint or a query started.
  reason: TicketReason | null;
  startedVia: TicketWay | null;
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
  reports: number;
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

export type TicketLineKind = "note" | "step" | "report";
export type TicketDetail = TicketCard & {
  order: TicketOrder | null;
  lines: { id: string; kind: TicketLineKind; body: string; by: string; at: string }[];
  // The notes only the one looking wrote for themselves: nobody else sees them.
  secret: { id: string; body: string; at: string }[];
  pictures: { id: string; url: string; by: string }[];
};

// Someone a ticket can be given to.
export type TicketPerson = { id: string; name: string; called: string };
