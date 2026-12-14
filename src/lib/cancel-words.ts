// Why an order was cancelled, as chosen in the "Cancel Order" pop-up.
// (Shared by the screen and the server.) An order cancelled some other way
// (a rider at the door, the delivery company's file) has none.
export const cancelReasons = ["changed_mind", "no_stock", "defective", "other"] as const;
export type CancelReason = (typeof cancelReasons)[number];
export const cancelReasonLabel: Record<CancelReason, string> = {
  changed_mind: "Changed mind",
  no_stock: "Stock not available",
  defective: "Defective item",
  other: "Other",
};
export const isCancelReason = (value: string): value is CancelReason =>
  (cancelReasons as readonly string[]).includes(value);

// In words: the preset, or what was written for "Other".
export const cancelWhy = (reason: string | null, note: string | null) =>
  reason && isCancelReason(reason)
    ? reason === "other"
      ? note?.trim() || "Other"
      : cancelReasonLabel[reason]
    : null;
