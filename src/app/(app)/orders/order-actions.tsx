"use client";

import { ArrowLeft, Ban, Check, ChevronDown, Gift, ListChecks, Printer, Repeat, Star, Ticket, Trash2, Undo2 } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { startTransition, useActionState, useEffect, useState, useTransition } from "react";
import { confirmBox } from "@/components/ask";
import { CopyButton } from "@/components/copy-button";
import { Modal } from "@/components/modal";
import { type CancelReason, cancelReasonLabel, cancelReasons } from "@/lib/cancel-words";
import { formatMoney, plainNumber } from "@/lib/format";
import {
  type HeldPiece,
  paidForPicked,
  pickedAll,
  piecesOf,
  piecesPicked,
} from "@/lib/held";
import {
  cancelOrder,
  createReturn,
  customerHolds,
  ridersForOrders,
  setOrderProgress,
  setOrderStar,
} from "./actions";
import { EditDeliveryTime } from "./delivery-time-edit";
import { PinLocation } from "./pin-edit";
import { EditInstruction } from "./instruction-edit";
import { deleteOwnAwb, printOwnAwb } from "./own-awb-actions";

// A delivery company: what it usually charges for a delivery, and for a
// parcel that was opened and then refused.
export type Company = { id: string; name: string; rate: number; openedFee: number };

// One of our own riders, and what a delivery costs with them.
// (Their colour is the one they have on the Riders page's map.)
export type RiderChoice = { id: string; name: string; fee: number; colour?: string | null };

// The riders an order can be given to. Asked for when a pop-up opens, and
// kept for a minute, so every screen with the pop-up has them without being
// handed them.
let ridersAsked: { at: number; list: Promise<RiderChoice[]> } | null = null;
function ridersNow() {
  if (!ridersAsked || Date.now() - ridersAsked.at > 60_000) {
    const list = ridersForOrders().catch(() => {
      ridersAsked = null;
      return [] as RiderChoice[];
    });
    ridersAsked = { at: Date.now(), list };
  }
  return ridersAsked.list;
}

// The steps an open order moves through.
export type Stage = "new" | "portal" | "dispatched" | "delivered";
// The two ways out: with one of our own riders, or a delivery company.
export type Way = "rider" | "company";

// An order as the list and the board show it, already written out for the
// screen (dates and money are text).
export type OrderCard = {
  id: string;
  number: number;
  // When it was made (milliseconds), for its age on the board.
  madeAt?: number;
  // Its tickets that are not done yet ("T-3", "Stock problem, Open").
  tickets?: { id: string; name: string; words: string }[];
  // What the order is called: its FO number.
  name: string;
  customer: string;
  phone: string | null;
  stage: Stage | "closed";
  // The order's state as saved, sent back with a change so that a pop-up
  // opened before someone else moved the order can't undo their change.
  status: string;
  // The Shopify store cancelled it, and it is still open here.
  shopifyCancelled?: boolean;
  // The order that replaced this one in an exchange, if any.
  exchangedWith: string | null;
  // "Dubai · Dubai Marina" and "2 M Black, 1 M White".
  place: string;
  contents: string;
  cod: string;
  // What the customer paid for the order: its COD, or its value when it
  // was paid beforehand. A return gives this back, less what they cover.
  paid: number;
  // For an exchange: the name of the order it replaces.
  exchangeOf: string | null;
  // Pieces of it that are not in stock (the order was taken anyway).
  missing: number;
  company: string | null;
  companyId: string | null;
  // One of our own riders instead of a delivery company: who, the cash they
  // took at the door (once delivered), and what they said when they could
  // not deliver.
  riderId?: string | null;
  rider?: string | null;
  // The way out it was given on to before anyone was chosen ("Assigned to
  // Riders" with no rider yet).
  outWay?: Way | null;
  riderCash?: number | null;
  riderNote?: string | null;
  // The day the rider put it on, when the customer asked for another day.
  riderLater?: string | null;
  // What the customer owes at the door (nothing when paid beforehand).
  codDue?: number;
  // Of cash the rider did not collect: what the customer paid to the office
  // another way (an Owner said so).
  paidToOffice?: number;
  // When each step was done; null if not yet.
  portalAt: string | null;
  dispatchedAt: string | null;
  deliveredAt: string | null;
  deliveryCharge: number | null;
  // It was put into the Excel file for the delivery company's system, and
  // waits to be confirmed as created there.
  exported?: boolean;
  // Our own airway bill: printed, or still to print (an order with one of
  // our riders). Nothing when it is not one of ours to print.
  ownAwb?: { printed: boolean; words: string } | null;
  // Packing: when it was marked packed, or put on hold for packing (one or
  // the other, or neither), written out with who did it. Only where the
  // pop-up may change it.
  packing?: { packedAt: string | null; holdAt: string | null };
  // A gift goes into the parcel: what it is, written out ("Scarf (size M)").
  gift?: string | null;
  // Starred, the highest priority: when and by whom, written out. Nothing
  // when it has no star.
  star?: string | null;
  // When the customer wants the parcel ("After 6 PM"), when it was said.
  deliveryTime?: string | null;
  // The products in it, one picture each (none when a product has no photo
  // yet). Only the board shows them.
  pictures?: { name: string; src: string | null }[];
  // The rest of what was typed on the order, shown in the pop-up beside
  // the steps with a copy button each (the board sends it; the list has
  // all of this in its own columns).
  facts?: OrderFacts;
};

export type OrderFacts = {
  // The FO number as saved, when it has one.
  ref: string | null;
  date: string;
  phone2: string | null;
  city: string | null;
  area: string | null;
  street: string | null;
  // The address as one line, for an old order saved without its parts.
  address: string | null;
  instruction: string | null;
  // When the customer wants the parcel, as it was said.
  deliveryTime: string | null;
  // The place the customer sent on WhatsApp, and its exact point when it
  // says one.
  pin: string | null;
  pinAt: { lat: number; lon: number } | null;
  // What is in it, product by product: ["Linen Shirt", ["1 M Black", "2 S White"]].
  products: [string, string[]][];
  // The COD as a plain number ("159.00"), nothing when it was paid beforehand.
  codPlain: string | null;
  // The latest note on the order.
  note: string | null;
  // Our own airway bill: its number, whether its label can be printed from
  // here, and every time it was printed (the latest first).
  awb?: { number: string; canPrint: boolean; prints: { at: string; by: string | null }[] };
};

// Which part of the pop-up to open on.
export type ActionView = "steps" | "return" | "cancel";

