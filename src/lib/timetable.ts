// The Timetable: when each Customer Support person works, week after week,
// in UAE time. The arithmetic of it, shared by the page and by what saves.
//
// A shift is on one day of the week (0 = Monday … 6 = Sunday) and runs from
// `startMin` to `endMin`, minutes of the day (540 = 09:00). When its end is
// not after its start it runs over midnight into the next day (20:00 to
// 04:00; an end of 0 is midnight itself). It may have one break, written
// the same way, which lies inside the shift.

export const UAE = "Asia/Dubai";
export const DAY = 1440;
export const WEEK = 7 * DAY;
// Times are chosen in steps of a quarter of an hour.
export const STEP = 15;

export const DAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"] as const;
export const DAYS_SHORT = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"] as const;

export type Shift = {
  id: string;
  userId: string;
  weekday: number;
  startMin: number;
  endMin: number;
  breakStartMin: number | null;
  breakEndMin: number | null;
};

// "09:30", in the 24-hour way. The end of a shift at midnight reads "24:00".
export const clock = (min: number) =>
  `${String(Math.floor(min / 60)).padStart(2, "0")}:${String(min % 60).padStart(2, "0")}`;
export const clockEnd = (min: number) => (min === 0 ? "24:00" : clock(min));

// How long something from `from` to `to` lasts, going over midnight if it must.
const span = (from: number, to: number) => ((to - from + DAY - 1) % DAY) + 1;
export const lengthOf = (shift: Pick<Shift, "startMin" | "endMin">) => span(shift.startMin, shift.endMin);
export const overnight = (shift: Pick<Shift, "startMin" | "endMin">) => shift.endMin <= shift.startMin;

// Where the break lies inside its shift: minutes after the shift starts,
// and how long. Nothing when there is no break, or when it does not fit.
export function breakOf(shift: Pick<Shift, "startMin" | "endMin" | "breakStartMin" | "breakEndMin">) {
  if (shift.breakStartMin === null || shift.breakEndMin === null) return null;
  const after = (shift.breakStartMin - shift.startMin + DAY) % DAY;
  const length = span(shift.breakStartMin, shift.breakEndMin);
  return after + length <= lengthOf(shift) && after > 0 && after + length < lengthOf(shift)
    ? { after, length }
    : null;
}

// "8 h", "7 h 30 min": the hours worked, the break taken off.
export function hoursSaid(minutes: number) {
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return [hours ? `${hours} h` : "", rest ? `${rest} min` : ""].filter(Boolean).join(" ") || "0 min";
}
export const workedOf = (shift: Shift) => lengthOf(shift) - (breakOf(shift)?.length ?? 0);

// A stretch of one day, in minutes of that day.
export type Piece = { from: number; to: number; kind: "work" | "break"; shift: Shift };

// What a day holds of the given shifts: the shifts of that day (up to
// midnight) and what runs over into it from the day before. Work and break
// come apart, in the order of the clock.
export function piecesOn(weekday: number, shifts: Shift[]): Piece[] {
  const found: Piece[] = [];
  for (const shift of shifts) {
    // Where this shift starts, counted from the start of the day asked for.
    const starts =
      shift.weekday === weekday
        ? shift.startMin
        : (shift.weekday + 1) % 7 === weekday && overnight(shift)
          ? shift.startMin - DAY
          : null;
    if (starts === null) continue;
    const rest = breakOf(shift);
    const whole = lengthOf(shift);
    const parts: { from: number; to: number; kind: "work" | "break" }[] = rest
      ? [
          { from: 0, to: rest.after, kind: "work" },
          { from: rest.after, to: rest.after + rest.length, kind: "break" },
          { from: rest.after + rest.length, to: whole, kind: "work" },
        ]
      : [{ from: 0, to: whole, kind: "work" }];
    for (const part of parts) {
      const from = Math.max(0, starts + part.from);
      const to = Math.min(DAY, starts + part.to);
      if (to > from) found.push({ from, to, kind: part.kind, shift });
    }
  }
  return found.sort((a, b) => a.from - b.from || a.to - b.to);
}

// What someone is doing at a minute of a day: working, on their break, or
// nothing (not on).
export function stateAt(weekday: number, minute: number, shifts: Shift[]) {
  const piece = piecesOn(weekday, shifts).find((one) => minute >= one.from && minute < one.to);
  return piece ? { kind: piece.kind, shift: piece.shift, until: piece.to } : null;
}

// The next time a shift of these starts after a minute of a day: how many
// minutes from then, and which shift. Nothing when there are no shifts.
export function nextStart(weekday: number, minute: number, shifts: Shift[]) {
  const now = weekday * DAY + minute;
  let best: { inMinutes: number; shift: Shift } | null = null;
  for (const shift of shifts) {
    const inMinutes = (shift.weekday * DAY + shift.startMin - now + WEEK - 1) % WEEK + 1;
    if (!best || inMinutes < best.inMinutes) best = { inMinutes, shift };
  }
  return best;
}

// Whether two shifts of the same person run into each other, anywhere in
// the week (a Sunday night shift meets a Monday morning one).
export function overlap(a: Pick<Shift, "weekday" | "startMin" | "endMin">, b: Pick<Shift, "weekday" | "startMin" | "endMin">) {
  const fromA = a.weekday * DAY + a.startMin;
  const toA = fromA + lengthOf(a);
  const fromB = b.weekday * DAY + b.startMin;
  const toB = fromB + lengthOf(b);
  return [-WEEK, 0, WEEK].some((shift) => fromA < toB + shift && fromB + shift < toA);
}

// The day of the week and the minute of the day it is now in the UAE.
export function uaeNow(at: Date = new Date()) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: UAE,
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(at);
  const part = (type: string) => parts.find((one) => one.type === type)?.value ?? "";
  const weekday = Math.max(0, (DAYS_SHORT as readonly string[]).indexOf(part("weekday")));
  return { weekday, minute: Number(part("hour")) * 60 + Number(part("minute")) };
}

// The colors people are told apart by, on the clock and in the week.
export const SHIFT_COLORS = [
  "#5b4fcf",
  "#0d9488",
  "#d97706",
  "#db2777",
  "#2563eb",
  "#65a30d",
  "#9333ea",
  "#dc2626",
  "#0891b2",
  "#a16207",
] as const;
