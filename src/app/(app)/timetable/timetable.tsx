"use client";

import {
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  Coffee,
  LoaderCircle,
  MessageCircleMore,
  Plane,
  Plus,
  Trash2,
  Users,
  X,
} from "lucide-react";
import { useEffect, useOptimistic, useRef, useState, useTransition } from "react";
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
  type DayChange,
  DAYS,
  DAYS_SHORT,
  daysFromTo,
  daysShort,
  gapsIn,
  hoursOf,
  hoursSaid,
  KIND_ORDER,
  kindOf,
  KINDS,
  lengthOf,
  offOn,
  overnight,
  PERSON_COLORS,
  sameMain,
  type Shift,
  STEP,
  time12,
  type TimeOff,
  uaeNow,
  WEEK_ORDER,
  weekdayOf,
} from "@/lib/timetable";
import { deleteShifts, deleteTimeOff, saveShift, saveShiftDay, saveTimeOff } from "./actions";

// The Timetable: the week of Customer Support as a grid, a column for each
// day (Sunday first) and the hours down the side. A shift is a block, in
// the color of its person, and can be dragged to another day and time. The
// shifts repeat every week (a "main shift": the same hours of one person on
// some days); time off is for its own days, and one day of a shift can be
// given other hours, so the weeks differ by who is off and by such days.

// (color: which of the colors is theirs.)
export type Person = { id: string; name: string; onLeave: boolean; color: number };
type Now = { weekday: number; minute: number; date: string };

// How tall an hour is, in pixels.
const HOUR = 26;
const px = (minutes: number) => (minutes / 60) * HOUR;

const few = (n: number, one: string, many = one + "s") => `${n} ${n === 1 ? one : many}`;

/* ---------- Adding and changing a shift ---------- */

