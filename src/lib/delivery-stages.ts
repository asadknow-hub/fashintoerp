// The lists of the "Delivery Status" board, in the order they are shown:
// where the delivery company has each order's parcel. (Shared by the page
// and the pieces of it that run in the browser.)
export const deliveryStages = [
  { key: "dispatched", label: "Dispatched", money: "COD on its way" },
  { key: "cancelled", label: "Cancelled", money: "COD not collected" },
  { key: "opened", label: "Open and cancel", money: "COD not collected" },
  // (Refused parcels, and orders sent back after they were paid at the door.)
  { key: "returned", label: "Return", money: "COD of these orders" },
  { key: "exchanged", label: "Exchanged", money: "COD collected" },
  { key: "delivered", label: "Delivered", money: "COD collected" },
] as const;

export type DeliveryStage = (typeof deliveryStages)[number]["key"];

// What an upload of the delivery company's file does to an order.
//   portal     – booked with them: "Created in delivery system"
//   dispatched – in their hands
//   delivered  – with the customer
//   cancelled  – cancelled with them
//   opened     – opened at the door and refused ("Open and Cancel")
//   returned   – on its way back ("Return to Origin")
//   details    – already where the file has it, but with no delivery company
//                (or the wrong one), another day of delivery, or no charge
export const statusMoves = [
  { key: "portal", label: "Created in delivery system" },
  { key: "dispatched", label: "Dispatched" },
  { key: "delivered", label: "Delivered" },
  { key: "cancelled", label: "Cancelled" },
  { key: "opened", label: "Open and cancel" },
  { key: "returned", label: "Return" },
  { key: "details", label: "Details put right" },
] as const;

export type StatusMove = (typeof statusMoves)[number]["key"];

export type PlanLine = {
  // The order ("FO041"), or their own reference when no order answers to it.
  order: string;
  orderId: string | null;
  customer: string;
  // Where the system has it, and what their file says.
  was: string;
  their: string;
  day: string | null;
  note?: string;
  // For a line that needs a look: the name it is ignored (and no longer
  // ignored) by, and what the order can be marked as, on their word.
  key?: string;
  fix?: StatusMove;
};

// What is not changed, and needs a look:
//   conflict  – the two sides disagree
//   notPicked – dispatched here, still to be picked up there
//   ownRider  – with one of our own riders, and in their file too
//   twice     – more than one parcel of theirs for one order
//   cod       – they would collect another amount than the order says
//   pickup    – they are collecting it back from the customer
//   notInFile – with them in the system, but their file has no such shipment
//   notOurs   – no order answers to their shipment
export type NoteKey = "conflict" | "notPicked" | "ownRider" | "twice" | "cod" | "pickup" | "notInFile" | "notOurs";

export type StatusPlan = {
  company: string;
  fileName: string;
  // Lines in the file, how many answer to an order, how many of those are
  // already where the file says.
  shipments: number;
  matched: number;
  same: number;
  // The orders that are moved on, by what they become.
  moves: { key: StatusMove; lines: PlanLine[] }[];
  changed: number;
  // What is not changed, and needs a look.
  notes: { key: NoteKey; lines: PlanLine[] }[];
  // Lines like those that someone chose to ignore: not counted, kept at the
  // bottom so they can be brought back.
  ignored: PlanLine[];
  // True once the orders were changed (not just looked at).
  applied: boolean;
  // What "Update the orders" would do, in one word: sent back with it, so
  // that it only does what was shown.
  stamp: string;
  // The orders changed since the pop-up was put together: nothing was done.
  behind?: boolean;
  // Something about the file itself to check before going on.
  warning?: string;
};
