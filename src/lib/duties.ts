// The duties an Owner can give a member of staff. They are shown to that
// person on their dashboard, under "Duties assigned to me".
export const DUTIES = [
  { key: "chat", label: "Chat to customers" },
  { key: "orders", label: "Take Orders" },
  { key: "cancelled", label: "Update Cancelled orders" },
  { key: "returns", label: "Create Return or Exchange orders" },
] as const;

export type Duty = (typeof DUTIES)[number]["key"];

// Only the duties that exist, in the order of the list above.
export const knownDuties = (given: readonly unknown[]): Duty[] =>
  DUTIES.map((duty) => duty.key).filter((key) => given.includes(key));

export const dutyLabels = (given: readonly unknown[]) =>
  DUTIES.filter((duty) => given.includes(duty.key)).map((duty) => duty.label);
