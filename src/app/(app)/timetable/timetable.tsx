"use client";

import {
  CalendarDays,
  CalendarX2,
  ChevronLeft,
  ChevronRight,
  Coffee,
  LoaderCircle,
  MessageCircleMore,
  Plane,
  Plus,
  Trash2,
  Users,
} from "lucide-react";
import { useEffect, useState, useTransition } from "react";
import { confirmBox } from "@/components/ask";
import { Modal } from "@/components/modal";
import { Empty } from "@/components/ui";
import {
  type Block,
  blocksOn,
  breakOf,
  dateAfter,
  dateSaid,
  DAY,
  DAYS,
  DAYS_SHORT,
  hoursOf,
  hoursSaid,
  KIND_ORDER,
  type Kind,
  kindOf,
  KINDS,
  lengthOf,
  overnight,
  type Shift,
  STEP,
  time12,
  uaeNow,
  uncovered,
  WEEK_ORDER,
} from "@/lib/timetable";
import { deleteShift, saveShift } from "./actions";

// The Timetable: the week of Customer Support as a grid, a column for each
// day (Sunday first) and the hours down the side. A shift is a block, in
// the color of its kind. The shifts repeat every week; the arrows only
// move the dates.

export type Person = { id: string; name: string; onLeave: boolean };
type Now = { weekday: number; minute: number; date: string };

// How tall an hour is, in pixels.
const HOUR = 26;
const px = (minutes: number) => (minutes / 60) * HOUR;

const KIND_LOOK: Record<Kind, { box: string; bar: string; swatch: string }> = {
  day: { box: "bg-emerald-100", bar: "bg-emerald-500", swatch: "bg-emerald-200" },
  evening: { box: "bg-violet-100", bar: "bg-violet-500", swatch: "bg-violet-200" },
  night: { box: "bg-sky-100", bar: "bg-sky-500", swatch: "bg-sky-200" },
  late: { box: "bg-orange-100", bar: "bg-orange-400", swatch: "bg-orange-200" },
};
const few = (n: number, one: string, many = one + "s") => `${n} ${n === 1 ? one : many}`;

/* ---------- Adding and changing a shift ---------- */

type Draft = {
  id: string | null;
  userId: string;
  weekdays: number[];
  startMin: number;
  endMin: number;
  // How long the break is, in minutes (0 = no break), and when it starts.
  breakLength: number;
  breakStartMin: number;
};

// The breaks that are offered.
const BREAKS = [15, 30, 45, 60, 90, 120];
// Every quarter of an hour of the day.
const TIMES = Array.from({ length: DAY / STEP }, (_, index) => index * STEP);

// The break kept inside its shift: at least a quarter of an hour of work
// before it and after it. One that is too long for the shift is dropped.
function fitBreak(draft: Draft): Draft {
  if (draft.breakLength === 0) return draft;
  const room = lengthOf(draft) - draft.breakLength - STEP;
  if (room < STEP) return { ...draft, breakLength: 0 };
  const after = Math.min(room, Math.max(STEP, (draft.breakStartMin - draft.startMin + DAY) % DAY));
  return { ...draft, breakStartMin: (draft.startMin + after) % DAY };
}
// A break of that length, put in the middle of the shift.
function midBreak(draft: Draft, length: number): Draft {
  const after = Math.round((lengthOf(draft) - length) / 2 / STEP) * STEP;
  return fitBreak({ ...draft, breakLength: length, breakStartMin: (draft.startMin + after) % DAY });
}

