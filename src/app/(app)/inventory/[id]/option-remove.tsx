"use client";

import { X } from "lucide-react";
import { useTransition } from "react";
import { confirmBox } from "@/components/ask";
import { removeOption } from "../actions";

// The small cross beside a size or a color: takes it off the product, in
// every color (or every size). Only one that holds nothing can go; the
// system says why when it can't.
export function RemoveOption({
  productId,
  part,
  name,
  onError,
  always = false,
}: {
  productId: string;
  part: "color" | "size";
  name: string;
  onError: (message: string | null) => void;
  // Shown all the time, not only when the name is pointed at.
  always?: boolean;
}) {
  const [working, start] = useTransition();
  // (The blank one, of a product made with no sizes or no colors: name "".)
  const said = name || (part === "size" ? "One size" : "No color");
  return (
    <button
      type="button"
      data-remove-option={part}
      aria-label={`Remove the ${part} ${said}`}
      title={`Remove this ${part}`}
      disabled={working}
      onClick={async () => {
        const sure = await confirmBox(
          part === "size"
            ? `Remove the size "${said}" from this product, in every color? This can be done only when it has no stock and was never ordered.`
            : `Remove the color "${said}" from this product, in every size? This can be done only when it has no stock and was never ordered.`,
          { title: `Remove ${part}`, yes: "Yes, remove it", no: "Keep it", danger: true },
        );
        if (!sure) return;
        start(async () => {
          const result = await removeOption(productId, part, name);
          onError(result?.error ?? null);
        });
      }}
      className={
        "ml-0.5 inline-flex size-5 cursor-pointer items-center justify-center rounded align-middle text-stone-400 hover:bg-rose-100 hover:text-rose-700 focus-visible:opacity-100 max-md:opacity-100 " +
        (always ? "" : "opacity-0 group-hover/name:opacity-100 ") +
        (working ? "opacity-50" : "")
      }
    >
      <X className="size-3" strokeWidth={2.6} />
    </button>
  );
}
