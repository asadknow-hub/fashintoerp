"use client";

import { Coffee, Plus, Trash2 } from "lucide-react";
import { useEffect, useState, useTransition } from "react";
import { confirmBox } from "@/components/ask";
import { Modal } from "@/components/modal";
import { Empty } from "@/components/ui";
import {
  breakOf,
  clock,
  clockEnd,
  DAY,
  DAYS,
  DAYS_SHORT,
  hoursSaid,
  lengthOf,
  nextStart,
  overnight,
  type Piece,
  piecesOn,
  SHIFT_COLORS,
  type Shift,
  stateAt,
  STEP,
  uaeNow,
  workedOf,
} from "@/lib/timetable";
import { deleteShift, saveShift } from "./actions";

type Person = { id: string; name: string };
type Now = { weekday: number; minute: number };

/* ---------- The 24-hour clock ---------- */

const SIZE = 340;
const MID = SIZE / 2;
// A point of the dial: a minute of the day, at a distance from the middle.
// Midnight is at the top, noon at the bottom, and time runs clockwise.
const point = (minute: number, radius: number) => {
  const angle = (minute / DAY) * 2 * Math.PI;
  return [MID + radius * Math.sin(angle), MID - radius * Math.cos(angle)] as const;
};
const arc = (from: number, to: number, radius: number) => {
  const [x1, y1] = point(from, radius);
  // (A whole day is drawn a hair short: an arc can't end where it starts.)
  const [x2, y2] = point(Math.min(to, from + DAY - 0.5), radius);
  return `M ${x1.toFixed(2)} ${y1.toFixed(2)} A ${radius} ${radius} 0 ${to - from > DAY / 2 ? 1 : 0} 1 ${x2.toFixed(2)} ${y2.toFixed(2)}`;
};

function Clock({
  now,
  rings,
}: {
  now: Now | null;
  // One ring for each person who is on today, from the outside in.
  rings: { person: Person; color: string; pieces: Piece[] }[];
}) {
  const outer = 128;
  const inner = 62;
  const width = Math.max(5, Math.min(16, (outer - inner) / Math.max(1, rings.length) - 3));
  return (
    <svg
      viewBox={`0 0 ${SIZE} ${SIZE}`}
      className="mx-auto block w-full max-w-[21rem]"
      role="img"
      aria-label="24-hour clock of today's Customer Support, UAE time"
      data-clock
    >
      <circle cx={MID} cy={MID} r={MID - 2} className="fill-white stroke-stone-200" strokeWidth={1.5} />
      {/* The hours: 00 at the top, 12 at the bottom. */}
      {Array.from({ length: 24 }, (_, hour) => {
        const [x1, y1] = point(hour * 60, 141);
        const [x2, y2] = point(hour * 60, hour % 6 === 0 ? 133 : 136);
        const [tx, ty] = point(hour * 60, 154);
        return (
          <g key={hour}>
            <line x1={x1} y1={y1} x2={x2} y2={y2} className="stroke-stone-400" strokeWidth={hour % 6 === 0 ? 2 : 1} />
            <text
              x={tx}
              y={ty}
              textAnchor="middle"
              dominantBaseline="central"
              className={hour % 6 === 0 ? "fill-stone-900 font-bold" : "fill-stone-500"}
              fontSize={hour % 6 === 0 ? 12 : 9.5}
            >
              {String(hour).padStart(2, "0")}
            </text>
          </g>
        );
      })}
      {rings.map((ring, index) => {
        const radius = outer - width / 2 - index * (width + 3);
        return (
          <g key={ring.person.id} data-clock-ring={ring.person.name}>
            <circle cx={MID} cy={MID} r={radius} fill="none" className="stroke-stone-100" strokeWidth={width} />
            {ring.pieces.map((piece) => (
              <path
                key={`${piece.shift.id}:${piece.from}`}
                d={arc(piece.from, piece.to, radius)}
                fill="none"
                stroke={ring.color}
                strokeWidth={piece.kind === "break" ? Math.max(2, width / 3) : width}
                strokeOpacity={piece.kind === "break" ? 0.45 : 1}
                strokeDasharray={piece.kind === "break" ? "2 3" : undefined}
                data-clock-piece={piece.kind}
              >
                <title>
                  {`${ring.person.name}: ${piece.kind === "break" ? "break " : ""}${clock(piece.from)} – ${clockEnd(piece.to % DAY)}`}
                </title>
              </path>
            ))}
          </g>
        );
      })}
      {/* The hand: where the day is now. */}
      {now && (
        <g data-clock-hand>
          <line
            x1={point(now.minute, 50)[0]}
            y1={point(now.minute, 50)[1]}
            x2={point(now.minute, 144)[0]}
            y2={point(now.minute, 144)[1]}
            className="stroke-rose-600"
            strokeWidth={2.5}
            strokeLinecap="round"
          />
          <circle cx={point(now.minute, 144)[0]} cy={point(now.minute, 144)[1]} r={4} className="fill-rose-600" />
        </g>
      )}
      <circle cx={MID} cy={MID} r={48} className="fill-brand-50 stroke-brand-100" strokeWidth={1.5} />
      <text
        x={MID}
        y={MID - 6}
        textAnchor="middle"
        dominantBaseline="central"
        className="fill-stone-900 font-extrabold tabular-nums"
        fontSize={25}
        data-clock-time
      >
        {now ? clock(now.minute) : "--:--"}
      </text>
      <text x={MID} y={MID + 15} textAnchor="middle" className="fill-stone-600 font-semibold" fontSize={10.5} data-clock-day>
        {now ? DAYS[now.weekday] : ""}
      </text>
      <text x={MID} y={MID + 28} textAnchor="middle" className="fill-stone-500" fontSize={9}>
        UAE time
      </text>
    </svg>
  );
}

