// The Timetable: when each Customer Support person works, week after week,
// in UAE time. The arithmetic of it, shared by the page and by what saves.
//
// A shift is on one day of the week (0 = Monday … 6 = Sunday; the page
// shows the week from Sunday) and runs from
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
// The week as it is shown: Sunday first.
export const WEEK_ORDER = [6, 0, 1, 2, 3, 4, 5] as const;

export type Shift = {
  id: string;
  userId: string;
  weekday: number;
  startMin: number;
  endMin: number;
  breakStartMin: number | null;
  breakEndMin: number | null;
  // (On the page) these are the hours of one day only, not the usual ones.
  changed?: boolean;
};
// One day of a shift that is not as usual: on that date (the day the shift
// starts on) it has these hours.
export type DayChange = Pick<Shift, "startMin" | "endMin" | "breakStartMin" | "breakEndMin"> & {
  shiftId: string;
  day: string;
};

// "9:30 AM", "4:00 PM"; midnight is "12:00 AM".
export const time12 = (min: number) => {
  const hour = Math.floor(min / 60) % 24;
  return `${hour % 12 === 0 ? 12 : hour % 12}:${String(min % 60).padStart(2, "0")} ${hour < 12 ? "AM" : "PM"}`;
};
// "8:00 AM – 4:00 PM"
export const hoursOf = (shift: Pick<Shift, "startMin" | "endMin">) => `${time12(shift.startMin)} – ${time12(shift.endMin)}`;

// The kinds of shift. The four usual ones can be chosen with one tap; a
// shift with other hours is the kind its start falls in.
export const KINDS = {
  day: { label: "Day Support", startMin: 8 * 60, endMin: 16 * 60 },
  evening: { label: "Evening Support", startMin: 16 * 60, endMin: 0 },
  night: { label: "Night Support", startMin: 0, endMin: 8 * 60 },
  late: { label: "Late-Night Support", startMin: 22 * 60, endMin: 6 * 60 },
} as const;
export type Kind = keyof typeof KINDS;
export const KIND_ORDER: Kind[] = ["day", "evening", "night", "late"];
export const kindOf = (startMin: number): Kind =>
  startMin < 5 * 60 ? "night" : startMin < 12 * 60 ? "day" : startMin < 20 * 60 ? "evening" : "late";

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

// What one day shows of a shift: from when to when (minutes of that day),
// whether it came over from the day before, and where its break lies.
export type Block = {
  from: number;
  to: number;
  shift: Shift;
  carried: boolean;
  rest: { from: number; to: number } | null;
  // Shifts that are on at the same time stand side by side.
  lane: number;
  lanes: number;
};

// What a day holds of the given shifts: the shifts of that day (up to
// midnight) and what runs over into it from the day before.
export function blocksOn(weekday: number, shifts: Shift[]): Block[] {
  const found: Block[] = [];
  for (const shift of shifts) {
    // Where this shift starts, counted from the start of the day asked for.
    const starts =
      shift.weekday === weekday
        ? shift.startMin
        : (shift.weekday + 1) % 7 === weekday && overnight(shift)
          ? shift.startMin - DAY
          : null;
    if (starts === null) continue;
    const from = Math.max(0, starts);
    const to = Math.min(DAY, starts + lengthOf(shift));
    if (to <= from) continue;
    const pause = breakOf(shift);
    const restFrom = pause ? Math.max(from, starts + pause.after) : 0;
    const restTo = pause ? Math.min(to, starts + pause.after + pause.length) : 0;
    found.push({
      from,
      to,
      shift,
      carried: starts < 0,
      rest: pause && restTo > restFrom ? { from: restFrom, to: restTo } : null,
      lane: 0,
      lanes: 1,
    });
  }
  found.sort((a, b) => a.from - b.from || b.to - a.to || a.shift.id.localeCompare(b.shift.id));
  // Side by side: each block takes the first lane that is free, and the
  // blocks that hang together share the width.
  let group: Block[] = [];
  let groupEnd = 0;
  const close = () => {
    const lanes = Math.max(0, ...group.map((one) => one.lane)) + 1;
    for (const one of group) one.lanes = lanes;
    group = [];
  };
  for (const block of found) {
    if (group.length > 0 && block.from >= groupEnd) close();
    const taken = new Set(group.filter((one) => one.to > block.from).map((one) => one.lane));
    let lane = 0;
    while (taken.has(lane)) lane++;
    block.lane = lane;
    group.push(block);
    groupEnd = Math.max(groupEnd, block.to);
    if (group.length === 1) groupEnd = block.to;
  }
  if (group.length > 0) close();
  return found;
}

