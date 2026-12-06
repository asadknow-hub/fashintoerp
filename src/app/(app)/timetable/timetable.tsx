"use client";

import { Coffee, Plus, Trash2 } from "lucide-react";
import { useEffect, useRef, useState, useTransition } from "react";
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

/* ---------- Picking times on the clock ---------- */

// What a tap on the dial sets: when the shift starts, when it ends, or when
// the break starts.
type Hand = "start" | "end" | "break";
const HAND_LABEL: Record<Hand, string> = { start: "Starts", end: "Ends", break: "Break at" };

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

// The breaks that are offered: minutes, then hours.
const BREAKS = [15, 30, 45, 60, 90, 120];
const breakSaid = (minutes: number) => hoursSaid(minutes);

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

const RING = 108;
// The minute of the day under the pointer, to the quarter hour.
const minuteUnder = (event: { clientX: number; clientY: number }, svg: SVGSVGElement) => {
  const box = svg.getBoundingClientRect();
  const x = ((event.clientX - box.left) / box.width) * SIZE - MID;
  const y = ((event.clientY - box.top) / box.height) * SIZE - MID;
  const turn = (Math.atan2(x, -y) + 2 * Math.PI) % (2 * Math.PI);
  return (Math.round(((turn / (2 * Math.PI)) * DAY) / STEP) * STEP) % DAY;
};

// The clock of the shift form: the shift is the thick arc, with a handle at
// its start and at its end, and the break is the pale stretch in it. A tap
// (or a drag) on the dial sets the time of the hand that is chosen; a
// handle can also be dragged itself.
function Dial({
  draft,
  hand,
  color,
  onHand,
  onPick,
}: {
  draft: Draft;
  hand: Hand;
  color: string;
  onHand: (hand: Hand) => void;
  onPick: (hand: Hand, minute: number) => void;
}) {
  // The hand being dragged; and a handle that was pressed but not moved yet
  // (pressed and let go without moving, it was a tap for the chosen hand).
  const dragging = useRef<Hand | null>(null);
  const pressed = useRef<Hand | null>(null);
  const length = lengthOf(draft);
  const breakAfter = (draft.breakStartMin - draft.startMin + DAY) % DAY;
  const handles: { hand: Hand; minute: number }[] = [
    { hand: "start", minute: draft.startMin },
    { hand: "end", minute: draft.endMin },
    ...(draft.breakLength > 0 ? [{ hand: "break" as const, minute: draft.breakStartMin }] : []),
  ];
  // The handle under the pointer, if it is on one (the chosen one first).
  const handleUnder = (event: { clientX: number; clientY: number }, svg: SVGSVGElement) => {
    const box = svg.getBoundingClientRect();
    const x = ((event.clientX - box.left) / box.width) * SIZE;
    const y = ((event.clientY - box.top) / box.height) * SIZE;
    return [...handles]
      .sort((a, b) => Number(b.hand === hand) - Number(a.hand === hand))
      .find((one) => {
        const [hx, hy] = point(one.minute, RING);
        return Math.hypot(hx - x, hy - y) < 19;
      })?.hand;
  };
  const shown = hand === "start" ? clock(draft.startMin) : hand === "end" ? clockEnd(draft.endMin) : clock(draft.breakStartMin);

  return (
    <svg
      viewBox={`0 0 ${SIZE} ${SIZE}`}
      className="mx-auto block w-full max-w-[17.5rem] cursor-pointer touch-none select-none"
      role="img"
      aria-label="24-hour clock: tap or drag to set the time"
      data-shift-dial
      onPointerDown={(event) => {
        const svg = event.currentTarget;
        svg.setPointerCapture(event.pointerId);
        const grabbed = handleUnder(event, svg);
        if (grabbed && grabbed !== hand) {
          pressed.current = grabbed;
          return;
        }
        dragging.current = hand;
        onPick(hand, minuteUnder(event, svg));
      }}
      onPointerMove={(event) => {
        const minute = minuteUnder(event, event.currentTarget);
        // Another hand's handle, pulled away: that hand is the one being set.
        if (pressed.current && minute !== handles.find((one) => one.hand === pressed.current)?.minute) {
          dragging.current = pressed.current;
          pressed.current = null;
          onHand(dragging.current);
        }
        if (dragging.current) onPick(dragging.current, minute);
      }}
      onPointerUp={(event) => {
        if (pressed.current) {
          pressed.current = null;
          dragging.current = hand;
          onPick(hand, minuteUnder(event, event.currentTarget));
        }
        // The start is set: the end is next.
        if (dragging.current === "start") onHand("end");
        dragging.current = null;
      }}
      onPointerCancel={() => {
        dragging.current = null;
        pressed.current = null;
      }}
    >
      <circle cx={MID} cy={MID} r={MID - 2} className="fill-white stroke-stone-200" strokeWidth={1.5} />
      {Array.from({ length: 24 }, (_, hour) => {
        const [x1, y1] = point(hour * 60, 141);
        const [x2, y2] = point(hour * 60, hour % 6 === 0 ? 132 : 136);
        const [tx, ty] = point(hour * 60, 154);
        return (
          <g key={hour}>
            <line x1={x1} y1={y1} x2={x2} y2={y2} className="stroke-stone-400" strokeWidth={hour % 6 === 0 ? 2 : 1} />
            <text
              x={tx}
              y={ty}
              textAnchor="middle"
              dominantBaseline="central"
              className={hour % 6 === 0 ? "fill-stone-900 font-bold" : "fill-stone-600"}
              fontSize={hour % 6 === 0 ? 13 : 11}
            >
              {String(hour).padStart(2, "0")}
            </text>
          </g>
        );
      })}
      <circle cx={MID} cy={MID} r={RING} fill="none" className="stroke-stone-100" strokeWidth={24} />
      {/* The shift, and the break in it. */}
      <path d={arc(draft.startMin, draft.startMin + length, RING)} fill="none" stroke={color} strokeWidth={24} strokeLinecap="round" />
      {draft.breakLength > 0 && (
        <path
          d={arc(draft.startMin + breakAfter, draft.startMin + breakAfter + draft.breakLength, RING)}
          fill="none"
          stroke="#fde68a"
          strokeWidth={24}
          data-dial-break
        />
      )}
      {handles.map((one) => {
        const [x, y] = point(one.minute, RING);
        const on = one.hand === hand;
        return (
          <g key={one.hand} data-dial-handle={one.hand}>
            {on && <circle cx={x} cy={y} r={19} fill={one.hand === "break" ? "#d97706" : color} fillOpacity={0.2} />}
            <circle
              cx={x}
              cy={y}
              r={one.hand === "break" ? 9 : 12}
              fill={one.hand === "end" ? "#fff" : one.hand === "break" ? "#d97706" : color}
              stroke={one.hand === "break" ? "#fff" : color}
              strokeWidth={one.hand === "end" ? 5 : 3}
            />
            {one.hand === "start" && <circle cx={x} cy={y} r={4} fill="#fff" />}
          </g>
        );
      })}
      <text x={MID} y={MID - 22} textAnchor="middle" className="fill-stone-500 font-semibold" fontSize={12}>
        {HAND_LABEL[hand]}
      </text>
      <text
        x={MID}
        y={MID + 4}
        textAnchor="middle"
        dominantBaseline="central"
        className="fill-stone-900 font-extrabold tabular-nums"
        fontSize={34}
        data-dial-time
      >
        {shown}
      </text>
      <text x={MID} y={MID + 30} textAnchor="middle" className="fill-stone-500" fontSize={10.5}>
        tap the clock
      </text>
    </svg>
  );
}

