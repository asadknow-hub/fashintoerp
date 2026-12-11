"use client";

import { Pencil } from "lucide-react";
import { useTransition } from "react";
import { askText, confirmBox } from "@/components/ask";
import { setDeliveryTime } from "./actions";

// The pencil beside an order's "Customer's delivery time": type when the
// customer wants the parcel ("After 6 PM", "Tomorrow morning"), or empty
// the box to take it away. Anyone in the office can.
export function EditDeliveryTime({
  orderId,
  name,
  deliveryTime,
}: {
  orderId: string;
  // What the order is called ("FO046").
  name: string;
  deliveryTime: string | null;
}) {
  const [working, start] = useTransition();
  return (
    <button
      type="button"
      data-edit-delivery-time
      disabled={working}
      aria-label={`Edit the customer's delivery time of ${name}`}
      title="Edit the customer's delivery time"
      onClick={async () => {
        const typed = await askText(`When does the customer want Order ${name} delivered? For example: After 6 PM, or Tomorrow morning.`, {
          title: "Customer's delivery time",
          value: deliveryTime ?? "",
          yes: "Save",
          mayBeEmpty: true,
        });
        if (typed === null) return;
        start(async () => {
          const result = await setDeliveryTime(orderId, typed);
          if (result?.error) await confirmBox(result.error, { title: "Not saved", yes: "OK", no: "Close" });
        });
      }}
      className={
        "ml-1 inline-flex size-5 shrink-0 cursor-pointer items-center justify-center rounded align-middle text-stone-400 transition hover:bg-brand-100 hover:text-brand [@media(hover:none)]:size-7 " +
        (working ? "opacity-50" : "")
      }
    >
      <Pencil className="size-3.5" />
    </button>
  );
}
