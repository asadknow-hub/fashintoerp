"use client";

import { MapPinned, Pencil } from "lucide-react";
import { useTransition } from "react";
import { askText, confirmBox } from "@/components/ask";
import { pinHref } from "@/lib/pin";
import { setPinLocation } from "./actions";

// An order's pin location: the place the customer sent on WhatsApp. "Open
// pin" opens it in Google Maps; the pencil pastes a new one, or empties it.
// Anyone in the office can.
export function PinLocation({
  orderId,
  name,
  pin,
  exact,
}: {
  orderId: string;
  // What the order is called ("FO046").
  name: string;
  pin: string | null;
  // The exact place, when the pin says it.
  exact: { lat: number; lon: number } | null;
}) {
  const [working, start] = useTransition();
  const href = pinHref(pin, exact);
  return (
    <span className="inline-flex flex-wrap items-center gap-1" data-pin-location={pin ?? ""}>
      {href ? (
        <a
          href={href}
          target="_blank"
          rel="noreferrer"
          data-pin-open
          className="inline-flex items-center gap-1 rounded-full border border-emerald-300 bg-emerald-50 px-2 py-0.5 text-xs font-bold text-emerald-800 hover:bg-emerald-100"
        >
          <MapPinned className="size-3.5" /> Open pin
        </a>
      ) : (
        <span className="font-normal text-stone-400">—</span>
      )}
      <button
        type="button"
        data-edit-pin
        disabled={working}
        aria-label={`Edit the pin location of ${name}`}
        title="Paste the pin location"
        onClick={async () => {
          const typed = await askText(
            `Paste the location the customer sent on WhatsApp for Order ${name} (or a Google Maps link). Leave it empty to take the pin away.`,
            { title: "Pin location", value: pin ?? "", yes: "Save", mayBeEmpty: true, max: 1000 },
          );
          if (typed === null) return;
          start(async () => {
            const result = await setPinLocation(orderId, typed);
            if (result?.error) await confirmBox(result.error, { title: "Not saved", yes: "OK", no: "Close" });
          });
        }}
        className={
          "inline-flex size-5 shrink-0 cursor-pointer items-center justify-center rounded align-middle text-stone-400 transition hover:bg-brand-100 hover:text-brand [@media(hover:none)]:size-7 " +
          (working ? "opacity-50" : "")
        }
      >
        <Pencil className="size-3.5" />
      </button>
    </span>
  );
}