type Draft = {
  // The shifts of the main shift being changed (one for each of its days);
  // none for a new one.
  ids: string[];
  // The day of it that was clicked (the shift of that day, and its date), so
  // that day alone can be changed from the form too.
  day?: { shiftId: string; date: string };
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

// "Remove from the whole timetable": every day of a main shift goes at
// once, after a question (asked before the removing starts).
type MainDay = Pick<Shift, "id" | "weekday" | "startMin" | "endMin">;
const askRemoveMain = (who: string, main: MainDay[]) =>
  confirmBox(
    `Remove this shift of ${who} from the whole timetable (${daysShort(main.map((one) => one.weekday))}, ${hoursOf(main[0])}, every week)?`,
    { title: "Remove shift", yes: "Remove", danger: true },
  );
const removeMain = (main: MainDay[]) =>
  deleteShifts(main.map((one) => one.id)).catch(() => ({
    error: "It could not be removed. Check the connection and try again.",
  }));

// What a change is for: the shift as it is every week (all its days), or
// the one day that was clicked. Every week comes first: it is what a click
// on a shift opens.
const dayShort = (date: string) => `${DAYS_SHORT[weekdayOf(date)]}, ${dateSaid(date)}`;
function Scope({ on, date, onOther }: { on: "week" | "day"; date: string; onOther: () => void }) {
  const look = (active: boolean) =>
    "flex-1 cursor-pointer rounded-md px-2.5 py-1.5 text-xs font-semibold " +
    (active ? "bg-white text-stone-900 shadow-sm ring-1 ring-black/5" : "text-stone-600 hover:text-stone-900");
  return (
    <div className="flex gap-1 rounded-lg bg-stone-100 p-1" role="group" aria-label="What to change" data-scope={on}>
      <button
        type="button"
        aria-pressed={on === "week"}
        data-scope-week
        onClick={on === "week" ? undefined : onOther}
        className={look(on === "week")}
      >
        Every week
      </button>
      <button
        type="button"
        aria-pressed={on === "day"}
        data-scope-day
        onClick={on === "day" ? undefined : onOther}
        className={look(on === "day")}
      >
        Only {dayShort(date)}
      </button>
    </div>
  );
}

function ShiftForm({
  people,
  draft: first,
  onDay,
  onClose,
}: {
  people: Person[];
  draft: Draft;
  // "Only this day": the day that was clicked is changed alone.
  onDay: (day: { shiftId: string; date: string }) => void;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState(first);
  const [error, setError] = useState<string | null>(null);
  const [working, work] = useTransition();
  const set = (change: Partial<Draft>) => {
    setError(null);
    setDraft((current) => fitBreak({ ...current, ...change }));
  };
  const editing = draft.ids.length > 0;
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
        ids: draft.ids,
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
    if (!editing) return;
    const who = people.find((person) => person.id === first.userId)?.name ?? "this person";
    // (What is removed is what was opened: its days, each with its shift.)
    const main = first.weekdays.map((weekday, at) => ({
      id: first.ids[at],
      weekday,
      startMin: first.startMin,
      endMin: first.endMin,
    }));
    if (!(await askRemoveMain(who, main))) return;
    work(async () => {
      const outcome = await removeMain(main);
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
      subtitle="It repeats every week on the days chosen. UAE time."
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
        {editing && first.day && (
          <>
            <Scope on="week" date={first.day.date} onOther={() => first.day && onDay(first.day)} />
            <p className="rounded-lg bg-brand-50 px-3 py-2 text-xs font-semibold text-brand" data-shift-every>
              Changing this shift for every week, on all its days ({daysShort(first.weekdays)}).
            </p>
          </>
        )}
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
          <span className="label">Days</span>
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
                <span className={"h-7 w-1.5 shrink-0 rounded-full " + (usual === kind ? "bg-brand" : "bg-stone-300")} />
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
              <Trash2 className="size-3.5" /> Remove from the whole timetable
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

/* ---------- One shift of one day ---------- */

// "Only this day" of a shift: that date alone gets other hours, or is off;
// every other day and week stays as it is. ("Every week" goes back to the
// shift as it repeats.)
function DayBox({
  who,
  shift,
  day,
  change,
  off,
  onMain,
  onClose,
}: {
  who: Person | undefined;
  // The shift as it usually is, and the date of the day that was clicked.
  shift: Shift;
  day: string;
  // What that day already has that is not as usual.
  change: DayChange | undefined;
  off: TimeOff | undefined;
  onMain: () => void;
  onClose: () => void;
}) {
  const [startMin, setStartMin] = useState(change?.startMin ?? shift.startMin);
  const [endMin, setEndMin] = useState(change?.endMin ?? shift.endMin);
  const [error, setError] = useState<string | null>(null);
  const [working, work] = useTransition();
  const name = who?.name ?? "this person";
  const dayName = DAYS[shift.weekday];
  const hours = { startMin, endMin };
  const length = lengthOf(hours);
  // The break of the shift stays where it still fits.
  const pause = breakOf({ ...hours, breakStartMin: shift.breakStartMin, breakEndMin: shift.breakEndMin });
  const asUsual = startMin === shift.startMin && endMin === shift.endMin;
  const asNow = startMin === (change?.startMin ?? shift.startMin) && endMin === (change?.endMin ?? shift.endMin);
  const run = (doing: () => Promise<{ error?: string } | null | undefined>) =>
    work(async () => {
      setError(null);
      const outcome = await doing().catch(() => ({ error: "It could not be saved. Check the connection and try again." }));
      if (outcome?.error) setError(outcome.error);
      else onClose();
    });
  const save = (from: number, to: number) =>
    run(() => saveShiftDay({ shiftId: shift.id, day, startMin: from, endMin: to }));

  return (
    <Modal title="Change one day" subtitle={`${name} · ${dayName}, ${dateSaid(day, true)}`} onClose={onClose}>
      <form
        data-day-form
        className="space-y-3.5 p-4 text-sm"
        onSubmit={(event) => {
          event.preventDefault();
          if (!working && !asNow) save(startMin, endMin);
        }}
      >
        <Scope on="day" date={day} onOther={onMain} />
        <p className="rounded-lg bg-brand-50 px-3 py-2 text-xs font-semibold text-brand" data-day-only>
          Only {dayName}, {dateSaid(day)} is changed. Every other day stays as it is.
        </p>
        {(off || who?.onLeave) && (
          <p className="flex items-center gap-2 rounded-lg bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-800" data-day-off>
            <Plane className="size-3.5 shrink-0" />
            <span className="flex-1">
              {off
                ? `Off this day: ${off.note || "Time off"}${off.from !== off.to ? ` (${daysSpan(off.from, off.to)})` : ""}.`
                : `${name} is on leave.`}
            </span>
            {off && off.from === off.to && (
              <button
                type="button"
                disabled={working}
                data-day-back-on
                onClick={() => run(() => deleteTimeOff(off.id))}
                className="cursor-pointer underline hover:text-amber-950"
              >
                Back on this day
              </button>
            )}
          </p>
        )}
        <div className="grid grid-cols-2 gap-2">
          <label className="block">
            <span className="label">Starts</span>
            <select
              aria-label="Starts this day"
              data-day-start
              value={startMin}
              onChange={(event) => {
                const minute = Number(event.target.value);
                setError(null);
                setStartMin(minute);
                // (A start put where the end is pushes the end on.)
                if (minute === endMin) setEndMin((minute + length) % DAY);
              }}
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
            <span className="label">Ends</span>
            <select
              aria-label="Ends this day"
              data-day-end
              value={endMin}
              onChange={(event) => {
                setError(null);
                setEndMin(Number(event.target.value));
              }}
              className="input"
            >
              {TIMES.filter((minute) => minute !== startMin).map((minute) => (
                <option key={minute} value={minute}>
                  {time12(minute)}
                  {minute <= startMin ? " (next day)" : ""}
                </option>
              ))}
            </select>
          </label>
        </div>
        <p className="text-xs text-stone-600" data-day-length>
          {hoursSaid(length - (pause?.length ?? 0))}
          {pause ? ` of work (break ${time12(shift.breakStartMin ?? 0)} – ${time12(shift.breakEndMin ?? 0)})` : ""}
          {overnight(hours) ? ", over midnight into the next day." : "."}
          {!pause && shift.breakStartMin !== null ? " The break does not fit these hours: no break this day." : ""}
          {asUsual ? "" : ` Usually ${hoursOf(shift)}.`}
        </p>
        {error && (
          <p role="alert" className="font-semibold text-rose-700" data-day-error>
            {error}
          </p>
        )}
        <div className="flex flex-wrap items-center gap-2">
          {!off && (
            <button
              type="button"
              disabled={working}
              data-day-take-off
              onClick={() => run(() => saveTimeOff({ userId: shift.userId, from: day, to: day, note: "Day off" }))}
              className="btn-secondary"
            >
              <Plane className="size-4" /> Off this day
            </button>
          )}
          {change && (
            <button
              type="button"
              disabled={working}
              data-day-usual
              onClick={() => save(shift.startMin, shift.endMin)}
              className="btn-secondary"
            >
              Back to usual hours
            </button>
          )}
          <span className="flex-1" />
          <button type="submit" disabled={working || asNow} className="btn px-5" data-day-save>
            {working && <LoaderCircle className="size-4 animate-spin" />}
            Save this day
          </button>
        </div>
      </form>
    </Modal>
  );
}

/* ---------- Time off ---------- */

const NOTES = ["Vacation", "Day off", "Sick"];
// "Dec 21, 2026" or "Dec 21 – Dec 27, 2026".
const daysSpan = (from: string, to: string) =>
  from === to ? dateSaid(from, true) : `${dateSaid(from)} – ${dateSaid(to, true)}`;

function TimeOffBox({
  people,
  timeOff,
  today,
  first,
  onSaved,
  onClose,
}: {
  people: Person[];
  timeOff: TimeOff[];
  today: string;
  // Who the form starts with.
  first: string;
  onSaved: (from: string) => void;
  onClose: () => void;
}) {
  const [userId, setUserId] = useState(first);
  const [from, setFrom] = useState(today);
  const [to, setTo] = useState(today);
  const [note, setNote] = useState("Vacation");
  const [error, setError] = useState<string | null>(null);
  const [working, work] = useTransition();
  const nameOf = (id: string) => people.find((one) => one.id === id);
  // What is on now or still to come.
  const listed = timeOff.filter((one) => one.to >= today);
  const days = from && to && to >= from ? daysFromTo(from, to) : 0;

  const save = () => {
    setError(null);
    if (!from || !to) return setError("Choose the first and the last day off.");
    if (to < from) return setError("The last day off is before the first. Choose the days again.");
    work(async () => {
      const outcome = await saveTimeOff({ userId, from, to, note }).catch(() => ({
        error: "It could not be saved. Check the connection and try again.",
      }));
      if (outcome?.error) setError(outcome.error);
      else onSaved(from);
    });
  };
  const remove = async (one: TimeOff) => {
    const sure = await confirmBox(
      `Remove the time off of ${nameOf(one.userId)?.name ?? "this person"} (${daysSpan(one.from, one.to)})?`,
      { title: "Remove time off", yes: "Remove", danger: true },
    );
    if (!sure) return;
    setError(null);
    work(async () => {
      const outcome = await deleteTimeOff(one.id).catch(() => ({
        error: "It could not be removed. Check the connection and try again.",
      }));
      if (outcome?.error) setError(outcome.error);
    });
  };

  return (
    <Modal title="Time Off" subtitle="A vacation or days off. Their shifts on those days show as off." onClose={onClose}>
      <form
        data-off-form
        className="space-y-3.5 p-4 text-sm"
        onSubmit={(event) => {
          event.preventDefault();
          if (!working) save();
        }}
      >
        <label className="block">
          <span className="label">Who</span>
          <select
            aria-label="Who is off"
            data-off-who
            value={userId}
            onChange={(event) => {
              setUserId(event.target.value);
              setError(null);
            }}
            className="input"
          >
            {people.map((person) => (
              <option key={person.id} value={person.id}>
                {person.name}
              </option>
            ))}
          </select>
        </label>
        <div className="grid grid-cols-2 gap-2">
          <label className="block">
            <span className="label">First day off</span>
            <input
              type="date"
              required
              data-off-from
              value={from}
              onChange={(event) => {
                const day = event.target.value;
                setFrom(day);
                // (The last day follows a first day put after it.)
                if (day && (!to || to < day)) setTo(day);
                setError(null);
              }}
              className="input"
            />
          </label>
          <label className="block">
            <span className="label">Last day off</span>
            <input
              type="date"
              required
              data-off-to
              min={from || undefined}
              value={to}
              onChange={(event) => {
                setTo(event.target.value);
                setError(null);
              }}
              className="input"
            />
          </label>
        </div>
        <div>
          <span className="label">What it is</span>
          <div className="mb-1.5 flex flex-wrap gap-1.5">
            {NOTES.map((one) => (
              <button
                key={one}
                type="button"
                aria-pressed={note === one}
                onClick={() => setNote(one)}
                className={
                  "cursor-pointer rounded-full border px-3 py-1 text-xs font-semibold " +
                  (note === one
                    ? "border-brand bg-brand text-white"
                    : "border-stone-300 bg-white text-stone-700 hover:bg-stone-100")
                }
              >
                {one}
              </button>
            ))}
          </div>
          <input
            type="text"
            maxLength={80}
            data-off-note
            value={note}
            onChange={(event) => setNote(event.target.value)}
            placeholder="Vacation, day off, sick… (can be left empty)"
            aria-label="What the time off is"
            className="input"
          />
        </div>
        {error && (
          <p role="alert" className="font-semibold text-rose-700" data-off-error>
            {error}
          </p>
        )}
        <div className="flex items-center gap-2">
          <span className="flex-1 text-xs text-stone-600" data-off-days>
            {days > 0 ? few(days, "day") + " off" : ""}
          </span>
          <button type="button" onClick={onClose} className="btn-secondary">
            Close
          </button>
          <button type="submit" disabled={working} className="btn px-5" data-off-save>
            {working ? <LoaderCircle className="size-4 animate-spin" /> : <Plane className="size-4" />}
            Add Time Off
          </button>
        </div>
      </form>
      <div className="border-t border-stone-200 p-4 text-sm" data-off-list>
        <h3 className="mb-1.5 font-bold">Time off now and to come</h3>
        {listed.length === 0 ? (
          <p className="text-stone-600">Nobody has time off.</p>
        ) : (
          <ul className="divide-y divide-stone-100 rounded-lg border border-stone-200">
            {listed.map((one) => {
              const who = nameOf(one.userId);
              return (
                <li key={one.id} className="flex items-center gap-2.5 px-3 py-2" data-off-row={who?.name ?? ""}>
                  <span
                    className="size-2.5 shrink-0 rounded-full"
                    style={{ backgroundColor: PERSON_COLORS[(who?.color ?? 0) % PERSON_COLORS.length].bar }}
                  />
                  <span className="min-w-0 flex-1">
                    <b>{who?.name ?? "—"}</b> · {daysSpan(one.from, one.to)}
                    <span className="block text-xs text-stone-500">
                      {few(daysFromTo(one.from, one.to), "day")}
                      {one.note ? ` · ${one.note}` : ""}
                      {one.from <= today ? " · off now" : ""}
                    </span>
                  </span>
                  <button
                    type="button"
                    onClick={() => remove(one)}
                    disabled={working}
                    data-off-remove
                    className="inline-flex shrink-0 cursor-pointer items-center gap-1 text-xs font-semibold text-stone-500 hover:text-rose-700"
                  >
                    <Trash2 className="size-3.5" /> Remove
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </Modal>
  );
}

/* ---------- The page ---------- */

// A shift being dragged: moved to another day and time, or its end pulled.
type Drag = {
  shift: Shift;
  mode: "move" | "resize";
  // The day whose column the block is in.
  weekday: number;
  // (Move) how far under the top of the block it was taken.
  grab: number;
  x: number;
  y: number;
  active: boolean;
};
// Where a dragged shift would land (drawn while dragging): the day it
// starts on, when, and how long it is. It may run into the next day.
type Ghost = { shiftId: string; mode: Drag["mode"]; weekday: number; startMin: number; length: number };

export function Timetable({
  people,
  shifts: saved,
  timeOff,
  changes,
  canEdit,
  me,
}: {
  people: Person[];
  shifts: Shift[];
  timeOff: TimeOff[];
  // The days whose hours are not the usual ones.
  changes: DayChange[];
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
  // One day of a shift that is changed alone ("Only this day").
  const [picked, setPicked] = useState<{ shiftId: string; day: string } | null>(null);
  const [offOpen, setOffOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // A shift that was dragged stands in its new place at once, while it is saved.
  const [shifts, moveNow] = useOptimistic(saved, (current, moved: Shift[]) =>
    current.map((one) => moved.find((other) => other.id === one.id) ?? one),
  );
  const [saving, work] = useTransition();
  const [ghost, setGhost] = useState<Ghost | null>(null);
  const drag = useRef<Drag | null>(null);
  const wasDragged = useRef(false);
  const columns = useRef(new Map<number, HTMLDivElement>());
  useEffect(() => {
    // Escape lets go of a shift that is being dragged.
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape" && drag.current) {
        drag.current = null;
        setGhost(null);
      }
    };
    document.addEventListener("keydown", escape);
    return () => document.removeEventListener("keydown", escape);
  }, []);

  useEffect(() => {
    // What is said about a shift that went back goes away by itself.
    if (!error) return;
    const timer = setTimeout(() => setError(null), 12_000);
    return () => clearTimeout(timer);
  }, [error]);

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
  const colorOf = (userId: string) => PERSON_COLORS[(person(userId)?.color ?? 0) % PERSON_COLORS.length];
  const scheduled = people.filter((one) => shifts.some((shift) => shift.userId === one.id)).length;
  const shown = only ? shifts.filter((shift) => shift.userId === only) : shifts;

  // The Sunday the week shown starts on.
  const sunday = now ? dateAfter(now.date, -((now.weekday + 1) % 7) + weeksOn * 7) : null;
  const weekSaid = sunday ? `${dateSaid(sunday)} – ${dateSaid(dateAfter(sunday, 6), true)}` : "this week";
  // Whether someone is off for the shift of a block: on leave altogether,
  // or with time off on the day the shift starts.
  const offFor = (one: Block, date: string | null) => {
    if (person(one.shift.userId)?.onLeave) return { note: "On leave" };
    const day = date ? (one.carried ? dateAfter(date, -1) : date) : null;
    const off = day ? offOn(timeOff, one.shift.userId, day) : undefined;
    return off ? { note: off.note || "Time off" } : null;
  };
  // A shift as it is on the date it starts: with the hours of that one day,
  // where they were changed.
  const changeOf = new Map(changes.map((one) => [one.shiftId + one.day, one]));
  const onDay = (shift: Shift, date: string): Shift => {
    const change = changeOf.get(shift.id + date);
    return change
      ? {
          ...shift,
          startMin: change.startMin,
          endMin: change.endMin,
          breakStartMin: change.breakStartMin,
          breakEndMin: change.breakEndMin,
          changed: true,
        }
      : shift;
  };
  // The shifts as they are around a date: those of its day, and those of the
  // day before (which may run over into it).
  const around = (list: Shift[], weekday: number, date: string | null) =>
    date === null
      ? list
      : list.map((shift) =>
          shift.weekday === weekday
            ? onDay(shift, date)
            : (shift.weekday + 1) % 7 === weekday
              ? onDay(shift, dateAfter(date, -1))
              : shift,
        );
  // Day by day: the blocks, who is off, and when nobody is on.
  const days = WEEK_ORDER.map((weekday, column) => {
    const date = sunday ? dateAfter(sunday, column) : null;
    const cover = blocksOn(weekday, around(shifts, weekday, date)).filter((one) => !offFor(one, date));
    return {
      weekday,
      date,
      blocks: blocksOn(weekday, around(shown, weekday, date)),
      gaps: gapsIn(cover),
      off: date ? people.filter((one) => offOn(timeOff, one.id, date)) : [],
    };
  });
  const allCovered = days.every((day) => day.gaps.length === 0);
  // Off at some time in the week shown.
  const away = people.filter(
    (one) =>
      one.onLeave ||
      (sunday !== null &&
        timeOff.some((off) => off.userId === one.id && off.from <= dateAfter(sunday, 6) && off.to >= sunday)),
  );

  const add = (weekday?: number, from?: number, to?: number) => {
    const whole = from === undefined || to === undefined || to - from >= DAY;
    setError(null);
    setDraft({
      ids: [],
      userId: only || (people.find((one) => !one.onLeave) ?? people[0]).id,
      weekdays: weekday !== undefined ? [weekday] : now ? [now.weekday] : [],
      startMin: whole ? KINDS.day.startMin : from,
      endMin: whole ? KINDS.day.endMin : to % DAY,
      breakLength: 0,
      breakStartMin: 13 * 60,
    });
  };
  // The main shift a shift belongs to: the days of that person with the
  // same hours.
  const mainOf = (shift: Shift) => shifts.filter((one) => sameMain(one, shift));
  const changeMain = (shift: Shift, date?: string) => {
    const main = mainOf(shift);
    setError(null);
    setPicked(null);
    setDraft({
      ids: main.map((one) => one.id),
      day: date ? { shiftId: shift.id, date } : undefined,
      userId: shift.userId,
      weekdays: main.map((one) => one.weekday),
      startMin: shift.startMin,
      endMin: shift.endMin,
      breakLength: breakOf(shift)?.length ?? 0,
      breakStartMin: shift.breakStartMin ?? 13 * 60,
    });
  };
  const changeDay = (shiftId: string, day: string) => {
    setError(null);
    setDraft(null);
    setPicked({ shiftId, day });
  };
  // A click on a shift: the shift as it repeats every week, on all its days
  // (what is saved there is for every week). A day that is not as usual
  // (other hours that day, or time off) opens as that one day.
  const open = (one: Block, date: string | null) => {
    const usual = shifts.find((shift) => shift.id === one.shift.id);
    if (!usual) return;
    if (date === null) return changeMain(usual);
    const day = one.carried ? dateAfter(date, -1) : date;
    if (one.shift.changed || offOn(timeOff, usual.userId, day)) return changeDay(usual.id, day);
    changeMain(usual, day);
  };

  /* Dragging a shift: by its body to another day and time (it keeps its
     length, and its break moves along), by its lower edge to another end.
     With a mouse or a pen; a finger scrolls the page. */
  const snap = (minutes: number) => Math.round(minutes / STEP) * STEP;
  const landing = (held: Drag, x: number, y: number): Ghost | null => {
    const boxOf = (weekday: number) => columns.current.get(weekday)?.getBoundingClientRect();
    const minutesIn = (box: DOMRect) => snap(((y - box.top) / HOUR) * 60);
    if (held.mode === "resize") {
      // The end is pulled in the column of the day the shift starts on (under
      // its last hour is the next day), or in the column of the next day.
      const first = held.shift.weekday;
      const next = (first + 1) % 7;
      const nextBox = boxOf(next);
      const firstBox = boxOf(first);
      const inside = (box: DOMRect | undefined) => box !== undefined && x >= box.left && x <= box.right;
      const day = inside(nextBox) ? next : inside(firstBox) ? first : held.weekday;
      const box = day === first ? firstBox : nextBox;
      if (!box) return null;
      const end = day === first ? minutesIn(box) : DAY + Math.max(0, Math.min(DAY, minutesIn(box)));
      // (At least a quarter of an hour, and less than a whole day.)
      const start = held.shift.startMin;
      const length = Math.max(STEP, Math.min(DAY - STEP, end - start));
      return { shiftId: held.shift.id, mode: "resize", weekday: first, startMin: start, length };
    }
    // The column under the pointer, or the nearest one.
    let best: { weekday: number; box: DOMRect; apart: number } | null = null;
    for (const [weekday, element] of columns.current) {
      const box = element.getBoundingClientRect();
      const apart = x < box.left ? box.left - x : x > box.right ? x - box.right : 0;
      if (!best || apart < best.apart) best = { weekday, box, apart };
    }
    if (!best) return null;
    // (A shift put low in the day runs on into the next one.)
    const startMin = Math.max(0, Math.min(DAY - STEP, minutesIn(best.box) - snap(held.grab)));
    return { shiftId: held.shift.id, mode: "move", weekday: best.weekday, startMin, length: lengthOf(held.shift) };
  };
  const drop = (held: Drag, place: Ghost) => {
    const shift = held.shift;
    const weekday = place.weekday;
    const endMin = (place.startMin + place.length) % DAY;
    if (weekday === shift.weekday && place.startMin === shift.startMin && endMin === shift.endMin) return;
    // The break keeps its place inside a shift that is moved.
    const by = held.mode === "move" ? place.startMin - shift.startMin : 0;
    const along = (minute: number | null) => (minute === null ? null : (minute + by + DAY) % DAY);
    // What is dragged is the shift as it repeats: all its days get the new
    // hours, and the day that was dragged is the one that moves to another.
    const main = mainOf(shift);
    if (weekday !== shift.weekday && main.some((one) => one.weekday === weekday)) {
      return setError(
        `${person(shift.userId)?.name ?? "This person"} already has this shift on ${DAYS[weekday]}.`,
      );
    }
    const moved: Shift[] = main.map((one) => ({
      ...one,
      weekday: one.id === shift.id ? weekday : one.weekday,
      startMin: place.startMin,
      endMin,
      breakStartMin: along(shift.breakStartMin),
      breakEndMin: along(shift.breakEndMin),
    }));
    setError(null);
    work(async () => {
      moveNow(moved);
      const outcome = await saveShift({
        ids: moved.map((one) => one.id),
        userId: shift.userId,
        weekdays: moved.map((one) => one.weekday),
        startMin: place.startMin,
        endMin,
        breakStartMin: along(shift.breakStartMin),
        breakEndMin: along(shift.breakEndMin),
      }).catch(() => ({ error: "It could not be saved. Check the connection and try again." }));
      if (outcome?.error) setError(outcome.error);
    });
  };
  const dragging = (one: Block, weekday: number) => ({
    onPointerDown: (event: React.PointerEvent<HTMLElement>) => {
      if (event.button !== 0 || event.pointerType === "touch" || saving) return;
      const resize = (event.target as HTMLElement).closest("[data-shift-resize]") !== null;
      // (What ran over from the day before is moved by its own day.)
      if (!resize && one.carried) return;
      const box = event.currentTarget.getBoundingClientRect();
      drag.current = {
        shift: one.shift,
        mode: resize ? "resize" : "move",
        weekday,
        grab: ((event.clientY - box.top) / HOUR) * 60,
        x: event.clientX,
        y: event.clientY,
        active: false,
      };
      event.currentTarget.setPointerCapture(event.pointerId);
    },
    onPointerMove: (event: React.PointerEvent<HTMLElement>) => {
      const held = drag.current;
      if (!held) return;
      if (!held.active && Math.hypot(event.clientX - held.x, event.clientY - held.y) < 5) return;
      held.active = true;
      setGhost(landing(held, event.clientX, event.clientY));
    },
    onPointerUp: (event: React.PointerEvent<HTMLElement>) => {
      const held = drag.current;
      drag.current = null;
      setGhost(null);
      if (!held?.active) return;
      // (The click that follows a drag is not a click on the shift.)
      wasDragged.current = true;
      setTimeout(() => (wasDragged.current = false), 0);
      const place = landing(held, event.clientX, event.clientY);
      if (place) drop(held, place);
    },
    onPointerCancel: () => {
      drag.current = null;
      setGhost(null);
    },
  });

  const block = (one: Block, weekday: number, date: string | null) => {
    const who = person(one.shift.userId);
    const kind = kindOf(one.shift.startMin);
    const off = offFor(one, date);
    const color = colorOf(one.shift.userId);
    const height = px(one.to - one.from) - 2;
    const pause = breakOf(one.shift);
    const said =
      `${who?.name ?? "—"}: ${DAYS[one.shift.weekday]} ${hoursOf(one.shift)} (${KINDS[kind].label})` +
      (pause && one.shift.breakStartMin !== null && one.shift.breakEndMin !== null
        ? `, break ${time12(one.shift.breakStartMin)} – ${time12(one.shift.breakEndMin)}`
        : "") +
      (one.shift.changed ? ". Changed for this day only." : "") +
      (off ? `. Off: ${off.note}.` : "");
    const inside = (
      <>
        <span className="absolute inset-y-0 left-0 w-1" style={{ backgroundColor: color.bar }} aria-hidden />
        <span className={"relative flex min-h-0 flex-col " + (off ? "opacity-70 blur-[1.5px]" : "")} data-shift-text>
          {one.rest && (
            <span
              data-shift-break
              aria-hidden
              className="absolute -right-1 -left-2.5 flex items-center justify-end border-y border-dashed border-stone-400/70 bg-white/60 pr-1 text-stone-500"
              style={{ top: px(one.rest.from - one.from) - 4, height: px(one.rest.to - one.rest.from) }}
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
              ({KINDS[kind].label})
            </span>
          )}
        </span>
        {off && (
          <span
            data-shift-off
            className="absolute top-1 right-1 max-w-[70%] truncate rounded bg-white/90 px-1.5 py-px text-[10px] font-bold text-stone-700 shadow-sm"
          >
            {off.note}
          </span>
        )}
        {one.shift.changed && !off && (
          <span
            data-shift-changed
            className="absolute top-1 right-1 max-w-[70%] truncate rounded bg-white/90 px-1.5 py-px text-[10px] font-bold text-brand shadow-sm"
          >
            This day only
          </span>
        )}
        {canEdit && !one.shift.changed && (
          <span
            data-shift-resize
            aria-hidden
            className="absolute inset-x-0 bottom-0 h-1.5 cursor-ns-resize hover:bg-black/15"
          />
        )}
      </>
    );
    const shared = {
      "data-shift-block": who?.name ?? "",
      "data-kind": kind,
      "data-color": who?.color ?? 0,
      "data-carried": one.carried || undefined,
      "data-off": off ? off.note : undefined,
      "data-changed": one.shift.changed || undefined,
      "data-own": one.shift.userId === me || undefined,
      "data-moving": ghost?.shiftId === one.shift.id || undefined,
      title: said,
      style: {
        top: px(one.from) + 1,
        height,
        left: `calc(${(one.lane / one.lanes) * 100}% + 2px)`,
        width: `calc(${100 / one.lanes}% - 4px)`,
        backgroundColor: color.box,
      },
      className:
        "absolute z-10 flex flex-col items-stretch justify-start overflow-hidden rounded-md py-1 pr-1 pl-2.5 text-left text-stone-900 shadow-sm ring-1 ring-black/5 select-none " +
        (off ? "saturate-50 " : "") +
        (ghost?.shiftId === one.shift.id ? "opacity-40 " : "") +
        (canEdit
          ? (one.carried || one.shift.changed ? "cursor-pointer " : "cursor-grab active:cursor-grabbing ") + "hover:brightness-95"
          : ""),
    };
    return canEdit ? (
      <button
        key={one.shift.id + one.from}
        type="button"
        aria-label={`Edit this shift: ${said}`}
        onClick={() => {
          if (!wasDragged.current) open(one, date);
        }}
        // (A day with its own hours is not dragged: dragging moves the main shift.)
        {...(one.shift.changed ? {} : dragging(one, weekday))}
        {...shared}
      >
        {inside}
      </button>
    ) : (
      <div key={one.shift.id + one.from} {...shared}>
        {inside}
      </div>
    );
  };

  const pickedShift = picked ? shifts.find((one) => one.id === picked.shiftId) : undefined;
  const hoursAWeek = (userId: string) =>
    shifts.filter((shift) => shift.userId === userId).reduce((sum, shift) => sum + lengthOf(shift) - (breakOf(shift)?.length ?? 0), 0);
  // The shift being dragged, as it would land: in the column of its day, and
  // in the next one when it runs over midnight.
  const ghostIn = (weekday: number) => {
    const moving = ghost ? shifts.find((one) => one.id === ghost.shiftId) : undefined;
    if (!ghost || !moving) return null;
    const end = ghost.startMin + ghost.length;
    const next = weekday !== ghost.weekday;
    if (next && !((ghost.weekday + 1) % 7 === weekday && end > DAY)) return null;
    const from = next ? 0 : ghost.startMin;
    const to = next ? end - DAY : Math.min(DAY, end);
    const color = colorOf(moving.userId);
    return (
      <div
        data-shift-ghost={next ? "next" : "first"}
        className="pointer-events-none absolute inset-x-0.5 z-30 overflow-hidden rounded-md border-2 border-dashed px-2 py-0.5 text-xs font-bold shadow-lg"
        style={{
          top: px(from) + 1,
          height: Math.max(4, px(to - from) - 2),
          borderColor: color.bar,
          backgroundColor: color.box + "e6",
        }}
      >
        <span className="block truncate">{person(moving.userId)?.name}</span>
        <span className="block truncate text-[11px] font-semibold">
          {next
            ? `until ${time12(end % DAY)}`
            : `${DAYS_SHORT[ghost.weekday]} ${hoursOf({ startMin: ghost.startMin, endMin: end % DAY })}`}
        </span>
      </div>
    );
  };
  return (
    <div className="space-y-3">
      {/* The week in two figures. */}
      <div className="grid grid-cols-2 gap-3 max-sm:gap-1.5" data-timetable-tiles>
        <div className="card flex items-center gap-3 bg-brand-50/60 px-4 py-3 max-sm:px-2.5 max-sm:py-2" data-tile="staff">
          <span className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-brand-100 text-brand max-sm:hidden">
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
        <div className="card flex items-center gap-3 bg-amber-50 px-4 py-3 max-sm:px-2.5 max-sm:py-2" data-tile="leave">
          <span className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-amber-100 text-amber-600 max-sm:hidden">
            <Plane className="size-5" />
          </span>
          <div className="min-w-0">
            <p className="text-xs font-semibold text-stone-700 max-sm:text-[11px]">Staff On Leave</p>
            <p className="text-2xl leading-tight font-extrabold text-brand tabular-nums" data-tile-figure>
              {away.length}
            </p>
            <p className="truncate text-xs text-stone-600 max-sm:hidden" title={away.map((one) => one.name).join(", ")}>
              {away.length > 0 ? `${away.map((one) => one.name).join(", ")} · this week` : "Everyone is in this week"}
            </p>
          </div>
        </div>
      </div>

      {/* The week shown, whose shifts, "Time Off" and "Add Shift". */}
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
          <>
            <button
              type="button"
              onClick={() => setOffOpen(true)}
              disabled={!now}
              data-time-off
              className="btn-secondary px-4 max-sm:flex-1"
            >
              <Plane className="size-4" /> Time Off
            </button>
            <button type="button" onClick={() => add()} data-add-shift className="btn px-4 max-sm:flex-1">
              <Plus className="size-4" /> Add Shift
            </button>
          </>
        )}
      </div>
      {/* Why a dragged shift went back: said where the eyes are, low on the screen. */}
      {error && (
        <p
          role="alert"
          className="fixed inset-x-0 bottom-6 z-40 mx-auto flex w-fit max-w-[min(92vw,40rem)] items-center gap-3 rounded-xl bg-rose-700 px-4 py-3 text-sm font-semibold text-white shadow-2xl max-sm:bottom-24"
          data-timetable-error
        >
          <span className="flex-1">{error} The shift is back where it was.</span>
          <button type="button" onClick={() => setError(null)} aria-label="Close" className="cursor-pointer">
            <X className="size-4" />
          </button>
        </p>
      )}

      {/* The week. */}
      <div className="card overflow-x-auto" data-timetable-week>
        <div className="grid min-w-[880px] grid-cols-[4.75rem_repeat(7,minmax(0,1fr))]">
          <div className="sticky left-0 z-30 border-b border-stone-200 bg-stone-50" />
          {days.map((day) => {
            const today = weeksOn === 0 && now?.weekday === day.weekday;
            return (
              <div
                key={day.weekday}
                data-day={DAYS[day.weekday]}
                data-today={today || undefined}
                className={
                  "border-b border-l border-stone-200 px-2 py-2 text-center " + (today ? "bg-brand-50" : "bg-stone-50")
                }
              >
                <p className={"text-sm font-extrabold " + (today ? "text-brand" : "")}>{DAYS_SHORT[day.weekday]}</p>
                <p className="h-4 text-xs text-stone-600" data-day-date>
                  {day.date ? dateSaid(day.date, true) : ""}
                </p>
                <p
                  className="mt-1 h-4 truncate text-[11px] font-semibold text-amber-700"
                  data-day-off
                  title={day.off.map((one) => one.name).join(", ")}
                >
                  {day.off.length > 0 ? `Off: ${day.off.map((one) => one.name).join(", ")}` : ""}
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
          {days.map((day) => {
            const today = weeksOn === 0 && now?.weekday === day.weekday;
            return (
              <div
                key={day.weekday}
                ref={(element) => {
                  if (element) columns.current.set(day.weekday, element);
                  else columns.current.delete(day.weekday);
                }}
                data-day-column={DAYS[day.weekday]}
                className={"relative border-l border-stone-200 " + (today ? "bg-brand-50/40" : "")}
                style={{
                  height: px(DAY),
                  backgroundImage: `repeating-linear-gradient(to bottom, transparent 0, transparent ${HOUR - 1}px, #ecebea ${HOUR - 1}px, #ecebea ${HOUR}px)`,
                }}
              >
                {canEdit &&
                  day.gaps.map((gap) => {
                    // (To the quarter hour, as shifts are.)
                    const from = Math.ceil(gap.from / STEP) * STEP;
                    const to = Math.floor(gap.to / STEP) * STEP;
                    if (to - from < 2 * STEP) return null;
                    return (
                      <button
                        key={from}
                        type="button"
                        data-gap
                        aria-label={`Nobody is on, ${DAYS[day.weekday]} ${time12(from)} – ${time12(to % DAY)}. Add a shift.`}
                        onClick={() => add(day.weekday, from, to)}
                        className="group absolute inset-x-0 flex cursor-pointer items-center justify-center text-xs font-semibold text-transparent hover:bg-brand-50 hover:text-brand focus-visible:bg-brand-50 focus-visible:text-brand"
                        style={{ top: px(from), height: px(to - from) }}
                      >
                        <Plus className="mr-1 size-3.5" /> Add shift
                      </button>
                    );
                  })}
                {day.blocks.map((one) => block(one, day.weekday, day.date))}
                {ghostIn(day.weekday)}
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

      {/* Whose color is whose. */}
      <div className="card flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-2.5 text-xs" data-legend>
        <b className="text-sm">Team</b>
        {people.map((one) => {
          const color = PERSON_COLORS[one.color % PERSON_COLORS.length];
          return (
            <button
              key={one.id}
              type="button"
              data-legend-person={one.name}
              aria-pressed={only === one.id}
              onClick={() => setOnly(only === one.id ? "" : one.id)}
              title={only === one.id ? "Show everyone again" : `Show only ${one.name}'s shifts`}
              className={
                "flex cursor-pointer items-center gap-1.5 rounded-full border px-2 py-0.5 text-stone-800 " +
                (only === one.id ? "border-stone-500 bg-stone-100" : "border-transparent hover:bg-stone-100")
              }
            >
              <span
                className="h-3.5 w-6 rounded border-l-4"
                style={{ backgroundColor: color.box, borderColor: color.bar }}
              />
              <b>{one.name}</b>
              <span className="text-stone-500">{hoursSaid(hoursAWeek(one.id))} a week</span>
            </button>
          );
        })}
        <span className="flex items-center gap-1.5 text-stone-700">
          <span className="h-3.5 w-6 rounded bg-stone-300 opacity-70 blur-[1.5px]" />
          Off (vacation, day off)
        </span>
        <span className="flex items-center gap-1.5 text-stone-700">
          <span className="h-3.5 w-6 rounded border border-stone-300 bg-white" />
          Uncovered (No Support)
        </span>
        <span className="flex-1" />
        <span
          data-goal
          className={
            "flex items-center gap-1.5 rounded-lg px-3 py-1.5 font-bold " +
            (allCovered ? "bg-emerald-50 text-emerald-800" : "bg-brand-50 text-brand")
          }
        >
          <MessageCircleMore className="size-4" />
          {allCovered ? "Customer chats are covered 24/7" : "Goal: cover customer chats 24/7"}
        </span>
      </div>
      <p className="text-xs text-stone-500">
        Shifts repeat every week; time off is for its own days. All times are UAE time.
        {canEdit
          ? ` ${few(shifts.length, "shift")} in the week. Click a shift to change it for every week (all its days), or only that one day. Drag a shift to move it for every week on all its days, pull its lower edge to make it longer or shorter (below the last hour, or into the next day, it runs over midnight), or click an empty stretch to add one.`
          : ""}
      </p>

      {draft && (
        <ShiftForm
          key={draft.ids.join() || "new"}
          people={people}
          draft={draft}
          onDay={(day) => changeDay(day.shiftId, day.date)}
          onClose={() => setDraft(null)}
        />
      )}
      {pickedShift && picked && (
        <DayBox
          key={picked.shiftId + picked.day}
          who={person(pickedShift.userId)}
          shift={pickedShift}
          day={picked.day}
          change={changeOf.get(picked.shiftId + picked.day)}
          off={offOn(timeOff, pickedShift.userId, picked.day)}
          onMain={() => changeMain(pickedShift, picked.day)}
          onClose={() => setPicked(null)}
        />
      )}
      {offOpen && now && (
        <TimeOffBox
          people={people}
          timeOff={timeOff}
          today={now.date}
          first={only || people[0].id}
          onSaved={(from) => {
            // The week the time off starts in is shown.
            const thisSunday = dateAfter(now.date, -((now.weekday + 1) % 7));
            setWeeksOn(Math.floor((daysFromTo(thisSunday, from) - 1) / 7));
            setOffOpen(false);
          }}
          onClose={() => setOffOpen(false)}
        />
      )}
    </div>
  );
}