// When nobody is on in a day: what the given stretches leave open, in
// minutes of that day.
export function gapsIn(taken: { from: number; to: number }[]) {
  const gaps: { from: number; to: number }[] = [];
  let at = 0;
  for (const one of [...taken].sort((a, b) => a.from - b.from)) {
    if (one.from > at) gaps.push({ from: at, to: one.from });
    at = Math.max(at, one.to);
  }
  if (at < DAY) gaps.push({ from: at, to: DAY });
  return gaps;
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

// The day of the week, the minute of the day and the date it is now in the
// UAE.
export function uaeNow(at: Date = new Date()) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: UAE,
    weekday: "short",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(at);
  const part = (type: string) => parts.find((one) => one.type === type)?.value ?? "";
  const weekday = Math.max(0, (DAYS_SHORT as readonly string[]).indexOf(part("weekday")));
  return {
    weekday,
    minute: Number(part("hour")) * 60 + Number(part("minute")),
    date: `${part("year")}-${part("month")}-${part("day")}`,
  };
}

// A date some days on from another ("2026-12-21", 3 → "2026-12-24").
export function dateAfter(date: string, days: number) {
  const at = new Date(date + "T00:00:00Z");
  at.setUTCDate(at.getUTCDate() + days);
  return at.toISOString().slice(0, 10);
}
// How many days from one date to another, both counted.
export const daysFromTo = (from: string, to: string) =>
  Math.round((Date.parse(to + "T00:00:00Z") - Date.parse(from + "T00:00:00Z")) / 86_400_000) + 1;
// "Dec 21" and "Dec 21, 2026".
export const dateSaid = (date: string, year = false) =>
  new Date(date + "T00:00:00Z").toLocaleDateString("en-US", {
    timeZone: "UTC",
    month: "short",
    day: "numeric",
    ...(year ? { year: "numeric" } : {}),
  });

// The day of the week of a date (0 = Monday).
export const weekdayOf = (date: string) => (new Date(date + "T00:00:00Z").getUTCDay() + 6) % 7;

// The main shift: the same hours (and break) of one person, week after
// week, on some days. Each of its days is a shift of its own.
type Hours = Pick<Shift, "userId" | "startMin" | "endMin" | "breakStartMin" | "breakEndMin">;
export const sameMain = (a: Hours, b: Hours) =>
  a.userId === b.userId &&
  a.startMin === b.startMin &&
  a.endMin === b.endMin &&
  a.breakStartMin === b.breakStartMin &&
  a.breakEndMin === b.breakEndMin;
// "Sun, Mon, Tue" in the order the week is shown; "Every day" for all seven.
export const daysShort = (weekdays: number[]) =>
  weekdays.length >= 7
    ? "Every day"
    : WEEK_ORDER.filter((day) => weekdays.includes(day))
        .map((day) => DAYS_SHORT[day])
        .join(", ");

// Time off of someone: whole days, from one date to another (both counted).
export type TimeOff = { id: string; userId: string; from: string; to: string; note: string | null };
export const offOn = (list: TimeOff[], userId: string, date: string) =>
  list.find((one) => one.userId === userId && one.from <= date && date <= one.to);

// The colors people are told apart by: the block, and the bar on its left.
export const PERSON_COLORS = [
  { box: "#ede9fe", bar: "#8b5cf6" },
  { box: "#d1fae5", bar: "#10b981" },
  { box: "#e0f2fe", bar: "#0ea5e9" },
  { box: "#ffedd5", bar: "#fb923c" },
  { box: "#ffe4e6", bar: "#f43f5e" },
  { box: "#fef9c3", bar: "#ca8a04" },
  { box: "#ccfbf1", bar: "#14b8a6" },
  { box: "#fae8ff", bar: "#c026d3" },
  { box: "#e0e7ff", bar: "#6366f1" },
  { box: "#ecfccb", bar: "#65a30d" },
  { box: "#fce7f3", bar: "#ec4899" },
  { box: "#e7e5e4", bar: "#78716c" },
] as const;