/* ---------- Adding or changing a shift ---------- */

function ShiftForm({
  people,
  draft: first,
  colorOf,
  onClose,
}: {
  people: Person[];
  draft: Draft;
  colorOf: (userId: string) => string;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState(first);
  // The hand the clock sets. (With no break there is no break hand.)
  const [chosen, setHand] = useState<Hand>("start");
  const [error, setError] = useState<string | null>(null);
  const [working, work] = useTransition();
  const set = (change: Partial<Draft>) => setDraft((current) => fitBreak({ ...current, ...change }));
  const hand: Hand = chosen === "break" && draft.breakLength === 0 ? "start" : chosen;
  const editing = draft.id !== null;
  const length = lengthOf(draft);
  const breakEnd = (draft.breakStartMin + draft.breakLength) % DAY;

  // A time picked on the clock (or with the arrow keys) for one of the hands.
  const pick = (which: Hand, minute: number) => {
    setError(null);
    setDraft((current) => {
      // (A start put where the end is pushes the end on: the shift keeps its length.)
      if (which === "start") {
        return fitBreak({
          ...current,
          startMin: minute,
          endMin: minute === current.endMin ? (minute + lengthOf(current)) % DAY : current.endMin,
        });
      }
      if (which === "end") return minute === current.startMin ? current : fitBreak({ ...current, endMin: minute });
      return fitBreak({ ...current, breakStartMin: minute });
    });
  };
  const timeOf = (which: Hand) =>
    which === "start" ? draft.startMin : which === "end" ? draft.endMin : draft.breakStartMin;
  const setBreak = (minutes: number) => {
    setError(null);
    if (minutes === 0) {
      setDraft((current) => ({ ...current, breakLength: 0 }));
      if (hand === "break") setHand("start");
      return;
    }
    // A break that is on already keeps its place; a new one goes in the middle.
    setDraft((current) => (current.breakLength > 0 ? fitBreak({ ...current, breakLength: minutes }) : midBreak(current, minutes)));
    setHand("break");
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
        breakStartMin: draft.breakLength > 0 ? draft.breakStartMin : null,
        breakEndMin: draft.breakLength > 0 ? breakEnd : null,
      }).catch(() => ({ error: "It could not be saved. Check the connection and try again." }));
      if (outcome?.error) setError(outcome.error);
      else onClose();
    });
  const remove = async () => {
    if (!draft.id) return;
    const who = people.find((person) => person.id === draft.userId)?.name ?? "this person";
    // (Asked before the saving starts.)
    const sure = await confirmBox(
      `Remove this shift of ${who} (${DAYS[first.weekdays[0]]}, ${clock(first.startMin)} to ${clockEnd(first.endMin)})?`,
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

  const chip = (which: Hand, text: string) => (
    <button
      type="button"
      data-hand={which}
      aria-pressed={hand === which}
      title="Choose it, then tap the clock (or use the arrow keys)"
      onClick={() => setHand(which)}
      onKeyDown={(event) => {
        const step = ["ArrowUp", "ArrowRight"].includes(event.key) ? STEP : ["ArrowDown", "ArrowLeft"].includes(event.key) ? -STEP : 0;
        if (!step) return;
        event.preventDefault();
        setHand(which);
        pick(which, (timeOf(which) + step + DAY) % DAY);
      }}
      className={
        "min-w-0 flex-1 cursor-pointer rounded-xl border px-2 py-1.5 text-center " +
        (hand === which ? "border-brand bg-brand text-white" : "border-stone-300 bg-white hover:border-brand")
      }
    >
      <span className={"block text-[11px] font-semibold " + (hand === which ? "text-white/80" : "text-stone-500")}>
        {HAND_LABEL[which]}
      </span>
      <span className="block text-lg leading-tight font-extrabold tabular-nums" data-hand-time>
        {text}
      </span>
    </button>
  );

  return (
    <Modal
      title={editing ? "Change shift" : "Add shift"}
      subtitle="UAE time, in 24 hours. Choose Starts or Ends, then tap the clock."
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

        {/* The hours: picked on the clock. */}
        <div>
          <div className="flex gap-2">
            {chip("start", clock(draft.startMin))}
            {chip("end", clockEnd(draft.endMin))}
            {draft.breakLength > 0 && chip("break", clock(draft.breakStartMin))}
          </div>
          <div className="mt-2">
            <Dial draft={draft} hand={hand} color={colorOf(draft.userId)} onHand={setHand} onPick={pick} />
          </div>
          <p className="mt-1 text-center text-xs text-stone-600" data-shift-length>
            {hoursSaid(length)}
            {overnight(draft) && draft.endMin !== 0 ? ", over midnight into the next day" : ""}.
            {draft.breakLength > 0 && (
              <span data-shift-work> {hoursSaid(length - draft.breakLength)} of work.</span>
            )}
          </p>
        </div>

        {/* The break: how long, then when. */}
        <div className="rounded-xl border border-stone-200 p-3" data-shift-break>
          <span className="mb-1.5 flex items-center gap-1.5 text-xs font-semibold text-stone-800">
            <Coffee className="size-4 text-stone-500" /> Break: how long?
          </span>
          <div className="flex flex-wrap gap-1.5">
            {[0, ...new Set([...BREAKS, draft.breakLength].filter((minutes) => minutes > 0))]
              .sort((a, b) => a - b)
              .map((minutes) => {
                const on = draft.breakLength === minutes;
                // (A break has to leave some of the shift on each side of it.)
                const fits = minutes === 0 || length - minutes - STEP >= STEP;
                return (
                  <button
                    key={minutes}
                    type="button"
                    data-break-length={minutes}
                    aria-pressed={on}
                    disabled={!fits}
                    onClick={() => setBreak(minutes)}
                    className={
                      "cursor-pointer rounded-lg border px-2.5 py-1.5 text-xs font-semibold disabled:cursor-not-allowed disabled:opacity-40 " +
                      (on
                        ? "border-brand bg-brand text-white"
                        : "border-stone-300 bg-white text-stone-700 hover:border-brand hover:text-brand")
                    }
                  >
                    {minutes === 0 ? "No break" : breakSaid(minutes)}
                  </button>
                );
              })}
          </div>
          {draft.breakLength > 0 && (
            <p className="mt-2 text-xs text-stone-600" data-break-when>
              Break from <b className="tabular-nums">{clock(draft.breakStartMin)}</b> to{" "}
              <b className="tabular-nums">{clockEnd(breakEnd)}</b>. To move it, choose{" "}
              <button type="button" className="cursor-pointer font-semibold text-brand hover:underline" onClick={() => setHand("break")}>
                Break at
              </button>{" "}
              and tap the clock.
            </p>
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
      breakLength: 0,
      breakStartMin: 13 * 60,
    });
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

      {draft && <ShiftForm people={people} draft={draft} colorOf={colorOf} onClose={() => setDraft(null)} />}
    </div>
  );
}
