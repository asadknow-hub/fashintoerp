"use client";

import { Pencil } from "lucide-react";
import { useTransition } from "react";
import { askText, confirmBox } from "@/components/ask";
import { setInstruction } from "./actions";

// The pencil beside an order's instruction: type the new one (or empty the
// box to take it away). Anyone can.
export function EditInstruction({
  orderId,
  name,
  instruction,
}: {
  orderId: string;
  // What the order is called ("FO046").
  name: string;
  instruction: string | null;
}) {
  const [working, start] = useTransition();
  return (
    <button
      type="button"
      data-edit-instruction
      disabled={working}
      aria-label={`Edit the instruction of ${name}`}
      title="Edit the instruction"
      onClick={async () => {
        const typed = await askText(`What should the delivery company be told for Order ${name}?`, {
          title: "Instruction",
          value: instruction ?? "",
          yes: "Save",
          mayBeEmpty: true,
          max: 300,
        });
        if (typed === null) return;
        start(async () => {
          const result = await setInstruction(orderId, typed);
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
