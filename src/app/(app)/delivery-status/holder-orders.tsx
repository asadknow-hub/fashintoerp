"use client";

import { Check, Copy, LoaderCircle } from "lucide-react";
import { useEffect, useState, useTransition } from "react";
import { IntentLink as Link } from "@/components/intent-link";
import { Modal } from "@/components/modal";
import { formatMoney } from "@/lib/format";
import type { HolderKind, HolderOrder } from "@/lib/holder-orders";
import { ordersOfHolder } from "./actions";

// A number of the table "By delivery company and rider" that can be
// clicked: a pop-up lists the orders behind it, with "Copy list" to send
// them on (to the delivery company or the rider, to check).

const titles: Record<HolderKind, string> = {
  dispatched: "Dispatched",
  delivered: "Delivered",
  failed: "Cancelled / Return",
  pending: "Not returned yet",
  returned: "Returned",
};
const few = (n: number, one: string, many = one + "s") => `${n} ${n === 1 ? one : many}`;
const dayWords = (day: string) =>
  new Date(day + "T00:00:00Z").toLocaleDateString("en-US", { timeZone: "UTC", day: "numeric", month: "short" });

export function HolderNumber({
  who,
  name,
  kind,
  since,
  until,
  currency,
  className = "",
  children,
}: {
  // Whose ("c:…", "r:…", "*" for everyone) and what they are called.
  who: string;
  name: string;
  kind: HolderKind;
  // The dates the page looks at.
  since: string;
  until: string;
  currency: string;
  className?: string;
  children: React.ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [orders, setOrders] = useState<HolderOrder[] | null>(null);
  const [cut, setCut] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loading, load] = useTransition();
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1600);
    return () => clearTimeout(timer);
  }, [copied]);

  const show = () => {
    setOpen(true);
    setOrders(null);
    setError(null);
    load(async () => {
      const found = await ordersOfHolder({ who, kind, since, until }).catch(() => ({
        error: "The list could not be read. Check the connection and try again.",
      }));
      if ("error" in found) setError(found.error);
      else {
        setOrders(found.orders);
        setCut(found.cut);
      }
    });
  };
  const parcels = kind === "pending" || kind === "returned";
  const dayHead = kind === "pending" ? "Sent back" : kind === "returned" ? "Received" : "Day";
  // The list as plain lines, to paste into a message.
  const text = () =>
    [
      `${name} · ${titles[kind]} · ${cut ? "the first " : ""}${few(orders?.length ?? 0, parcels ? "parcel" : "order")}`,
      ...(orders ?? []).map((one) =>
        [
          one.order,
          one.customer,
          one.phone,
          one.cod !== null ? `COD ${formatMoney(one.cod, currency)}` : "Paid",
          one.what,
          one.pieces !== null ? few(one.pieces, "piece") : null,
          one.day ? `${dayHead.toLowerCase()} ${dayWords(one.day)}` : null,
          one.days !== null ? `waiting ${few(one.days, "day")}` : null,
        ]
          .filter(Boolean)
          .join(" · "),
      ),
    ].join("\n");
  const copy = async () => {
    const value = text();
    try {
      await navigator.clipboard.writeText(value);
    } catch {
      // Older browsers, or a page not opened over https: copy the old way.
      const box = document.createElement("textarea");
      box.value = value;
      box.style.position = "fixed";
      box.style.opacity = "0";
      document.body.appendChild(box);
      box.select();
      document.execCommand("copy");
      box.remove();
    }
    setCopied(true);
  };

  return (
    <>
      <button
        type="button"
        onClick={show}
        data-holder-open={kind}
        title={`See these orders (${titles[kind]})`}
        className={"cursor-pointer rounded px-1.5 py-0.5 underline decoration-dotted underline-offset-2 hover:bg-brand-50 " + className}
      >
        {children}
      </button>
      {open && (
        // (The pop-up sits inside a cell of the table: it does not take the cell's color and alignment.)
        <div className="text-left text-sm font-normal whitespace-normal text-stone-900">
        <Modal title={`${titles[kind]} · ${name}`} subtitle={orders ? (cut ? "Only the first " : "") + few(orders.length, parcels ? "parcel" : "order") + (cut ? ": choose shorter dates to see the others" : "") : "Reading the list…"} onClose={() => setOpen(false)} wide>
          <div className="p-4 text-sm" data-holder-list={kind}>
            {loading || (!orders && !error) ? (
              <p className="flex items-center justify-center gap-2 py-10 text-stone-600">
                <LoaderCircle className="size-5 animate-spin" /> Reading the list…
              </p>
            ) : error ? (
              <p role="alert" className="py-6 text-center font-semibold text-rose-700">
                {error}
              </p>
            ) : orders && orders.length === 0 ? (
              <p className="py-8 text-center text-stone-600">Nothing here any more.</p>
            ) : (
              orders && (
                <>
                  <div className="mb-3 flex flex-wrap items-center gap-2">
                    <p className="min-w-0 flex-1 text-xs text-stone-600">
                      Copy the list and send it to {who === "*" ? "them" : name.replace(/^Rider · /, "")} to check.
                    </p>
                    <button type="button" onClick={copy} data-holder-copy className={copied ? "btn-secondary text-emerald-700" : "btn"}>
                      {copied ? <Check className="size-4" /> : <Copy className="size-4" />}
                      {copied ? "Copied" : "Copy list"}
                    </button>
                  </div>
                  <div className="max-h-[60dvh] overflow-auto rounded-lg border border-stone-200">
                    <table className="m-cards w-full text-sm tabular-nums">
                      <thead className="sticky top-0">
                        <tr className="text-left text-xs text-stone-600">
                          <th className="bg-stone-100 px-3 py-2 font-semibold">Order</th>
                          <th className="bg-stone-100 px-3 py-2 font-semibold">Customer</th>
                          <th className="bg-stone-100 px-3 py-2 font-semibold">COD</th>
                          <th className="bg-stone-100 px-3 py-2 font-semibold">{parcels ? "Why it comes back" : "Where it is"}</th>
                          {parcels && <th className="bg-stone-100 px-3 py-2 text-center font-semibold">Pieces</th>}
                          <th className="bg-stone-100 px-3 py-2 font-semibold">{dayHead}</th>
                          {kind === "pending" && <th className="bg-stone-100 px-3 py-2 text-right font-semibold">Waiting</th>}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-stone-100">
                        {orders.map((one) => (
                          <tr key={one.id} data-holder-order={one.order}>
                            <td data-main className="td font-bold whitespace-nowrap">
                              <Link href={`/orders/${one.id}`} className="text-brand hover:underline" title="Open the order">
                                {one.order}
                              </Link>
                            </td>
                            <td data-label="Customer" className="td">
                              {one.customer}
                              {one.phone && <span className="block text-xs text-stone-500">{one.phone}</span>}
                            </td>
                            <td data-label="COD" className="td whitespace-nowrap">
                              {one.cod !== null ? formatMoney(one.cod, currency) : "Paid"}
                            </td>
                            <td data-label={parcels ? "Why it comes back" : "Where it is"} className="td">{one.what}</td>
                            {parcels && (
                              <td data-label="Pieces" className="td text-center">{one.pieces}</td>
                            )}
                            <td data-label={dayHead} className="td whitespace-nowrap">{one.day ? dayWords(one.day) : "—"}</td>
                            {kind === "pending" && (
                              <td data-label="Waiting" className="td text-right whitespace-nowrap">{few(one.days ?? 0, "day")}</td>
                            )}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </>
              )
            )}
          </div>
        </Modal>
        </div>
      )}
    </>
  );
}