/* ---------- Choosing a time ---------- */

function TimeSelect({
  label,
  value,
  onChange,
  end = false,
}: {
  label: string;
  value: number;
  onChange: (minute: number) => void;
  // An end can be midnight: "24:00", last in the list.
  end?: boolean;
}) {
  const steps = Array.from({ length: DAY / STEP }, (_, index) => index * STEP);
  const options = end ? [...steps.slice(1), 0] : steps;
  return (
    <label className="block">
      <span className="mb-1 block text-xs font-semibold text-stone-800">{label}</span>
      <select
        aria-label={label}
        value={value}
        onChange={(event) => onChange(Number(event.target.value))}
        className="input tabular-nums"
      >
        {options.map((minute) => (
          <option key={minute} value={minute}>
            {end ? clockEnd(minute) : clock(minute)}
          </option>
        ))}
      </select>
    </label>
  );
}

/* ---------- Adding or changing a shift ---------- */

type Draft = {
  id: string | null;
  userId: string;
  weekdays: number[];
  startMin: number;
  endMin: number;
  hasBreak: boolean;
  breakStartMin: number;
  breakEndMin: number;
};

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
  const set = (change: Partial<Draft>) => setDraft((current) => ({ ...current, ...change }));
  const editing = draft.id !== null;
  const length = lengthOf(draft);

  const withBreak = (on: boolean) => {
    if (!on) return set({ hasBreak: false });
    // A break of an hour (a quarter of one in a short shift), half way through.
    const long = length > 180 ? 60 : STEP;
    const after = Math.max(STEP, Math.floor((length - long) / 2 / STEP) * STEP);
    set({
      hasBreak: true,
      breakStartMin: (draft.startMin + after) % DAY,
      breakEndMin: (draft.startMin + after + long) % DAY,
    });
  };
  const toggleDay = (day: number) =>
    set({
      weekdays: draft.weekdays.includes(day)
        ? draft.weekdays.filter((one) => one !== day)
        : [...draft.weekdays, day].sort((a, b) => a - b),
    });

  const save = () =>
    work(async () => {
      const outcome = await saveShift({
        id: draft.id,
        userId: draft.userId,
        weekdays: draft.weekdays,
        startMin: draft.startMin,
        endMin: draft.endMin,
        breakStartMin: draft.hasBreak ? draft.breakStartMin : null,
        breakEndMin: draft.hasBreak ? draft.breakEndMin : null,
      }).catch(() => ({ error: "It could not be saved. Check the connection and try again." }));
      if (outcome?.error) setError(outcome.error);
      else onClose();
    });
  const remove = async () => {
    if (!draft.id) return;
    const who = people.find((person) => person.id === draft.userId)?.name ?? "this person";
    // (Asked before the saving starts.)
    const sure = await confirmBox(
      `Remove this shift of ${who} (${DAYS[draft.weekdays[0]]}, ${clock(first.startMin)} to ${clockEnd(first.endMin)})?`,
      { title: "Remove shift", yes: "Remove", danger: true },
    );
    if (!sure) return;
    const id = draft.id;
    work(async () => {
      const outcome = await deleteShift(id).catch(() => ({ error: "It could not be removed. Try again." }));
      if (outcome?.error) setError(outcome.error);
      else onClose();
    });
  };

  return (
    <Modal
      title={editing ? "Change shift" : "Add shift"}
      subtitle="UAE time, in 24 hours. A shift that ends before it starts runs over midnight."
      onClose={onClose}
    >
      <form
        data-shift-form
        className="space-y-3.5 p-4"
        onSubmit={(event) => {
          event.preventDefault();
          if (!working) save();
        }}
      >
        <label className="block">
          <span className="mb-1 block text-xs font-semibold text-stone-800">Who</span>
          <select
            aria-label="Who"
            value={draft.userId}
            onChange={(event) => set({ userId: event.target.value })}
            className="input"
          >
            {people.map((person) => (
              <option key={person.id} value={person.id}>
                {person.name}
              </option>
            ))}
          </select>
        </label>

        <div>
          <span className="mb-1 block text-xs font-semibold text-stone-800">{editing ? "Day" : "Days"}</span>
          {editing ? (
            <select
              aria-label="Day"
              value={draft.weekdays[0]}
              onChange={(event) => set({ weekdays: [Number(event.target.value)] })}
              className="input"
            >
              {DAYS.map((day, index) => (
                <option key={day} value={index}>
                  {day}
                </option>
              ))}
            </select>
          ) : (
            <>
              <div className="flex flex-wrap gap-1.5" data-shift-days>
                {DAYS_SHORT.map((day, index) => {
                  const on = draft.weekdays.includes(index);
                  return (
                    <button
                      key={day}
                      type="button"
                      aria-pressed={on}
                      aria-label={DAYS[index]}
                      onClick={() => toggleDay(index)}
                      className={
                        "cursor-pointer rounded-lg border px-2.5 py-1.5 text-xs font-semibold " +
                        (on
                          ? "border-brand bg-brand text-white"
                          : "border-stone-300 bg-white text-stone-700 hover:border-brand hover:text-brand")
                      }
                    >
                      {day}
                    </button>
                  );
                })}
              </div>
              <div className="mt-1.5 flex gap-3 text-xs font-semibold text-brand">
                <button type="button" className="cursor-pointer hover:underline" onClick={() => set({ weekdays: [0, 1, 2, 3, 4] })}>
                  Monday to Friday
                </button>
                <button type="button" className="cursor-pointer hover:underline" onClick={() => set({ weekdays: [0, 1, 2, 3, 4, 5, 6] })}>
                  Every day
                </button>
              </div>
            </>
          )}
        </div>

        <div className="grid grid-cols-2 gap-3">
          <TimeSelect label="From" value={draft.startMin} onChange={(startMin) => set({ startMin })} />
          <TimeSelect label="To" value={draft.endMin} onChange={(endMin) => set({ endMin })} end />
        </div>
        <p className="-mt-2 text-[11px] text-stone-500" data-shift-length>
          {draft.startMin === draft.endMin
            ? "Choose an end that is not the start."
            : `${hoursSaid(length)}${overnight(draft) && draft.endMin !== 0 ? ", over midnight into the next day" : ""}.`}
        </p>

        <div className="rounded-xl border border-stone-200 p-3">
          <label className="flex cursor-pointer items-center gap-2 text-sm font-semibold">
            <input
              type="checkbox"
              checked={draft.hasBreak}
              onChange={(event) => withBreak(event.target.checked)}
              className="size-4 cursor-pointer accent-[#5b4fd9]"
              data-shift-break
            />
            <Coffee className="size-4 text-stone-500" /> Add a break
          </label>
          {draft.hasBreak && (
            <div className="mt-2.5 grid grid-cols-2 gap-3">
              <TimeSelect label="Break from" value={draft.breakStartMin} onChange={(breakStartMin) => set({ breakStartMin })} />
              <TimeSelect label="Break to" value={draft.breakEndMin} onChange={(breakEndMin) => set({ breakEndMin })} end />
            </div>
          )}
        </div>

        {error && (
          <p role="alert" className="text-sm font-semibold text-rose-700" data-shift-error>
            {error}
          </p>
        )}
        <div className="flex items-center gap-2 pt-1">
          {editing && (
            <button type="button" onClick={remove} disabled={working} className="btn-secondary text-rose-700" data-shift-remove>
              <Trash2 className="size-4" /> Remove
            </button>
          )}
          <span className="flex-1" />
          <button type="button" onClick={onClose} className="btn-secondary">
            Cancel
          </button>
          <button type="submit" disabled={working || people.length === 0} className="btn px-5">
            {working ? "Saving…" : "Save"}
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
    const timer = setInterval(read, 15_000);
    return () => clearInterval(timer);
  }, []);
  const [draft, setDraft] = useState<Draft | null>(null);

  const colorOf = (userId: string) =>
    SHIFT_COLORS[Math.max(0, people.findIndex((person) => person.id === userId)) % SHIFT_COLORS.length];
  const nameOf = (userId: string) => people.find((person) => person.id === userId)?.name ?? "—";
  const shiftsOf = (userId: string) => shifts.filter((shift) => shift.userId === userId);

  const add = (weekday: number) =>
    setDraft({
      id: null,
      userId: people[0]?.id ?? "",
      weekdays: [weekday],
      startMin: 9 * 60,
      endMin: 17 * 60,
      hasBreak: false,
      breakStartMin: 13 * 60,
      breakEndMin: 14 * 60,
    });
  const change = (shift: Shift) =>
    setDraft({
      id: shift.id,
      userId: shift.userId,
      weekdays: [shift.weekday],
      startMin: shift.startMin,
      endMin: shift.endMin,
      hasBreak: shift.breakStartMin !== null && shift.breakEndMin !== null,
      breakStartMin: shift.breakStartMin ?? 13 * 60,
      breakEndMin: shift.breakEndMin ?? 14 * 60,
    });

  if (people.length === 0) {
    return (
      <Empty title="Nobody is on Customer Support yet">
        {canEdit
          ? "Open Staff, open someone's account (or add one), and choose the role Customer Support. They can then be given shifts here."
          : "An Owner labels staff as Customer Support under Staff. Their shifts then show here."}
      </Empty>
    );
  }

  // Today on the clock: a ring for each person with hours today.
  const today = now ? piecesOn(now.weekday, shifts) : [];
  const rings = people
    .map((person) => ({
      person,
      color: colorOf(person.id),
      pieces: today.filter((piece) => piece.shift.userId === person.id),
    }))
    .filter((ring) => ring.pieces.length > 0);
  // What each person is doing now, the ones who are on first.
  const states = people
    .map((person) => {
      const mine = shiftsOf(person.id);
      const state = now ? stateAt(now.weekday, now.minute, mine) : null;
      const next = now && !state ? nextStart(now.weekday, now.minute, mine) : null;
      return { person, state, next };
    })
    .sort(
      (a, b) =>
        (a.state ? (a.state.kind === "work" ? 0 : 1) : 2) - (b.state ? (b.state.kind === "work" ? 0 : 1) : 2),
    );
  const onNow = states.filter((one) => one.state?.kind === "work").length;

  return (
    <div className="grid items-start gap-3 lg:grid-cols-[minmax(0,23rem)_minmax(0,1fr)]">
      {/* 1. The main clock, and who is on now. */}
      <section className="card p-4 lg:sticky lg:top-20" data-timetable-now>
        <Clock now={now} rings={rings} />
        <h2 className="mt-3 flex items-center justify-between text-sm font-bold">
          Now
          <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-xs font-bold text-emerald-800" data-on-now>
            {now ? `${onNow} on` : "…"}
          </span>
        </h2>
        <ul className="mt-2 space-y-1.5" data-now-list>
          {states.map(({ person, state, next }) => (
            <li
              key={person.id}
              data-now-person={person.name}
              data-now-state={state ? state.kind : "off"}
              className="flex items-center gap-2 rounded-lg bg-stone-50 px-2.5 py-1.5 text-sm"
            >
              <span className="size-2.5 shrink-0 rounded-full" style={{ backgroundColor: colorOf(person.id) }} />
              <span className="min-w-0 flex-1 truncate font-semibold">
                {person.name}
                {person.id === me && <span className="ml-1 text-xs font-normal text-stone-500">(you)</span>}
              </span>
              <span
                className={
                  "shrink-0 text-xs font-semibold tabular-nums " +
                  (state ? (state.kind === "work" ? "text-emerald-700" : "text-amber-700") : "text-stone-500")
                }
              >
                {!now
                  ? ""
                  : state
                    ? state.kind === "work"
                      ? `On · until ${clockEnd(state.until % DAY)}`
                      : `Break · back ${clockEnd(state.until % DAY)}`
                    : next
                      ? `Off · next ${DAYS_SHORT[next.shift.weekday]} ${clock(next.shift.startMin)}`
                      : "No shifts yet"}
              </span>
            </li>
          ))}
        </ul>
      </section>

      {/* 2. The week, day by day. */}
      <div className="space-y-2.5" data-timetable-week>
        {DAYS.map((day, weekday) => {
          const pieces = piecesOn(weekday, shifts);
          // One line for each shift that has hours on this day.
          const lines = [...new Map(pieces.map((piece) => [piece.shift.id, piece.shift])).values()];
          const isToday = now?.weekday === weekday;
          return (
            <section
              key={day}
              data-day={day}
              className={"card overflow-hidden " + (isToday ? "ring-2 ring-brand/40" : "")}
            >
              <header className="flex items-center gap-2 bg-stone-50 px-3.5 py-2">
                <h2 className="text-sm font-bold">{day}</h2>
                {isToday && (
                  <span className="rounded-full bg-brand px-2 py-0.5 text-[11px] font-bold text-white" data-today>
                    Today
                  </span>
                )}
                <span className="flex-1" />
                {canEdit && (
                  <button
                    type="button"
                    data-add-shift
                    aria-label={`Add a shift on ${day}`}
                    onClick={() => add(weekday)}
                    className="inline-flex cursor-pointer items-center gap-1 rounded-md px-2 py-1 text-xs font-semibold text-brand hover:bg-brand-50"
                  >
                    <Plus className="size-3.5" strokeWidth={2.4} /> Add shift
                  </button>
                )}
              </header>
              {lines.length === 0 ? (
                <p className="px-3.5 py-2.5 text-sm text-stone-500" data-day-empty>
                  Nobody is on.
                </p>
              ) : (
                <ul className="divide-y divide-stone-100">
                  {lines.map((shift) => {
                    const own = shift.weekday === weekday;
                    const rest = breakOf(shift);
                    const color = colorOf(shift.userId);
                    const body = (
                      <>
                        <span className="flex min-w-0 items-center gap-2 sm:w-40 sm:shrink-0">
                          <span className="size-2.5 shrink-0 rounded-full" style={{ backgroundColor: color }} />
                          <span className="truncate font-semibold">{nameOf(shift.userId)}</span>
                        </span>
                        {/* The day from 00 to 24, with this shift's hours in it. */}
                        <span
                          className="relative hidden h-3 min-w-24 flex-1 overflow-hidden rounded-full bg-stone-100 sm:block"
                          aria-hidden
                        >
                          {[6, 12, 18].map((hour) => (
                            <span
                              key={hour}
                              className="absolute inset-y-0 w-px bg-stone-300"
                              style={{ left: `${(hour / 24) * 100}%` }}
                            />
                          ))}
                          {pieces
                            .filter((piece) => piece.shift.id === shift.id)
                            .map((piece) => (
                              <span
                                key={piece.from}
                                className="absolute inset-y-0"
                                style={{
                                  left: `${(piece.from / DAY) * 100}%`,
                                  width: `${((piece.to - piece.from) / DAY) * 100}%`,
                                  backgroundColor: color,
                                  opacity: piece.kind === "break" ? 0.3 : 1,
                                }}
                              />
                            ))}
                        </span>
                        <span className="shrink-0 text-right text-sm tabular-nums sm:w-56">
                          {own ? (
                            <>
                              <b>
                                {clock(shift.startMin)} – {clockEnd(shift.endMin)}
                              </b>
                              {overnight(shift) && shift.endMin !== 0 && (
                                <span className="text-xs text-stone-500"> next day</span>
                              )}
                              <span className="block text-xs text-stone-500">
                                {rest
                                  ? `Break ${clock(shift.breakStartMin!)} – ${clockEnd(shift.breakEndMin!)} · `
                                  : ""}
                                {hoursSaid(workedOf(shift))}
                              </span>
                            </>
                          ) : (
                            <span className="text-xs text-stone-600">
                              from {DAYS[shift.weekday]} night · until <b>{clockEnd(shift.endMin)}</b>
                            </span>
                          )}
                        </span>
                      </>
                    );
                    const row = "flex w-full flex-wrap items-center gap-x-3 gap-y-1 px-3.5 py-2 text-left max-sm:justify-between";
                    return (
                      <li key={shift.id} data-shift-row={nameOf(shift.userId)} data-shift-own={own || undefined}>
                        {canEdit ? (
                          <button
                            type="button"
                            title="Change or remove this shift"
                            onClick={() => change(shift)}
                            className={row + " cursor-pointer hover:bg-brand-50/60"}
                          >
                            {body}
                          </button>
                        ) : (
                          <div className={row}>{body}</div>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>
          );
        })}
      </div>

      {draft && <ShiftForm people={people} draft={draft} onClose={() => setDraft(null)} />}
    </div>
  );
}