function ShiftForm({
  people,
  draft: first,
  onClose,
}: {
  people: Person[];
  draft: Draft;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState(first);
  const [error, setError] = useState<string | null>(null);
  const [working, work] = useTransition();
  const set = (change: Partial<Draft>) => {
    setError(null);
    setDraft((current) => fitBreak({ ...current, ...change }));
  };
  const editing = draft.id !== null;
  const length = lengthOf(draft);
  const breakEnd = (draft.breakStartMin + draft.breakLength) % DAY;
  // Where a break of this length can start.
  const breakStarts =
    draft.breakLength > 0
      ? TIMES.filter((after) => after >= STEP && after <= length - draft.breakLength - STEP).map(
          (after) => (draft.startMin + after) % DAY,
        )
      : [];

  const setStart = (minute: number) =>
    // (A start put where the end is pushes the end on: the shift keeps its length.)
    set({ startMin: minute, endMin: minute === draft.endMin ? (minute + length) % DAY : draft.endMin });
  const setBreak = (minutes: number) => {
    setError(null);
    // A break that is on already keeps its place; a new one goes in the middle.
    setDraft((current) =>
      minutes === 0
        ? { ...current, breakLength: 0 }
        : current.breakLength > 0
          ? fitBreak({ ...current, breakLength: minutes })
          : midBreak(current, minutes),
    );
  };
  const toggleDay = (day: number) =>
    set({
      weekdays: draft.weekdays.includes(day)
        ? draft.weekdays.filter((one) => one !== day)
        : [...draft.weekdays, day].sort((a, b) => a - b),
    });

  const save = () => {
    if (draft.weekdays.length === 0) return setError("Choose at least one day.");
    if (draft.startMin === draft.endMin) return setError("The shift ends at the time it starts. Choose another end.");
    work(async () => {
      const outcome = await saveShift({
        id: draft.id,
        userId: draft.userId,
        weekdays: draft.weekdays,
        startMin: draft.startMin,
        endMin: draft.endMin,
        breakStartMin: draft.breakLength > 0 ? draft.breakStartMin : null,
        breakEndMin: draft.breakLength > 0 ? breakEnd : null,
      }).catch(() => ({ error: "It could not be saved. Check the connection and try again." }));
      if (outcome?.error) setError(outcome.error);
      else onClose();
    });
  };
  const remove = async () => {
    if (!draft.id) return;
    const who = people.find((person) => person.id === draft.userId)?.name ?? "this person";
    // (Asked before the saving starts.)
    const sure = await confirmBox(`Remove this shift of ${who} (${DAYS[first.weekdays[0]]}, ${hoursOf(first)})?`, {
      title: "Remove shift",
      yes: "Remove",
      danger: true,
    });
    if (!sure) return;
    const id = draft.id;
    work(async () => {
      const outcome = await deleteShift(id).catch(() => ({
        error: "It could not be removed. Check the connection and try again.",
      }));
      if (outcome?.error) setError(outcome.error);
      else onClose();
    });
  };

  const usual = KIND_ORDER.find(
    (kind) => KINDS[kind].startMin === draft.startMin && KINDS[kind].endMin === draft.endMin,
  );
  return (
    <Modal
      title={editing ? "Change shift" : "Add shift"}
      subtitle="It repeats every week. All times are UAE time."
      onClose={onClose}
    >
      <form
        data-shift-form
        className="space-y-3.5 p-4 text-sm"
        onSubmit={(event) => {
          event.preventDefault();
          if (!working) save();
        }}
      >
        <label className="block">
          <span className="label">Who</span>
          <select
            aria-label="Who"
            data-shift-who
            value={draft.userId}
            onChange={(event) => set({ userId: event.target.value })}
            className="input"
          >
            {people.map((person) => (
              <option key={person.id} value={person.id}>
                {person.name}
                {person.onLeave ? " (on leave)" : ""}
              </option>
            ))}
          </select>
        </label>

        <div>
          <span className="label">{editing ? "Day" : "Days"}</span>
          {editing ? (
            <select
              aria-label="Day"
              data-shift-day
              value={draft.weekdays[0]}
              onChange={(event) => set({ weekdays: [Number(event.target.value)] })}
              className="input"
            >
              {WEEK_ORDER.map((day) => (
                <option key={day} value={day}>
                  {DAYS[day]}
                </option>
              ))}
            </select>
          ) : (
            <div className="flex flex-wrap gap-1.5" data-shift-days>
              {WEEK_ORDER.map((day) => {
                const on = draft.weekdays.includes(day);
                return (
                  <button
                    key={day}
                    type="button"
                    aria-pressed={on}
                    aria-label={DAYS[day]}
                    onClick={() => toggleDay(day)}
                    className={
                      "min-w-11 cursor-pointer rounded-lg border px-2.5 py-1.5 text-xs font-semibold " +
                      (on
                        ? "border-brand bg-brand text-white"
                        : "border-stone-300 bg-white text-stone-700 hover:bg-stone-100")
                    }
                  >
                    {DAYS_SHORT[day]}
                  </button>
                );
              })}
            </div>
          )}
        </div>

        <div>
          <span className="label">Hours</span>
          <div className="mb-2 grid grid-cols-2 gap-1.5" data-shift-usual>
            {KIND_ORDER.map((kind) => (
              <button
                key={kind}
                type="button"
                data-shift-preset={kind}
                aria-pressed={usual === kind}
                onClick={() => set({ startMin: KINDS[kind].startMin, endMin: KINDS[kind].endMin })}
                className={
                  "flex cursor-pointer items-center gap-2 rounded-lg border px-2.5 py-1.5 text-left text-xs " +
                  (usual === kind ? "border-brand bg-brand-50" : "border-stone-300 bg-white hover:bg-stone-50")
                }
              >
                <span className={"h-7 w-1.5 shrink-0 rounded-full " + KIND_LOOK[kind].bar} />
                <span className="min-w-0">
                  <b className="block">{KINDS[kind].label}</b>
                  <span className="text-stone-600">{hoursOf(KINDS[kind])}</span>
                </span>
              </button>
            ))}
          </div>
          <div className="grid grid-cols-2 gap-2">
            <label className="block">
              <span className="mb-1 block text-xs text-stone-600">Starts</span>
              <select
                aria-label="Starts"
                data-shift-start
                value={draft.startMin}
                onChange={(event) => setStart(Number(event.target.value))}
                className="input"
              >
                {TIMES.map((minute) => (
                  <option key={minute} value={minute}>
                    {time12(minute)}
                  </option>
                ))}
              </select>
            </label>
            <label className="block">
              <span className="mb-1 block text-xs text-stone-600">Ends</span>
              <select
                aria-label="Ends"
                data-shift-end
                value={draft.endMin}
                onChange={(event) => set({ endMin: Number(event.target.value) })}
                className="input"
              >
                {TIMES.filter((minute) => minute !== draft.startMin).map((minute) => (
                  <option key={minute} value={minute}>
                    {time12(minute)}
                    {minute <= draft.startMin ? " (next day)" : ""}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <p className="mt-1.5 text-xs text-stone-600" data-shift-length>
            {hoursSaid(length - draft.breakLength)}
            {draft.breakLength > 0 ? ` of work (${hoursSaid(length)} with the break)` : ""}
            {overnight(draft) ? ", over midnight into the next day." : "."}
          </p>
        </div>

        <div>
          <span className="label">Break</span>
          <div className="grid grid-cols-2 gap-2">
            <select
              aria-label="Break"
              data-break-length
              value={draft.breakLength}
              onChange={(event) => setBreak(Number(event.target.value))}
              className="input"
            >
              <option value={0}>No break</option>
              {BREAKS.filter((minutes) => minutes <= length - 2 * STEP).map((minutes) => (
                <option key={minutes} value={minutes}>
                  {hoursSaid(minutes)}
                </option>
              ))}
            </select>
            {draft.breakLength > 0 && (
              <select
                aria-label="Break starts"
                data-break-when
                value={draft.breakStartMin}
                onChange={(event) => set({ breakStartMin: Number(event.target.value) })}
                className="input"
              >
                {breakStarts.map((minute) => (
                  <option key={minute} value={minute}>
                    from {time12(minute)}
                  </option>
                ))}
              </select>
            )}
          </div>
          {draft.breakLength > 0 && (
            <p className="mt-1.5 text-xs text-stone-600" data-shift-break>
              Break {time12(draft.breakStartMin)} – {time12(breakEnd)}.
            </p>
          )}
        </div>

        {error && (
          <p role="alert" className="font-semibold text-rose-700" data-shift-error>
            {error}
          </p>
        )}
        <div className="flex items-center gap-2 pt-1">
          {editing && (
            <button
              type="button"
              onClick={remove}
              disabled={working}
              data-shift-remove
              className="inline-flex cursor-pointer items-center gap-1 text-xs font-semibold text-stone-500 hover:text-rose-700"
            >
              <Trash2 className="size-3.5" /> Remove
            </button>
          )}
          <span className="flex-1" />
          <button type="button" onClick={onClose} className="btn-secondary">
            Cancel
          </button>
          <button type="submit" disabled={working} className="btn px-5" data-shift-save>
            {working && <LoaderCircle className="size-4 animate-spin" />}
            {editing ? "Save" : "Add Shift"}
          </button>
        </div>
      </form>
    </Modal>
  );
}

/* ---------- The page ---------- */

export function Timetable({
  people,
  shifts,
  canEdit,
  me,
}: {
  people: Person[];
  shifts: Shift[];
  canEdit: boolean;
  me: string;
}) {
  // The time in the UAE, read once the page is on the screen and kept fresh.
  const [now, setNow] = useState<Now | null>(null);
  useEffect(() => {
    const read = () => setNow(uaeNow());
    read();
    const timer = setInterval(read, 30_000);
    return () => clearInterval(timer);
  }, []);
  // The week shown, counted from this one, and whose shifts.
  const [weeksOn, setWeeksOn] = useState(0);
  const [only, setOnly] = useState("");
  const [draft, setDraft] = useState<Draft | null>(null);

  if (people.length === 0) {
    return (
      <Empty title="Nobody is on Customer Support yet">
        {canEdit
          ? "Open Staff, open someone's account (or add one), and choose the role Customer Support. They can then be given shifts here."
          : "An Owner labels staff as Customer Support under Staff. Their shifts then show here."}
      </Empty>
    );
  }

  const person = (userId: string) => people.find((one) => one.id === userId);
  const away = new Set(people.filter((one) => one.onLeave).map((one) => one.id));
  // Someone on leave is not there: their hours count as open.
  const open = uncovered(shifts.filter((shift) => !away.has(shift.userId)));
  const scheduled = people.filter((one) => shifts.some((shift) => shift.userId === one.id)).length;
  const shown = only ? shifts.filter((shift) => shift.userId === only) : shifts;

  // The Sunday the week shown starts on.
  const sunday = now ? dateAfter(now.date, -((now.weekday + 1) % 7) + weeksOn * 7) : null;
  const weekSaid = sunday ? `${dateSaid(sunday)} – ${dateSaid(dateAfter(sunday, 6), true)}` : "this week";

  const add = (weekday?: number, from?: number, to?: number) => {
    const whole = from === undefined || to === undefined || to - from >= DAY;
    setDraft({
      id: null,
      userId: only || (people.find((one) => !one.onLeave) ?? people[0]).id,
      weekdays: weekday !== undefined ? [weekday] : now ? [now.weekday] : [],
      startMin: whole ? KINDS.day.startMin : from,
      endMin: whole ? KINDS.day.endMin : to % DAY,
      breakLength: 0,
      breakStartMin: 13 * 60,
    });
  };
  const change = (shift: Shift) =>
    setDraft({
      id: shift.id,
      userId: shift.userId,
      weekdays: [shift.weekday],
      startMin: shift.startMin,
      endMin: shift.endMin,
      breakLength: breakOf(shift)?.length ?? 0,
      breakStartMin: shift.breakStartMin ?? 13 * 60,
    });

  const block = (one: Block) => {
    const who = person(one.shift.userId);
    const kind = kindOf(one.shift.startMin);
    const leave = who?.onLeave ?? false;
    const height = px(one.to - one.from) - 2;
    const pause = breakOf(one.shift);
    const said =
      `${who?.name ?? "—"}: ${DAYS[one.shift.weekday]} ${hoursOf(one.shift)} (${KINDS[kind].label})` +
      (pause && one.shift.breakStartMin !== null && one.shift.breakEndMin !== null
        ? `, break ${time12(one.shift.breakStartMin)} – ${time12(one.shift.breakEndMin)}`
        : "") +
      (leave ? ". On leave." : "");
    const inside = (
      <>
        <span
          className={"absolute inset-y-0 left-0 w-1 " + (leave ? "bg-stone-400" : KIND_LOOK[kind].bar)}
          aria-hidden
        />
        {one.rest && (
          <span
            data-shift-break
            aria-hidden
            className="absolute inset-x-0 flex items-center justify-end border-y border-dashed border-stone-400/70 bg-white/60 pr-1 text-stone-500"
            style={{ top: px(one.rest.from - one.from), height: px(one.rest.to - one.rest.from) }}
          >
            {px(one.rest.to - one.rest.from) >= 12 && <Coffee className="size-3" />}
          </span>
        )}
        <span className="relative block truncate text-xs leading-tight font-bold">
          {who?.name ?? "—"}
          {one.shift.userId === me && <span className="font-semibold text-brand"> (you)</span>}
        </span>
        {height >= 30 && (
          <span className="relative block truncate text-[11px] leading-tight">
            {one.carried ? `until ${time12(one.shift.endMin)}` : hoursOf(one.shift)}
          </span>
        )}
        {height >= 46 && (
          <span className="relative block truncate text-[11px] leading-tight text-stone-600">
            {leave ? "(On leave)" : `(${KINDS[kind].label})`}
          </span>
        )}
      </>
    );
    const shared = {
      "data-shift-block": who?.name ?? "",
      "data-kind": kind,
      "data-carried": one.carried || undefined,
      "data-leave": leave || undefined,
      "data-own": one.shift.userId === me || undefined,
      title: said,
      style: {
        top: px(one.from) + 1,
        height,
        left: `calc(${(one.lane / one.lanes) * 100}% + 2px)`,
        width: `calc(${100 / one.lanes}% - 4px)`,
      },
      className:
        "absolute z-10 flex flex-col items-stretch justify-start overflow-hidden rounded-md py-1 pr-1 pl-2.5 text-left text-stone-900 shadow-sm ring-1 ring-black/5 " +
        (leave ? "bg-stone-100 text-stone-500 " : KIND_LOOK[kind].box + " ") +
        (canEdit ? "cursor-pointer hover:brightness-95" : ""),
    };
    return canEdit ? (
      <button key={one.shift.id + one.from} type="button" aria-label={`Change: ${said}`} onClick={() => change(one.shift)} {...shared}>
        {inside}
      </button>
    ) : (
      <div key={one.shift.id + one.from} {...shared}>
        {inside}
      </div>
    );
  };

  const leaveNames = people.filter((one) => one.onLeave).map((one) => one.name);
  return (
    <div className="space-y-3">
      {/* The week in three figures. */}
      <div className="grid grid-cols-3 gap-3 max-sm:gap-1.5" data-timetable-tiles>
        <div className="card flex items-center gap-3 bg-brand-50/60 px-4 py-3 max-sm:px-2.5 max-sm:py-2" data-tile="staff">
          <span className="flex size-10 shrink-0 items-center justify-center rounded-lg max-sm:hidden bg-brand-100 text-brand">
            <Users className="size-5" />
          </span>
          <div className="min-w-0">
            <p className="text-xs font-semibold text-stone-700 max-sm:text-[11px]">Scheduled Staff</p>
            <p className="text-2xl leading-tight font-extrabold text-brand tabular-nums" data-tile-figure>
              {scheduled}
            </p>
            <p className="truncate text-xs text-stone-600 max-sm:hidden">of {people.length} on Customer Support</p>
          </div>
        </div>
        <div
          className={"card flex items-center gap-3 px-4 py-3 max-sm:px-2.5 max-sm:py-2 " + (open.stretches > 0 ? "bg-rose-50" : "bg-emerald-50")}
          data-tile="open"
        >
          <span
            className={
              "flex size-10 shrink-0 items-center justify-center rounded-lg max-sm:hidden " +
              (open.stretches > 0 ? "bg-rose-100 text-rose-600" : "bg-emerald-100 text-emerald-700")
            }
          >
            <CalendarX2 className="size-5" />
          </span>
          <div className="min-w-0">
            <p className="text-xs font-semibold text-stone-700 max-sm:text-[11px]">Open Shifts</p>
            <p className="text-2xl leading-tight font-extrabold text-brand tabular-nums" data-tile-figure>
              {open.stretches}
            </p>
            <p className="truncate text-xs text-stone-600 max-sm:hidden">
              {open.stretches > 0 ? `${hoursSaid(open.minutes)} a week with nobody on` : "Someone is on at every hour"}
            </p>
          </div>
        </div>
        <div className="card flex items-center gap-3 bg-amber-50 px-4 py-3 max-sm:px-2.5 max-sm:py-2" data-tile="leave">
          <span className="flex size-10 shrink-0 items-center justify-center rounded-lg max-sm:hidden bg-amber-100 text-amber-600">
            <Plane className="size-5" />
          </span>
          <div className="min-w-0">
            <p className="text-xs font-semibold text-stone-700 max-sm:text-[11px]">Staff On Leave</p>
            <p className="text-2xl leading-tight font-extrabold text-brand tabular-nums" data-tile-figure>
              {leaveNames.length}
            </p>
            <p className="truncate text-xs text-stone-600 max-sm:hidden" title={leaveNames.join(", ")}>
              {leaveNames.length > 0 ? leaveNames.join(", ") : "Everyone is in"}
            </p>
          </div>
        </div>
      </div>

      {/* The week shown, whose shifts, and "Add Shift". */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            aria-label="The week before"
            data-week-prev
            onClick={() => setWeeksOn((week) => week - 1)}
            className="btn-secondary px-2"
          >
            <ChevronLeft className="size-4" />
          </button>
          <button
            type="button"
            data-week-label
            data-this-week={weeksOn === 0}
            onClick={() => setWeeksOn(0)}
            title={weeksOn === 0 ? "This week" : "Back to this week"}
            className="btn-secondary gap-2 font-bold"
          >
            Week: {weekSaid} <CalendarDays className="size-4 text-stone-500" />
          </button>
          <button
            type="button"
            aria-label="The week after"
            data-week-next
            onClick={() => setWeeksOn((week) => week + 1)}
            className="btn-secondary px-2"
          >
            <ChevronRight className="size-4" />
          </button>
        </div>
        <span className="flex-1" />
        <label className="flex items-center gap-2 text-sm max-sm:w-full">
          <span className="font-semibold text-stone-700">Staff</span>
          <select
            aria-label="Whose shifts"
            data-staff-filter
            value={only}
            onChange={(event) => setOnly(event.target.value)}
            className="input w-auto min-w-52 max-sm:flex-1"
          >
            <option value="">Customer Support (everyone)</option>
            {people.map((one) => (
              <option key={one.id} value={one.id}>
                {one.name}
                {one.onLeave ? " (on leave)" : ""}
              </option>
            ))}
          </select>
        </label>
        {canEdit && (
          <button type="button" onClick={() => add()} data-add-shift className="btn px-4 max-sm:w-full">
            <Plus className="size-4" /> Add Shift
          </button>
        )}
      </div>

      {/* The week. */}
      <div className="card overflow-x-auto" data-timetable-week>
        <div className="grid min-w-[880px] grid-cols-[4.75rem_repeat(7,minmax(0,1fr))]">
          <div className="sticky left-0 z-30 border-b border-stone-200 bg-stone-50" />
          {WEEK_ORDER.map((day, column) => {
            const today = weeksOn === 0 && now?.weekday === day;
            return (
              <div
                key={day}
                data-day={DAYS[day]}
                data-today={today || undefined}
                className={
                  "border-b border-l border-stone-200 px-2 py-2 text-center " + (today ? "bg-brand-50" : "bg-stone-50")
                }
              >
                <p className={"text-sm font-extrabold " + (today ? "text-brand" : "")}>{DAYS_SHORT[day]}</p>
                <p className="h-4 text-xs text-stone-600" data-day-date>
                  {sunday ? dateSaid(dateAfter(sunday, column), true) : ""}
                </p>
              </div>
            );
          })}

          <div className="sticky left-0 z-30 bg-white" style={{ height: px(DAY) }} data-hours aria-hidden>
            {Array.from({ length: 24 }, (_, hour) => (
              <span
                key={hour}
                className="absolute right-2 text-[11px] font-semibold text-stone-700 tabular-nums"
                style={{ top: px(hour * 60) + 2 }}
              >
                {time12(hour * 60)}
              </span>
            ))}
          </div>
          {WEEK_ORDER.map((day) => {
            const today = weeksOn === 0 && now?.weekday === day;
            return (
              <div
                key={day}
                data-day-column={DAYS[day]}
                className={"relative border-l border-stone-200 " + (today ? "bg-brand-50/40" : "")}
                style={{
                  height: px(DAY),
                  backgroundImage: `repeating-linear-gradient(to bottom, transparent 0, transparent ${HOUR - 1}px, #ecebea ${HOUR - 1}px, #ecebea ${HOUR}px)`,
                }}
              >
                {canEdit &&
                  open.byDay[day].map((gap) => {
                    // (To the quarter hour, as shifts are.)
                    const from = Math.ceil(gap.from / STEP) * STEP;
                    const to = Math.floor(gap.to / STEP) * STEP;
                    if (to - from < 2 * STEP) return null;
                    return (
                      <button
                        key={from}
                        type="button"
                        data-gap
                        aria-label={`Nobody is on, ${DAYS[day]} ${time12(from)} – ${time12(to % DAY)}. Add a shift.`}
                        onClick={() => add(day, from, to)}
                        className="group absolute inset-x-0 flex cursor-pointer items-center justify-center text-xs font-semibold text-transparent hover:bg-brand-50 hover:text-brand focus-visible:bg-brand-50 focus-visible:text-brand"
                        style={{ top: px(from), height: px(to - from) }}
                      >
                        <Plus className="mr-1 size-3.5" /> Add shift
                      </button>
                    );
                  })}
                {blocksOn(day, shown).map(block)}
                {today && now && (
                  <span
                    data-now-line
                    aria-hidden
                    className="pointer-events-none absolute inset-x-0 z-20 border-t-2 border-rose-500"
                    style={{ top: px(now.minute) }}
                  >
                    <span className="absolute -top-[5px] -left-1 size-2 rounded-full bg-rose-500" />
                  </span>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {/* What the colors mean. */}
      <div className="card flex flex-wrap items-center gap-x-5 gap-y-2 px-4 py-2.5 text-xs" data-legend>
        <b className="text-sm">Coverage Legend</b>
        {KIND_ORDER.map((kind) => (
          <span key={kind} className="flex items-center gap-1.5 text-stone-700">
            <span className={"h-3.5 w-8 rounded " + KIND_LOOK[kind].swatch} />
            {KINDS[kind].label} ({hoursOf(KINDS[kind])})
          </span>
        ))}
        <span className="flex items-center gap-1.5 text-stone-700">
          <span className="h-3.5 w-8 rounded border border-stone-300 bg-white" />
          Uncovered (No Support)
        </span>
        <span className="flex-1" />
        <span
          data-goal
          className={
            "flex items-center gap-1.5 rounded-lg px-3 py-1.5 font-bold " +
            (open.stretches > 0 ? "bg-brand-50 text-brand" : "bg-emerald-50 text-emerald-800")
          }
        >
          <MessageCircleMore className="size-4" />
          {open.stretches > 0 ? "Goal: cover customer chats 24/7" : "Customer chats are covered 24/7"}
        </span>
      </div>
      <p className="text-xs text-stone-500">
        Shifts repeat every week. All times are UAE time.
        {canEdit ? ` ${few(shifts.length, "shift")} in the week. Click a shift to change it, or an empty stretch to add one.` : ""}
      </p>

      {draft && <ShiftForm key={draft.id ?? "new"} people={people} draft={draft} onClose={() => setDraft(null)} />}
    </div>
  );
}