// The "Actions" button on an order, and its pop-up.
export function OrderActions({
  order,
  companies,
  currency,
}: {
  order: OrderCard;
  companies: Company[];
  currency: string;
}) {
  const [open, setOpen] = useState(false);
  // The button fills up as the three steps get ticked: a third for each,
  // yellow on the way and green once delivered.
  const done = { new: 0, portal: 1, dispatched: 2, delivered: 3, closed: 0 }[order.stage];
  const upTo = `${Math.round((done / 3) * 100)}%`;
  const fill = done === 3 ? "#6ee7b7" : "#fcd34d";
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label={`Actions for order ${order.name}`}
        data-progress={done}
        title={
          `${done} of 3 steps done` +
          (order.company ? ` · ${order.company}` : "") +
          (order.deliveryCharge !== null
            ? ` · ${currency} ${order.deliveryCharge.toFixed(2)}`
            : "")
        }
        style={
          done
            ? { background: `linear-gradient(to right, ${fill} ${upTo}, #ffffff ${upTo})` }
            : undefined
        }
        className="btn-secondary btn-sm whitespace-nowrap"
      >
        <ListChecks className="size-3.5" /> Actions
      </button>
      {open && (
        <StepsModal
          order={order}
          companies={companies}
          currency={currency}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}

// Tick what has happened to an order so far, or end it: cancel it, or (once
// delivered) turn it into a return or start an exchange. `preset` opens it
// with the ticks already set for a step (used when a card is dropped on a
// column of the board); nothing is saved until Save is pressed.
export function StepsModal({
  order,
  companies,
  currency,
  preset,
  way,
  hold,
  packed: packedFirst,
  start = "steps",
  limited = false,
  onClose,
}: {
  order: OrderCard;
  companies: Company[];
  currency: string;
  preset?: Stage;
  // The card was dropped on its rider's or company's list from "Assigned
  // for AWB" (true: it opens with Packed ticked), or back onto "Assigned
  // for AWB" (false: with Packed unticked).
  packed?: boolean;
  // The card was dropped on the list "On hold for packing" (true), or
  // taken out of it (false): the pop-up opens with that ticked or not.
  hold?: boolean;
  // With `preset`: the way out to open on (the card was dropped on the
  // riders' list, or on the delivery company's).
  way?: Way;
  start?: ActionView;
  // For the Logistics Manager: the steps and Cancel only. No return or
  // exchange, and no way into the full order or the settings.
  limited?: boolean;
  onClose: () => void;
}) {
  const [result, run, pending] = useActionState(setOrderProgress.bind(null, order.id), null);
  // The state the pop-up was opened on. The ticks below are from then too,
  // so if someone else moves the order meanwhile, saving stays refused until
  // the pop-up is opened again (the page under it may refresh; this does not).
  const [openedOn] = useState(order.status);
  // Likewise who it was with, and whether it was packed or on hold: someone
  // else (a packer's scan, say) may change those while this is open.
  const [openedWith] = useState({
    carrier: `${order.companyId ?? ""}|${order.riderId ?? ""}`,
    packed: !!order.packing?.packedAt,
    hold: !!order.packing?.holdAt,
  });
  const [returned, sendBack, returning] = useActionState(createReturn.bind(null, order.id), null);
  const [cancelled, cancel, cancelling] = useActionState(cancelOrder.bind(null, order.id), null);
  const [seen, setSeen] = useState({ result, returned, cancelled });
  const [view, setView] = useState<ActionView>(start);
  const rank = { new: 0, portal: 1, dispatched: 2, delivered: 3 };
  // The first step goes one of two ways: into a delivery company's portal,
  // or to one of our own riders.
  const firstDone = preset ? rank[preset] >= 1 : order.portalAt !== null;
  const byRider = preset && way ? way === "rider" : !!order.riderId || order.outWay === "rider";
  const [portal, setPortal] = useState(firstDone && !byRider);
  const [viaRider, setViaRider] = useState(firstDone && byRider);
  const [riders, setRiders] = useState<RiderChoice[] | null>(null);
  const [riderId, setRiderId] = useState(order.riderId ?? "");
  // A tile is pressed anywhere on it: outside its own box, words and fields,
  // a click still ticks (or unticks) its box.
  const tile = (event: React.MouseEvent<HTMLElement>) => {
    if ((event.target as HTMLElement).closest("input, select, textarea, button, a, label")) return;
    event.currentTarget.querySelector<HTMLInputElement>('input[type="checkbox"]')?.click();
  };
  useEffect(() => {
    let gone = false;
    ridersNow().then((list) => {
      if (!gone) setRiders(list);
    });
    return () => {
      gone = true;
    };
  }, []);
  // The cash the rider took: as recorded, else what the customer owed.
  const [cash, setCash] = useState<string | null>(
    order.riderCash == null ? null : order.riderCash.toFixed(2),
  );
  const [dispatched, setDispatched] = useState(
    preset ? rank[preset] >= 2 : order.dispatchedAt !== null,
  );
  const [delivered, setDelivered] = useState(
    preset ? rank[preset] >= 3 : order.deliveredAt !== null,
  );
  // Packing: packed, or on hold for packing (never both). A parcel that
  // goes out is no longer on hold.
  const [packed, setPacked] = useState((packedFirst ?? !!order.packing?.packedAt) && hold !== true);
  const [onHold, setOnHold] = useState(
    (hold ?? !!order.packing?.holdAt) && !(preset ? rank[preset] >= 2 : order.dispatchedAt !== null),
  );
  const [companyId, setCompanyId] = useState(order.companyId ?? "");
  // Not typed yet (null): the box follows the company's usual charge. Once
  // someone types, or empties the box to type a new amount, it is theirs.
  const [charge, setCharge] = useState<string | null>(
    order.deliveryCharge === null ? null : String(order.deliveryCharge),
  );
  // A return: the pieces the customer holds (fetched when the return part
  // opens), and which of them are picked to come back.
  const [held, setHeld] = useState<
    { paid: number; deliveryFee: number; pieces: HeldPiece[] } | { error: string } | null
  >(null);
  const [picks, setPicks] = useState<Record<string, number>>({});
  useEffect(() => {
    if (view !== "return" || held !== null) return;
    let gone = false;
    customerHolds(order.id)
      .then((found) => {
        if (gone) return;
        setHeld(found);
        if ("error" in found) return;
        // Ticks stay only for pieces that are (still) there; one piece only
        // needs no choosing.
        setPicks((current) => {
          const still = Object.fromEntries(
            Object.entries(current).filter(([id, count]) =>
              found.pieces.some((piece) => piece.id === id && count <= piece.quantity),
            ),
          );
          return piecesOf(found.pieces) === 1 ? { [found.pieces[0].id]: 1 } : still;
        });
      })
      .catch(() => {
        if (!gone) setHeld({ error: "The items could not be loaded. Check the connection and try again." });
      });
    return () => {
      gone = true;
    };
  }, [view, held, order.id]);
  const [returnFee, setReturnFee] = useState<string | null>(null);
  const [returnCharge, setReturnCharge] = useState<string | null>(null);
  const [opened, setOpened] = useState(false);
  const [cancelFee, setCancelFee] = useState<string | null>(null);
  // Why it is cancelled: one of the presets, chosen before it can be.
  const [why, setWhy] = useState<CancelReason | null>(null);
  // (Kept while the pop-up is open: going Back and choosing again keeps it.)
  const [whyNote, setWhyNote] = useState("");

  // Saved: the page behind already shows the change.
  if (result !== seen.result || returned !== seen.returned || cancelled !== seen.cancelled) {
    setSeen({ result, returned, cancelled });
    // A return that was refused: the items are read again, in case they
    // were what changed.
    if (returned !== seen.returned && returned?.error) setHeld(null);
    if (
      (result !== seen.result && result?.ok) ||
      (returned !== seen.returned && returned?.ok) ||
      (cancelled !== seen.cancelled && cancelled?.ok)
    ) {
      onClose();
    }
  }

  // (With one company only, it is the one once the parcel goes out.)
  const companyChosen = companyId || (companies.length === 1 && dispatched ? companies[0].id : "");
  const company = viaRider ? undefined : companies.find((c) => c.id === companyChosen);
  // The riders to choose from: the list, and the one the order is with
  // (there before the list has arrived, or after their access was removed).
  const riderList =
    order.riderId && !(riders ?? []).some((one) => one.id === order.riderId)
      ? [
          { id: order.riderId, name: order.rider ?? "The rider", fee: order.deliveryCharge ?? 0 } as RiderChoice,
          ...(riders ?? []),
        ]
      : (riders ?? []);
  // (With one rider only, they are the one once the parcel goes out.)
  const riderChosen = riderId || (riderList.length === 1 && dispatched ? riderList[0].id : "");
  const rider = riderList.find((one) => one.id === riderChosen);
  const usual = viaRider ? (rider ? rider.fee.toFixed(2) : "0.00") : company ? company.rate.toFixed(2) : "";
  const cashShown = cash ?? (order.codDue ?? 0).toFixed(2);
  // What an Owner is asked about once this is saved: what is less than the
  // COD, without the part the customer paid to the office another way.
  const cashLess = (order.codDue ?? 0) - Number(plainNumber(cashShown) || 0);
  const settledPart = order.paidToOffice ?? 0;
  const cashMissing = cashLess - settledPart > -0.005 ? cashLess - settledPart : cashLess;
  const chargeShown = charge ?? usual;
  const returnFeeShown = returnFee ?? usual;
  const returnChargeShown = returnCharge ?? usual;
  const cancelFeeShown = cancelFee ?? (company ? company.openedFee.toFixed(2) : "10.00");
  // A return: the customer is paid back what they paid, less the part of
  // the delivery cost they cover; the company's charge for the trip comes
  // off the payout; the gap between the two is what the return costs.
  // (Read as the server reads them: "12,5" is twelve and a half.)
  const covers = Math.max(Number(plainNumber(returnFeeShown)) || 0, 0);
  const tripCost = Math.max(Number(plainNumber(returnChargeShown)) || 0, 0);
  const pieces = held && !("error" in held) ? held.pieces : [];
  const paidInAll = held && !("error" in held) ? held.paid : order.paid;
  const picked = new Map(Object.entries(picks).filter(([, count]) => count > 0));
  const pickedCount = piecesPicked(picked);
  const everything = pieces.length > 0 && pickedAll(pieces, picked);
  // What comes back to them for the pieces picked: all they paid, or what
  // they paid less the price of the pieces they keep.
  const feePaid = held && !("error" in held) ? held.deliveryFee : 0;
  const keptPieces = piecesOf(pieces) - pickedCount;
  const paidForThese = pieces.length
    ? paidForPicked(paidInAll, pieces, picked, feePaid)
    : order.paid;
  const refund = Math.max(paidForThese - covers, 0);
  const returnGap = tripCost - covers;
  const out = order.stage === "dispatched";
  const isDelivered = order.stage === "delivered";

  const row = "flex items-start gap-3 rounded-lg border border-stone-200 px-3 py-2.5";
  // (A tile that is pressed anywhere.)
  const press = " cursor-pointer transition hover:border-brand-300 hover:bg-brand-50/40";
  const box = "mt-0.5 size-4 cursor-pointer accent-[#5b4fd9]";
  const when = (text: string | null) =>
    text && <span className="ml-2 text-xs font-normal text-stone-500">done {text}</span>;
  const money = (value: number) => `${currency} ${value.toFixed(2)}`;

  if (view === "return") {
    return (
      <Modal
        title={`Return for Order ${order.name}`}
        subtitle={`${order.customer} — ${order.contents}`}
        onClose={onClose}
      >
        <form
          data-order-return
          onSubmit={(event) => {
            event.preventDefault();
            if (returning) return;
            const data = new FormData(event.currentTarget);
            startTransition(() => sendBack(data));
          }}
        >
          <div className="space-y-3 p-4 text-sm">
            <p className="rounded-lg bg-amber-50 px-3 py-2 text-amber-900">
              The delivery company collects the parcel and brings it back. You send the customer
              their money by bank transfer, less the delivery cost they cover. The items go back
              into stock when you mark them received on the order.
            </p>
            <input
              type="hidden"
              name="pieces"
              value={JSON.stringify([...picked].map(([id, quantity]) => ({ id, quantity })))}
            />
            <fieldset data-return-items className="rounded-lg border border-stone-200">
              <legend className="sr-only">Which items is the customer returning?</legend>
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-stone-200 bg-stone-50 px-3 py-2">
                <span className="font-bold">Which items is the customer returning?</span>
                {piecesOf(pieces) > 1 && (
                  <button
                    type="button"
                    data-pick-all
                    onClick={() =>
                      setPicks(
                        everything
                          ? {}
                          : Object.fromEntries(pieces.map((piece) => [piece.id, piece.quantity])),
                      )
                    }
                    className="cursor-pointer text-xs font-semibold text-brand hover:underline"
                  >
                    {everything ? "Untick all" : "All of them"}
                  </button>
                )}
              </div>
              {held === null ? (
                <p className="px-3 py-3 text-stone-500">Loading the items…</p>
              ) : "error" in held ? (
                <p role="alert" className="px-3 py-3 font-semibold text-rose-700">
                  {held.error}{" "}
                  <button
                    type="button"
                    onClick={() => setHeld(null)}
                    className="cursor-pointer font-semibold text-brand underline"
                  >
                    Try again
                  </button>
                </p>
              ) : (
                <PiecePicker pieces={pieces} picks={picks} onPick={setPicks} />
              )}
              {pieces.length > 0 && (
                <p data-picked-count className="border-t border-stone-200 px-3 py-2 text-xs text-stone-600">
                  {pickedCount === 0
                    ? "Tick what comes back. What is not ticked stays with the customer."
                    : everything
                      ? "Everything comes back."
                      : `${pickedCount} of ${piecesOf(pieces)} pieces come back. The customer keeps the rest.`}
                </p>
              )}
            </fieldset>
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="block">
                <span className="label">Delivery cost the customer covers ({currency})</span>
                <input
                  name="returnFee"
                  aria-label="Delivery cost the customer covers"
                  inputMode="decimal"
                  value={returnFeeShown}
                  onChange={(event) => setReturnFee(event.target.value)}
                  placeholder="0.00"
                  className="input tabular-nums"
                />
                <span className="mt-1 block text-xs text-stone-500">
                  Normally the full charge. Lower it if they argued, or 0 if they want everything
                  back.
                </span>
              </label>
              <label className="block">
                <span className="label">
                  {company ? company.name : "Delivery company"} charges for the return ({currency})
                </span>
                <input
                  name="returnCharge"
                  aria-label="Return charge"
                  inputMode="decimal"
                  value={returnChargeShown}
                  onChange={(event) => setReturnCharge(event.target.value)}
                  placeholder="0.00"
                  className="input tabular-nums"
                />
                <span className="mt-1 block text-xs text-stone-500">Comes off your payout.</span>
              </label>
            </div>
            <dl
              data-return-math
              className="rounded-lg border border-stone-200 px-3 py-1 tabular-nums"
            >
              <div className="flex justify-between border-b border-stone-100 py-1.5">
                <dt>Customer paid</dt>
                <dd>{money(paidInAll)}</dd>
              </div>
              {pickedCount > 0 && !everything && (
                <div data-return-part className="flex justify-between border-b border-stone-100 py-1.5">
                  <dt>
                    {keptPieces === 1 ? "The 1 item they keep" : `The ${keptPieces} items they keep`}
                    <span className="block text-xs text-stone-500">
                      at the price for {keptPieces === 1 ? "one piece" : "that many pieces"} on the day of the order
                      {feePaid > 0 ? `, plus the ${money(feePaid)} delivery they were charged` : ""}
                    </span>
                  </dt>
                  <dd className="shrink-0 pl-3 whitespace-nowrap">− {money(paidInAll - paidForThese)}</dd>
                </div>
              )}
              <div className="flex justify-between border-b border-stone-100 py-1.5">
                <dt>Delivery cost they cover</dt>
                <dd>− {money(covers)}</dd>
              </div>
              <div className="flex justify-between py-1.5 font-bold">
                <dt>Refund to the customer (bank transfer)</dt>
                <dd data-refund>{money(refund)}</dd>
              </div>
            </dl>
            <p data-return-gap className="rounded-lg bg-stone-100 px-3 py-2 font-semibold">
              {returnGap > 0.004
                ? `You pay ${money(returnGap)} of the return delivery yourself.`
                : returnGap < -0.004
                  ? `The customer covers ${money(-returnGap)} more than the return delivery costs.`
                  : "The customer covers the whole return delivery."}
            </p>
            {returned?.error && (
              <p role="alert" className="text-sm font-semibold text-rose-700">
                {returned.error}
              </p>
            )}
          </div>
          <footer className="flex flex-wrap items-center gap-2 border-t border-stone-200 bg-stone-50 px-4 py-3">
            <button type="button" onClick={() => setView("steps")} className="btn-secondary">
              <ArrowLeft className="size-4" /> Back
            </button>
            <button
              type="submit"
              disabled={returning || pickedCount === 0}
              title={pickedCount === 0 ? "Tick the items the customer is returning." : undefined}
              className="btn ml-auto bg-rose-600 px-5 hover:bg-rose-700"
            >
              <Undo2 className="size-4" /> {returning ? "Creating…" : "Create Return"}
            </button>
          </footer>
        </form>
      </Modal>
    );
  }

  if (view === "cancel") {
    return (
      <Modal
        title={`Cancel Order ${order.name}`}
        subtitle={`${order.customer} — ${order.contents}`}
        onClose={onClose}
      >
        <form
          data-order-cancel
          onSubmit={(event) => {
            event.preventDefault();
            if (cancelling) return;
            const data = new FormData(event.currentTarget);
            startTransition(() => cancel(data));
          }}
        >
          <div className="space-y-3 p-4 text-sm">
            <p className="rounded-lg bg-amber-50 px-3 py-2 text-amber-900">
              {out
                ? "No money is collected and no delivery charge is taken. The parcel comes back with the driver: its items go back into stock when you mark them received on the order."
                : "No money is collected and no delivery charge is taken. Its items go straight back into stock."}
            </p>
            <div data-cancel-reasons>
              <span className="label">Why is it cancelled?</span>
              <div className="flex flex-wrap gap-2">
                {cancelReasons.map((one) => (
                  <button
                    key={one}
                    type="button"
                    data-cancel-reason={one}
                    aria-pressed={why === one}
                    onClick={() => setWhy(one)}
                    className={
                      "rounded-lg border px-3 py-1.5 text-sm font-semibold " +
                      (why === one
                        ? "border-brand bg-brand-50 text-brand-700"
                        : "border-stone-300 bg-white text-stone-700 hover:bg-stone-50")
                    }
                  >
                    {cancelReasonLabel[one]}
                  </button>
                ))}
              </div>
              <input type="hidden" name="reason" value={why ?? ""} />
              {why === "other" && (
                <input
                  name="note"
                  aria-label="Why it is cancelled"
                  value={whyNote}
                  onChange={(event) => setWhyNote(event.target.value)}
                  maxLength={200}
                  placeholder="Write why, in a few words"
                  autoFocus
                  className="input mt-2 w-full"
                />
              )}
            </div>
            {out && !order.riderId && (
              <div className={row}>
                <input
                  id={`opened-${order.id}`}
                  type="checkbox"
                  name="opened"
                  checked={opened}
                  onChange={(event) => setOpened(event.target.checked)}
                  className={box}
                />
                <div className="min-w-0 flex-1">
                  <label htmlFor={`opened-${order.id}`} className="cursor-pointer font-semibold">
                    Customer opened the parcel, then cancelled
                  </label>
                  {opened && (
                    <label className="mt-2 block">
                      <span className="label">
                        {company ? company.name : "The delivery company"} charges ({currency})
                      </span>
                      <input
                        name="cancelFee"
                        aria-label="Charge for the opened parcel"
                        inputMode="decimal"
                        value={cancelFeeShown}
                        onChange={(event) => setCancelFee(event.target.value)}
                        placeholder="0.00"
                        className="input max-w-40 tabular-nums"
                      />
                      <span className="mt-1 block text-xs text-stone-500">
                        This comes off your payout.
                      </span>
                    </label>
                  )}
                </div>
              </div>
            )}
            {cancelled?.error && (
              <p role="alert" className="text-sm font-semibold text-rose-700">
                {cancelled.error}
              </p>
            )}
          </div>
          <footer className="flex flex-wrap items-center gap-2 border-t border-stone-200 bg-stone-50 px-4 py-3">
            <button type="button" onClick={() => setView("steps")} className="btn-secondary">
              <ArrowLeft className="size-4" /> Back
            </button>
            <button
              type="submit"
              disabled={cancelling}
              className="btn ml-auto bg-rose-600 px-5 hover:bg-rose-700"
            >
              <Ban className="size-4" /> {cancelling ? "Cancelling…" : "Cancel Order"}
            </button>
          </footer>
        </form>
      </Modal>
    );
  }

  const facts = order.facts;
  return (
    <Modal
      title={`Order ${order.name}`}
      subtitle={`${order.customer} — tick what has been done`}
      onClose={onClose}
      wide={!!facts}
    >
      <form
        data-order-steps
        onSubmit={(event) => {
          event.preventDefault();
          if (pending) return;
          const data = new FormData(event.currentTarget);
          startTransition(() => run(data));
        }}
      >
        <input type="hidden" name="was" value={openedOn} />
        <input type="hidden" name="wasCarrier" value={openedWith.carrier} />
        <div className={facts ? "md:grid md:grid-cols-2 md:divide-x md:divide-stone-200" : ""}>
        {facts && <Facts order={order} facts={facts} />}
        <div className="space-y-2.5 p-4 text-sm">
          {facts && (
            <h3 className="text-xs font-bold tracking-wide text-stone-500 uppercase">Actions</h3>
          )}
          {/* (Only where the order's star is known: the board, the list, the order's page, the riders.) */}
          {order.star !== undefined && order.deliveredAt === null && order.stage !== "closed" && (
            <StarButton order={order} />
          )}
          {order.missing > 0 && order.dispatchedAt === null && (
            <p
              data-steps-no-stock
              className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-900"
            >
              {order.missing} {order.missing === 1 ? "piece" : "pieces"} of this order{" "}
              {order.missing === 1 ? "is" : "are"} not in stock yet. If the stock has come in,
              add it to the product first, so the numbers stay right.
            </p>
          )}
          {order.riderNote && (
            <p
              data-rider-problem
              className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-800"
            >
              {order.rider ?? "The rider"} could not deliver it: {order.riderNote}
            </p>
          )}
          {/* The first step goes one of two ways. */}
          <div data-first-step>
            <div className="grid grid-cols-2 gap-2">
              <div data-tile onClick={tile} className={row + press + (portal ? " border-brand-300 bg-brand-50/60" : "")}>
                <input
                  id={`portal-${order.id}`}
                  type="checkbox"
                  name="portal"
                  checked={portal}
                  onChange={(event) => {
                    setPortal(event.target.checked);
                    if (event.target.checked) setViaRider(false);
                    // Undoing a step undoes the ones after it.
                    else {
                      setDispatched(false);
                      setDelivered(false);
                    }
                  }}
                  className={box}
                />
                <label htmlFor={`portal-${order.id}`} className="min-w-0 cursor-pointer font-semibold">
                  Created in delivery portal
                  {!order.riderId && when(order.portalAt)}
                </label>
              </div>
              <div data-tile onClick={tile} className={row + press + (viaRider ? " border-brand-300 bg-brand-50/60" : "")}>
                <input
                  id={`rider-${order.id}`}
                  type="checkbox"
                  name="rider"
                  checked={viaRider}
                  onChange={(event) => {
                    setViaRider(event.target.checked);
                    if (event.target.checked) setPortal(false);
                    else {
                      setDispatched(false);
                      setDelivered(false);
                    }
                  }}
                  className={box}
                />
                <label htmlFor={`rider-${order.id}`} className="min-w-0 cursor-pointer font-semibold">
                  Assign to private rider
                  {!!order.riderId && when(order.portalAt)}
                </label>
              </div>
            </div>
            {portal && (
              <div className="mt-2">
                {/* A button for each company, like the riders'. */}
                <span className="label" id={`companies-${order.id}`}>
                  Which company?
                </span>
                <input type="hidden" name="companyId" value={companyChosen} />
                <div
                  role="radiogroup"
                  aria-labelledby={`companies-${order.id}`}
                  data-company-choices
                  className="flex flex-wrap gap-2"
                >
                  {companies.map((c) => {
                    const on = c.id === companyChosen;
                    return (
                      <button
                        key={c.id}
                        type="button"
                        role="radio"
                        aria-checked={on}
                        data-company-choice={c.id}
                        // (Pressed again, it is taken off: no company yet.)
                        onClick={() => setCompanyId(on ? "" : c.id)}
                        className={
                          "flex cursor-pointer items-center gap-1.5 rounded-lg border-2 px-3 py-1.5 text-sm font-bold transition " +
                          (on
                            ? "border-brand bg-brand text-white shadow-sm"
                            : "border-brand-300 bg-white text-brand-700 hover:bg-brand-50")
                        }
                      >
                        {on && <Check className="size-4 shrink-0" strokeWidth={3} />}
                        {c.name}
                        <span className={"text-xs font-semibold " + (on ? "text-white/80" : "text-stone-500")}>
                          {currency} {c.rate.toFixed(2)}
                        </span>
                      </button>
                    );
                  })}
                </div>
                {companies.length > 0 && !companyChosen && (
                  <p className="mt-1.5 text-xs text-stone-500" data-no-company-yet>
                    No company chosen yet: it waits in Assigned to Delivery Companies until one is.
                  </p>
                )}
                {companies.length === 0 && (
                  <p className="mt-1.5 text-xs text-amber-800">
                    No delivery companies yet.{" "}
                    <Link
                      href="/settings#delivery-companies"
                      onClick={onClose}
                      className="font-semibold underline"
                    >
                      Add them in Settings
                    </Link>{" "}
                    with their name and delivery charge.
                  </p>
                )}
              </div>
            )}
            {viaRider && (
              <div className="mt-2">
                {/* A button for each rider, in the rider's own colour. */}
                <span className="label" id={`riders-${order.id}`}>
                  Which rider?
                </span>
                <input type="hidden" name="riderId" value={riderChosen} />
                <div
                  role="radiogroup"
                  aria-labelledby={`riders-${order.id}`}
                  data-rider-choices
                  className="flex flex-wrap gap-2"
                >
                  {riders === null && riderList.length === 0 && (
                    <span className="py-1.5 text-xs text-stone-500">Loading the riders…</span>
                  )}
                  {riderList.map((one) => {
                    const on = one.id === riderChosen;
                    const colour = one.colour ?? "#5b4fd9";
                    return (
                      <button
                        key={one.id}
                        type="button"
                        role="radio"
                        aria-checked={on}
                        data-rider-choice={one.id}
                        // (Pressed again, they are taken off: no rider yet.)
                        onClick={() => setRiderId(on ? "" : one.id)}
                        style={
                          on
                            ? { backgroundColor: colour, borderColor: colour, color: "#ffffff" }
                            : { borderColor: colour, color: colour }
                        }
                        className={
                          "flex cursor-pointer items-center gap-1.5 rounded-lg border-2 px-3 py-1.5 text-sm font-bold transition " +
                          (on ? "shadow-sm" : "bg-white hover:bg-stone-50")
                        }
                      >
                        {on && <Check className="size-4 shrink-0" strokeWidth={3} />}
                        {one.name}
                      </button>
                    );
                  })}
                </div>
                {riders !== null && riderList.length === 0 ? (
                  <p className="mt-1.5 text-xs text-amber-800" data-no-riders>
                    No riders yet. An Owner adds them under Staff, with the role Rider.
                  </p>
                ) : riderChosen ? (
                  <p className="mt-1.5 text-xs text-stone-500">
                    The rider sees this order on their phone, marks it picked up and delivered,
                    and hands over the cash they collect.
                  </p>
                ) : (
                  <p className="mt-1.5 text-xs text-stone-500" data-no-rider-yet>
                    No rider chosen yet: it waits in Assigned to Riders until one is.
                  </p>
                )}
              </div>
            )}
          </div>

          {/* Packing, until the parcel has gone out. */}
          {order.packing && order.dispatchedAt === null && (
            <div data-packing className="grid grid-cols-2 gap-2">
              <input type="hidden" name="packing" value="1" />
              <input type="hidden" name="wasPacked" value={openedWith.packed ? "1" : "0"} />
              <input type="hidden" name="wasHold" value={openedWith.hold ? "1" : "0"} />
              <div data-tile onClick={tile} className={row + press + (packed ? " border-emerald-300 bg-emerald-50/70" : "")}>
                <input
                  id={`packed-${order.id}`}
                  type="checkbox"
                  name="packed"
                  checked={packed}
                  onChange={(event) => {
                    setPacked(event.target.checked);
                    if (event.target.checked) setOnHold(false);
                  }}
                  className={box}
                />
                <label htmlFor={`packed-${order.id}`} className="min-w-0 cursor-pointer font-semibold">
                  Packed
                  {order.packing.packedAt && (
                    <span className="block text-xs font-normal text-stone-500">{order.packing.packedAt}</span>
                  )}
                </label>
              </div>
              <div
                data-tile
                onClick={tile}
                className={row + (dispatched ? "" : press) + (onHold ? " border-red-300 bg-red-50/70" : "")}
              >
                <input
                  id={`pack-hold-${order.id}`}
                  type="checkbox"
                  name="packHold"
                  checked={onHold}
                  disabled={dispatched}
                  title={dispatched ? "It is ticked as dispatched, so it is not on hold." : undefined}
                  onChange={(event) => {
                    setOnHold(event.target.checked);
                    if (event.target.checked) setPacked(false);
                  }}
                  className={box}
                />
                <label htmlFor={`pack-hold-${order.id}`} className="min-w-0 cursor-pointer font-semibold">
                  On hold for packing
                  {order.packing.holdAt && (
                    <span className="block text-xs font-normal text-stone-500">{order.packing.holdAt}</span>
                  )}
                </label>
              </div>
            </div>
          )}

          <div data-tile onClick={tile} className={row + press + (dispatched ? " border-brand-300 bg-brand-50/60" : "")}>
            <input
              id={`dispatched-${order.id}`}
              type="checkbox"
              name="dispatched"
              checked={dispatched}
              onChange={(event) => {
                setDispatched(event.target.checked);
                if (event.target.checked) {
                  setPortal(!viaRider);
                  setOnHold(false);
                } else setDelivered(false);
              }}
              className={box}
            />
            <label htmlFor={`dispatched-${order.id}`} className="cursor-pointer font-semibold">
              Dispatched
              {when(order.dispatchedAt)}
            </label>
          </div>

          {/* (Once it is ticked it holds fields: only its box and its name untick it.) */}
          <div
            data-tile
            onClick={delivered ? undefined : tile}
            className={row + (delivered ? " border-brand-300 bg-brand-50/60" : press)}
          >
            <input
              id={`delivered-${order.id}`}
              type="checkbox"
              name="delivered"
              checked={delivered}
              onChange={(event) => {
                setDelivered(event.target.checked);
                if (event.target.checked) {
                  setPortal(!viaRider);
                  setDispatched(true);
                  setOnHold(false);
                }
              }}
              className={box}
            />
            <div className="min-w-0 flex-1">
              <label htmlFor={`delivered-${order.id}`} className="cursor-pointer font-semibold">
                Delivered
                {when(order.deliveredAt)}
              </label>
              {delivered && viaRider && (
                <label className="mt-2 block">
                  <span className="label">Cash the rider collected ({currency})</span>
                  <input
                    name="riderCash"
                    aria-label="Cash the rider collected"
                    inputMode="decimal"
                    value={cashShown}
                    onChange={(event) => setCash(event.target.value)}
                    placeholder="0.00"
                    className="input max-w-40 tabular-nums"
                  />
                  <span className="mt-1 block text-xs text-stone-500">
                    It is with {rider ? rider.name : "the rider"} until they hand it over.
                  </span>
                  {cashMissing >= 0.01 && (
                    <span className="mt-1 block text-xs font-semibold text-rose-700" data-cash-short>
                      Less than the COD of {formatMoney(order.codDue ?? 0, currency)}: it goes on the list &quot;Cash
                      missing&quot; on Riders, for an Owner to say what the rest is.
                    </span>
                  )}
                </label>
              )}
              {delivered && (
                <label className="mt-2 block">
                  <span className="label">
                    {viaRider ? `What this delivery costs you (${currency})` : `Confirm the delivery charge (${currency})`}
                  </span>
                  <input
                    name="deliveryCharge"
                    aria-label="Delivery charge"
                    inputMode="decimal"
                    value={chargeShown}
                    onChange={(event) => setCharge(event.target.value)}
                    placeholder="0.00"
                    className="input max-w-40 tabular-nums"
                  />
                  <span className="mt-1 block text-xs text-stone-500">
                    {viaRider
                      ? `What you pay ${rider ? rider.name : "the rider"} for this delivery. 0 if they are on a salary only.`
                      : company
                        ? `${company.name} usually charges ${currency} ${company.rate.toFixed(2)}. Change it if this area cost something else. It comes off the COD they pay you.`
                        : "What the delivery company keeps from the COD for this order."}
                  </span>
                </label>
              )}
            </div>
          </div>

          {result?.error && (
            <p role="alert" className="text-sm font-semibold text-rose-700">
              {result.error}
            </p>
          )}

          {/* How an order ends: delivered ones can come back or be swapped,
              the others can be cancelled. */}
          {isDelivered && order.exchangedWith ? (
            <p
              data-exchanged-note
              className="border-t border-stone-200 pt-3 text-xs text-stone-600"
            >
              This order was exchanged with <b>{order.exchangedWith}</b>. A return or another
              exchange is made on that order, since the customer now has its pieces.
            </p>
          ) : isDelivered && limited ? null : isDelivered ? (
            <div className="grid grid-cols-2 gap-2 border-t border-stone-200 pt-3">
              <button type="button" onClick={() => setView("return")} className="btn-secondary">
                <Undo2 className="size-4" /> Create Return
              </button>
              <Link
                href={`/orders/new?exchange=${order.id}`}
                // Left open, this pop-up would still be here (with old
                // ticks) when the list is come back to.
                onClick={onClose}
                className="btn-secondary"
              >
                <Repeat className="size-4" /> Create Exchange
              </Link>
            </div>
          ) : (
            <div className="border-t border-stone-200 pt-3">
              <button
                type="button"
                onClick={() => setView("cancel")}
                className="btn-secondary w-full text-rose-700"
              >
                <Ban className="size-4" /> Cancel Order
              </button>
              {!limited && (
                <p className="mt-1.5 text-center text-xs text-stone-500">
                  A return or an exchange can be created once the order is delivered.
                </p>
              )}
            </div>
          )}
        </div>
        </div>

        <footer className="flex flex-wrap items-center gap-2 border-t border-stone-200 bg-stone-50 px-4 py-3">
          {!limited && (
            <Link
              href={`/orders/${order.id}`}
              onClick={onClose}
              className="text-xs font-semibold text-brand hover:underline"
            >
              Open the full order
            </Link>
          )}
          {/* Its tickets, and a new one about it (a piece that is not there, a complaint). */}
          {(order.tickets ?? []).map((ticket) => (
            <Link
              key={ticket.id}
              href={`/tickets?open=${ticket.id}`}
              onClick={onClose}
              data-order-ticket={ticket.name}
              title={ticket.words}
              className="inline-flex items-center gap-1 rounded bg-amber-100 px-1.5 py-0.5 text-xs font-semibold text-amber-900 hover:bg-amber-200"
            >
              <Ticket className="size-3.5" /> {ticket.name}
            </Link>
          ))}
          <Link
            href={`/tickets?new=${order.id}&kind=${isDelivered ? "complaint" : "stock"}`}
            onClick={onClose}
            data-order-ticket-new
            className="inline-flex items-center gap-1 text-xs font-semibold text-brand hover:underline"
          >
            <Ticket className="size-3.5" /> Make a ticket
          </Link>
          <span className="ml-auto flex gap-2">
            <button type="button" onClick={onClose} className="btn-secondary">
              Close
            </button>
            <button type="submit" disabled={pending} className="btn px-5">
              {pending ? "Saving…" : "Save"}
            </button>
          </span>
        </footer>
      </form>
    </Modal>
  );
}

// The pieces a customer holds, each with a tick box (and, for more than one
// of the same, how many): used to say what comes back on a return or an
// exchange.
export function PiecePicker({
  pieces,
  picks,
  onPick,
}: {
  pieces: HeldPiece[];
  picks: Record<string, number>;
  onPick: (next: Record<string, number>) => void;
}) {
  const set = (id: string, count: number) => {
    const next = { ...picks };
    if (count > 0) next[id] = count;
    else delete next[id];
    onPick(next);
  };
  return (
    <ul className="divide-y divide-stone-100">
      {pieces.map((piece) => {
        const count = picks[piece.id] ?? 0;
        return (
          <li
            key={piece.id}
            data-piece={piece.sku}
            className={"flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 " + (count ? "bg-brand-50" : "")}
          >
            <label className="flex min-w-0 flex-1 cursor-pointer items-start gap-2.5">
              <input
                type="checkbox"
                checked={count > 0}
                onChange={(event) => set(piece.id, event.target.checked ? piece.quantity : 0)}
                className="mt-0.5 size-4 shrink-0 cursor-pointer accent-[#5b4fd9]"
              />
              <span className="min-w-0">
                <span className="block font-semibold">
                  {piece.quantity > 1 ? `${piece.quantity} × ` : ""}
                  {piece.product}
                  {piece.what ? ` · ${piece.what}` : ""}
                </span>
                <span className="block text-xs text-stone-500">
                  {piece.sku}
                  {piece.from ? ` · kept from Order ${piece.from}` : ""}
                </span>
              </span>
            </label>
            {piece.quantity > 1 && count > 0 && (
              <span className="flex items-center gap-1.5 text-xs text-stone-600">
                <button
                  type="button"
                  aria-label="One less"
                  disabled={count <= 1}
                  onClick={() => set(piece.id, count - 1)}
                  className="btn-secondary btn-sm px-2"
                >
                  −
                </button>
                <b data-piece-count className="min-w-10 text-center text-sm tabular-nums text-stone-900">
                  {count} of {piece.quantity}
                </b>
                <button
                  type="button"
                  aria-label="One more"
                  disabled={count >= piece.quantity}
                  onClick={() => set(piece.id, count + 1)}
                  className="btn-secondary btn-sm px-2"
                >
                  +
                </button>
              </span>
            )}
          </li>
        );
      })}
    </ul>
  );
}

// The star of an order: pressed, the order has the highest priority (it
// comes first on the board and on its rider's screen); pressed again, the
// star is taken off. Saved at once, without the pop-up's Save.
function StarButton({ order }: { order: OrderCard }) {
  const [saving, work] = useTransition();
  // What was just pressed, shown at once (the order follows).
  const [wanted, setWanted] = useState<boolean | null>(null);
  const [error, setError] = useState<string | null>(null);
  const on = wanted ?? !!order.star;
  const press = () =>
    work(async () => {
      const next = !on;
      setWanted(next);
      setError(null);
      try {
        const result = await setOrderStar(order.id, next);
        if (result?.error) {
          setWanted(null);
          setError(result.error);
        }
      } catch {
        setWanted(null);
        setError("That did not go through. Check the connection and try again.");
      }
    });
  return (
    <div>
      <button
        type="button"
        data-star-button
        aria-pressed={on}
        disabled={saving}
        onClick={press}
        title={on ? (order.star ?? undefined) : undefined}
        className={
          "flex w-full cursor-pointer items-center gap-2.5 rounded-xl border px-3 py-2 text-left " +
          (on
            ? "border-amber-400 bg-amber-50 text-amber-950"
            : "border-stone-200 bg-white text-stone-700 hover:bg-stone-50")
        }
      >
        <Star className={"size-5 shrink-0 " + (on ? "fill-amber-400 text-amber-500" : "text-stone-400")} />
        <span className="min-w-0 flex-1">
          <b className="block text-sm">{on ? "Starred: highest priority" : "Mark as star"}</b>
          <span className="block text-xs opacity-80">
            {on
              ? "First on the board and on the rider's screen. Press to take the star off."
              : "Highest priority: it comes first on the board and on the rider's screen."}
          </span>
        </span>
      </button>
      {error && (
        <p role="alert" className="mt-1 text-xs font-semibold text-rose-700">
          {error}
        </p>
      )}
    </div>
  );
}

// Everything that was typed on the order, each piece with a copy button, to
// paste into the delivery company's system without leaving the board.
function Facts({ order, facts }: { order: OrderCard; facts: OrderFacts }) {
  const line = (label: string, value: string | null, copy?: { text?: string; label: string }) =>
    value ? (
      <div className="grid grid-cols-[6.5rem_minmax(0,1fr)] gap-x-2 py-1.5">
        <dt className="text-xs leading-5 text-stone-500">{label}</dt>
        <dd className="min-w-0 font-semibold break-words">
          {value}
          {copy && <CopyButton text={copy.text ?? value} label={copy.label} />}
        </dd>
      </div>
    ) : null;
  const parts = facts.city || facts.area || facts.street;
  return (
    <div data-order-facts className="p-4 text-sm max-md:border-b max-md:border-stone-200">
      <h3 className="text-xs font-bold tracking-wide text-stone-500 uppercase">Details</h3>
      <dl className="mt-1 divide-y divide-stone-100">
        {line("Order number", order.name, facts.ref ? { text: facts.ref, label: "order number" } : undefined)}
        {line("Order date", facts.date)}
        {line("Name", order.customer, { label: "name" })}
        {line("Mobile 1", order.phone, { label: "mobile" })}
        {line("Mobile 2", facts.phone2, { label: "second mobile" })}
        {line("City", facts.city, { label: "city" })}
        {line("Area", facts.area, { label: "area" })}
        {line("Street address", facts.street, { label: "street address" })}
        {!parts && line("Address", facts.address, { label: "address" })}
        {facts.products.length > 0 && (
          <div className="grid grid-cols-[6.5rem_minmax(0,1fr)] gap-x-2 py-1.5">
            <dt className="text-xs leading-5 text-stone-500">Items</dt>
            <dd className="min-w-0" data-facts-items>
              {facts.products.map(([product, what], index, all) => (
                <span key={product} className="block">
                  <span className="block text-[11px] text-stone-500">{product}</span>
                  <span className="font-semibold">{what.join(", ")}</span>
                  {index === all.length - 1 && (
                    <CopyButton
                      label="description"
                      text={all.map(([name, items]) => `${name} - ${items.join(", ")}`).join("; ")}
                    />
                  )}
                </span>
              ))}
            </dd>
          </div>
        )}
        {line("COD", order.cod, facts.codPlain ? { text: facts.codPlain, label: "COD" } : undefined)}
        <div className="grid grid-cols-[6.5rem_minmax(0,1fr)] gap-x-2 py-1.5" data-facts-instruction>
          <dt className="text-xs leading-5 text-stone-500">Instruction</dt>
          <dd className="min-w-0 font-semibold break-words">
            {facts.instruction ?? <span className="font-normal text-stone-400">—</span>}
            {facts.instruction && <CopyButton text={facts.instruction} label="instruction" />}
            <EditInstruction orderId={order.id} name={order.name} instruction={facts.instruction} />
          </dd>
        </div>
        <div className="grid grid-cols-[6.5rem_minmax(0,1fr)] gap-x-2 py-1.5" data-facts-delivery-time>
          <dt className="text-xs leading-5 text-stone-500">Customer&apos;s delivery time</dt>
          <dd className="min-w-0 font-semibold break-words">
            {facts.deliveryTime ?? <span className="font-normal text-stone-400">—</span>}
            {facts.deliveryTime && <CopyButton text={facts.deliveryTime} label="delivery time" />}
            <EditDeliveryTime orderId={order.id} name={order.name} deliveryTime={facts.deliveryTime} />
          </dd>
        </div>
        <div className="grid grid-cols-[6.5rem_minmax(0,1fr)] gap-x-2 py-1.5" data-facts-pin>
          <dt className="text-xs leading-5 text-stone-500">Pin location</dt>
          <dd className="min-w-0 font-semibold break-words">
            <PinLocation orderId={order.id} name={order.name} pin={facts.pin} exact={facts.pinAt} />
          </dd>
        </div>
        {order.gift && (
          <div className="grid grid-cols-[6.5rem_minmax(0,1fr)] gap-x-2 py-1.5" data-facts-gift>
            <dt className="text-xs leading-5 text-stone-500">Gift</dt>
            <dd className="flex min-w-0 items-start gap-1.5 font-semibold break-words text-pink-700">
              <Gift className="mt-0.5 size-4 shrink-0" /> {order.gift}
            </dd>
          </div>
        )}
        {line("Note", facts.note)}
        {line("Delivery by", order.company)}
        {facts.awb && <AwbLine orderId={order.id} awb={facts.awb} />}
      </dl>
    </div>
  );
}

// Our own airway bill in the pop-up: its number, a button to print its
// label, and (pressed) every time it was printed.
function AwbLine({ orderId, awb }: { orderId: string; awb: NonNullable<OrderFacts["awb"]> }) {
  const [shown, setShown] = useState(false);
  const [printing, work] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const print = () => {
    // The new tab is opened at once, while the click still counts as the
    // person's own (a browser stops tabs that open by themselves later).
    const tab = window.open("", "_blank");
    work(async () => {
      setError(null);
      try {
        const result = await printOwnAwb(orderId);
        if ("error" in result) {
          tab?.close();
          return setError(result.error);
        }
        if (tab) tab.location.href = result.url;
        else window.location.href = result.url;
      } catch {
        tab?.close();
        setError("That did not go through. Check the connection and try again.");
      }
    });
  };
  // "Delete AWB": the order is as if its label had never been printed.
  const forget = async () => {
    if (
      !(await confirmBox(
        `Delete the airway bill ${awb.number}? The order will show as not printed. You can print a new one any time.`,
        { title: "Delete AWB", yes: "Yes, delete it", no: "Keep it", danger: true },
      ))
    ) {
      return;
    }
    work(async () => {
      setError(null);
      try {
        const result = await deleteOwnAwb(orderId);
        if (result?.error) return setError(result.error);
        setShown(false);
      } catch {
        setError("That did not go through. Check the connection and try again.");
      }
    });
  };
  const times = awb.prints.length;
  return (
    <div
      className="grid grid-cols-[6.5rem_minmax(0,1fr)] gap-x-2 py-1.5"
      data-facts-awb={times > 0 ? "printed" : "missing"}
    >
      <dt className="text-xs leading-5 text-stone-500">AWB</dt>
      <dd className="min-w-0">
        <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="font-semibold tabular-nums" data-awb-number>
            {awb.number}
            <CopyButton text={awb.number} label="AWB number" />
          </span>
          {awb.canPrint && (
            <button
              type="button"
              onClick={print}
              disabled={printing}
              data-awb-print
              className="btn-secondary btn-sm ml-auto"
            >
              <Printer className="size-3.5" /> {printing ? "Opening…" : times > 0 ? "Print again" : "Print"}
            </button>
          )}
        </span>
        {times === 0 ? (
          <span className="block text-xs text-stone-500" data-awb-never>
            Not printed yet
          </span>
        ) : (
          <>
            <button
              type="button"
              onClick={() => setShown(!shown)}
              aria-expanded={shown}
              data-awb-history-open
              className="mt-0.5 inline-flex cursor-pointer items-center gap-1 rounded bg-yellow-200 px-1.5 py-0.5 text-left text-[11px] font-semibold text-yellow-900 hover:bg-yellow-300"
            >
              AWB printed {times === 1 ? "once" : `${times} times`} · last {awb.prints[0].at}
              <ChevronDown className={"size-3.5 shrink-0 transition-transform " + (shown ? "rotate-180" : "")} />
            </button>
            <button
              type="button"
              onClick={forget}
              disabled={printing}
              data-awb-delete
              className="mt-0.5 ml-2 inline-flex cursor-pointer items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-semibold text-rose-700 hover:bg-rose-50 disabled:opacity-50"
            >
              <Trash2 className="size-3.5" /> Delete AWB
            </button>
            {shown && (
              <ol data-awb-history className="mt-1 space-y-0.5 border-l-2 border-yellow-300 pl-2 text-xs text-stone-700">
                {awb.prints.map((one, index) => (
                  <li key={index}>
                    <b className="font-semibold">{one.at}</b>
                    {one.by ? ` · by ${one.by}` : ""}
                  </li>
                ))}
              </ol>
            )}
          </>
        )}
        {error && (
          <span role="alert" className="mt-1 block text-xs font-semibold text-rose-700">
            {error}
          </span>
        )}
      </dd>
    </div>
  );
}
