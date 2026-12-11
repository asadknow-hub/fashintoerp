"use server";

import { and, eq, gte, inArray, lte, notInArray } from "drizzle-orm";
import type { ActionState } from "@/components/action-form";
import { db } from "@/db";
import { supportShiftDays, supportShifts, supportTimeOff, users } from "@/db/schema";
import { audit } from "@/lib/audit";
import { requireUser } from "@/lib/auth";
import { pagesChanged } from "@/lib/changed";
import { isUuid } from "@/lib/format";
import { manages } from "@/lib/roles";
import { breakOf, dateSaid, DAY, DAYS, daysFromTo, hoursOf, overlap, STEP, time12, weekdayOf } from "@/lib/timetable";

// The Timetable is read by everyone of the office, and written by Owners
// and the System Admin.

const ONLY_MANAGERS = { error: "Only an Owner or the System Admin can change the timetable." };

// A time of the day as the form sends it: whole minutes, on the quarter hour.
const time = (value: unknown) =>
  typeof value === "number" && Number.isInteger(value) && value >= 0 && value < DAY && value % STEP === 0
    ? value
    : null;

// A calendar day as the form sends it ("2026-12-21"), if it is one.
const dayOf = (value: unknown) => {
  const text = String(value ?? "");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return null;
  const at = new Date(text + "T00:00:00Z");
  return !Number.isNaN(at.getTime()) && at.toISOString().slice(0, 10) === text ? text : null;
};

const daysSaid = (days: number[]) => {
  const names = days.map((day) => DAYS[day]);
  return names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : names[0];
};

export type ShiftInput = {
  // The shifts being changed (the days of one main shift, or one of them);
  // nothing for a new one.
  ids?: string[] | null;
  userId: string;
  // The days of the week it is on.
  weekdays: number[];
  startMin: number;
  endMin: number;
  breakStartMin: number | null;
  breakEndMin: number | null;
};

// The shifts asked for, if they are what they should be.
const idsOf = (value: unknown) => {
  const ids = [...new Set(Array.isArray(value) ? value.map(String) : [])];
  return ids.length <= 50 && ids.every(isUuid) ? ids : null;
};

// A main shift is added (on the days chosen), or changed: its hours, its
// days, whose it is. A day that is taken off it goes; a new one is added.
export async function saveShift(input: ShiftInput): Promise<ActionState> {
  const me = await requireUser();
  if (!manages(me.role)) return ONLY_MANAGERS;
  const ids = idsOf(input?.ids ?? []);
  if (!ids || !isUuid(String(input?.userId))) return { error: "Choose who the shift is for." };
  const startMin = time(input.startMin);
  const endMin = time(input.endMin);
  if (startMin === null || endMin === null) return { error: "Choose when the shift starts and ends." };
  if (startMin === endMin) return { error: "The shift ends at the time it starts. Choose another end." };
  const hasBreak = input.breakStartMin !== null || input.breakEndMin !== null;
  const breakStartMin = hasBreak ? time(input.breakStartMin) : null;
  const breakEndMin = hasBreak ? time(input.breakEndMin) : null;
  if (hasBreak && (breakStartMin === null || breakEndMin === null)) {
    return { error: "Choose when the break starts and ends." };
  }
  if (hasBreak && !breakOf({ startMin, endMin, breakStartMin, breakEndMin })) {
    return {
      error: `The break must be inside the shift (${hoursOf({ startMin, endMin })}), and shorter than it.`,
    };
  }
  const weekdays = [...new Set(Array.isArray(input.weekdays) ? input.weekdays : [])]
    .filter((day) => Number.isInteger(day) && day >= 0 && day <= 6)
    .sort((a, b) => a - b);
  if (weekdays.length === 0) return { error: "Choose at least one day." };
  const changing = ids.length > 0;

  const said = await db.transaction(async (tx) => {
    // (Held while this runs, so two saves for one person can't cross.)
    const [person] = await tx
      .select({ id: users.id, name: users.name, role: users.role, support: users.support })
      .from(users)
      .where(eq(users.id, input.userId))
      .for("update");
    if (!person || person.role !== "staff" || !person.support) {
      return { error: "Only Customer Support staff can be put on the timetable." } as const;
    }
    const old = changing
      ? await tx
          .select({ id: supportShifts.id, userId: supportShifts.userId, weekday: supportShifts.weekday })
          .from(supportShifts)
          .where(inArray(supportShifts.id, ids))
      : [];
    if (changing && old.length === 0) return { error: "This shift was removed a moment ago." } as const;
    const others = await tx
      .select({ weekday: supportShifts.weekday, startMin: supportShifts.startMin, endMin: supportShifts.endMin })
      .from(supportShifts)
      .where(
        and(
          eq(supportShifts.userId, person.id),
          old.length > 0
            ? notInArray(
                supportShifts.id,
                old.map((one) => one.id),
              )
            : undefined,
        ),
      );
    const fresh = weekdays.map((weekday) => ({ weekday, startMin, endMin }));
    for (const [at, one] of fresh.entries()) {
      const clash = [...others, ...fresh.slice(0, at)].find((other) => overlap(one, other));
      if (clash) {
        return {
          error: `${person.name} already has a shift then: ${DAYS[clash.weekday]} ${hoursOf(clash)}. Change that one, or choose other hours.`,
        } as const;
      }
    }
    const values = { userId: person.id, startMin, endMin, breakStartMin, breakEndMin };
    // A day that stays keeps its shift; a shift whose day went is given a
    // new day; what is left over goes, and what is missing is added.
    const spare = [...old];
    const kept = weekdays.map((weekday) => {
      const at = spare.findIndex((one) => one.weekday === weekday);
      return { weekday, shift: at >= 0 ? spare.splice(at, 1)[0] : null };
    });
    const added: number[] = [];
    for (const one of kept) {
      const shift = one.shift ?? spare.shift();
      if (!shift) {
        added.push(one.weekday);
        continue;
      }
      await tx.update(supportShifts).set({ ...values, weekday: one.weekday }).where(eq(supportShifts.id, shift.id));
      // (What was changed for one day was for that day, and for that person.)
      if (shift.weekday !== one.weekday || shift.userId !== person.id) {
        await tx.delete(supportShiftDays).where(eq(supportShiftDays.shiftId, shift.id));
      }
    }
    if (spare.length > 0) {
      await tx.delete(supportShifts).where(
        inArray(
          supportShifts.id,
          spare.map((one) => one.id),
        ),
      );
    }
    if (added.length > 0) {
      await tx.insert(supportShifts).values(added.map((weekday) => ({ ...values, weekday })));
    }
    return { name: person.name } as const;
  });
  if ("error" in said) return said;

  await audit(me, {
    area: "staff",
    action: changing ? "timetable.changed" : "timetable.added",
    subject: said.name,
    summary:
      `${changing ? "Changed a shift on" : "Added to"} the timetable: ${said.name}, ${daysSaid(weekdays)}, ` +
      hoursOf({ startMin, endMin }) +
      (breakStartMin !== null && breakEndMin !== null ? `, break ${time12(breakStartMin)} – ${time12(breakEndMin)}` : ""),
  });
  pagesChanged();
  return { ok: "Saved." };
}

// A shift is removed: one day of the week, or all the days of a main shift
// at once ("Remove from the whole timetable").
export async function deleteShifts(shiftIds: string[]): Promise<ActionState> {
  const me = await requireUser();
  if (!manages(me.role)) return ONLY_MANAGERS;
  const ids = idsOf(shiftIds);
  if (!ids || ids.length === 0) return { error: "Shift not found." };
  const gone = await db.delete(supportShifts).where(inArray(supportShifts.id, ids)).returning({
    userId: supportShifts.userId,
    weekday: supportShifts.weekday,
    startMin: supportShifts.startMin,
    endMin: supportShifts.endMin,
  });
  if (gone.length > 0) {
    const names = await db
      .select({ name: users.name })
      .from(users)
      .where(
        inArray(
          users.id,
          gone.map((one) => one.userId),
        ),
      );
    const name = names.length === 1 ? names[0].name : names.length > 1 ? "Customer Support" : "someone";
    const days = [...new Set(gone.map((one) => one.weekday))].sort((a, b) => a - b);
    const oneHours = gone.every((one) => one.startMin === gone[0].startMin && one.endMin === gone[0].endMin);
    await audit(me, {
      area: "staff",
      action: "timetable.removed",
      subject: name === "someone" ? "Customer Support" : name,
      summary: `Removed from the timetable: ${name}, ${daysSaid(days)}, ${oneHours ? hoursOf(gone[0]) : "all hours"}`,
    });
  }
  pagesChanged();
  return { ok: "Removed." };
}

/* ---------- One day only ---------- */

// "Edit this shift": on one date a shift has other hours, while every other
// week keeps the usual ones. Given its usual hours again, the day is as
// usual again. The break of the shift stays where it still fits.
export async function saveShiftDay(input: {
  shiftId: string;
  day: string;
  startMin: number;
  endMin: number;
}): Promise<ActionState> {
  const me = await requireUser();
  if (!manages(me.role)) return ONLY_MANAGERS;
  if (!isUuid(String(input?.shiftId))) return { error: "Shift not found." };
  const day = dayOf(input?.day);
  if (!day) return { error: "Choose the day again." };
  const startMin = time(input.startMin);
  const endMin = time(input.endMin);
  if (startMin === null || endMin === null) return { error: "Choose when the shift starts and ends." };
  if (startMin === endMin) return { error: "The shift ends at the time it starts. Choose another end." };

  const said = await db.transaction(async (tx) => {
    const [shift] = await tx
      .select({
        id: supportShifts.id,
        userId: supportShifts.userId,
        weekday: supportShifts.weekday,
        startMin: supportShifts.startMin,
        endMin: supportShifts.endMin,
        breakStartMin: supportShifts.breakStartMin,
        breakEndMin: supportShifts.breakEndMin,
        name: users.name,
      })
      .from(supportShifts)
      .innerJoin(users, eq(users.id, supportShifts.userId))
      .where(eq(supportShifts.id, input.shiftId))
      .for("update");
    if (!shift) return { error: "This shift was removed a moment ago." } as const;
    if (weekdayOf(day) !== shift.weekday) {
      return { error: `That day is not a ${DAYS[shift.weekday]}. Open the shift again.` } as const;
    }
    const usual = startMin === shift.startMin && endMin === shift.endMin;
    if (usual) {
      await tx
        .delete(supportShiftDays)
        .where(and(eq(supportShiftDays.shiftId, shift.id), eq(supportShiftDays.day, day)));
      return { shift, usual } as const;
    }
    const others = await tx
      .select({ id: supportShifts.id, weekday: supportShifts.weekday, startMin: supportShifts.startMin, endMin: supportShifts.endMin })
      .from(supportShifts)
      .where(eq(supportShifts.userId, shift.userId));
    const clash = others.find(
      (other) => other.id !== shift.id && overlap({ weekday: shift.weekday, startMin, endMin }, other),
    );
    if (clash) {
      return {
        error: `${shift.name} already has a shift then: ${DAYS[clash.weekday]} ${hoursOf(clash)}. Choose other hours.`,
      } as const;
    }
    const fits = breakOf({ startMin, endMin, breakStartMin: shift.breakStartMin, breakEndMin: shift.breakEndMin });
    const hours = {
      startMin,
      endMin,
      breakStartMin: fits ? shift.breakStartMin : null,
      breakEndMin: fits ? shift.breakEndMin : null,
      byName: me.name,
    };
    await tx
      .insert(supportShiftDays)
      .values({ shiftId: shift.id, day, ...hours })
      .onConflictDoUpdate({ target: [supportShiftDays.shiftId, supportShiftDays.day], set: hours });
    return { shift, usual } as const;
  });
  if ("error" in said) return said;

  const when = `${DAYS[said.shift.weekday]} ${dateSaid(day, true)}`;
  await audit(me, {
    area: "staff",
    action: said.usual ? "timetable.day_usual" : "timetable.day_changed",
    subject: said.shift.name,
    summary: said.usual
      ? `Back to the usual hours on the timetable: ${said.shift.name}, ${when}, ${hoursOf(said.shift)}`
      : `Changed one day on the timetable: ${said.shift.name}, ${when}, ${hoursOf({ startMin, endMin })} (usually ${hoursOf(said.shift)})`,
  });
  pagesChanged();
  return { ok: "Saved." };
}

/* ---------- Time off ---------- */

// "Dec 21, 2026" or "Dec 21 – Dec 27, 2026".
const daysSpan = (from: string, to: string) =>
  from === to ? dateSaid(from, true) : `${dateSaid(from)} – ${dateSaid(to, true)}`;

// "Time Off": someone of Customer Support is away for whole days (a
// vacation, a day off). Their shifts on those days show as off.
export async function saveTimeOff(input: {
  userId: string;
  from: string;
  to: string;
  note: string;
}): Promise<ActionState> {
  const me = await requireUser();
  if (!manages(me.role)) return ONLY_MANAGERS;
  if (!isUuid(String(input?.userId))) return { error: "Choose who is off." };
  const from = dayOf(input?.from);
  const to = dayOf(input?.to);
  if (!from || !to) return { error: "Choose the first and the last day off." };
  if (to < from) return { error: "The last day off is before the first. Choose the days again." };
  if (daysFromTo(from, to) > 366) return { error: "Time off can be a year at most. Choose a nearer last day." };
  const note = String(input?.note ?? "").trim().replace(/\s+/g, " ").slice(0, 80) || null;

  const said = await db.transaction(async (tx) => {
    // (Held while this runs, so two saves for one person can't cross.)
    const [person] = await tx
      .select({ id: users.id, name: users.name, role: users.role, support: users.support })
      .from(users)
      .where(eq(users.id, input.userId))
      .for("update");
    if (!person || person.role !== "staff" || !person.support) {
      return { error: "Only Customer Support staff can be given time off here." } as const;
    }
    const [clash] = await tx
      .select({ fromDay: supportTimeOff.fromDay, toDay: supportTimeOff.toDay })
      .from(supportTimeOff)
      .where(and(eq(supportTimeOff.userId, person.id), lte(supportTimeOff.fromDay, to), gte(supportTimeOff.toDay, from)))
      .limit(1);
    if (clash) {
      return {
        error: `${person.name} is already off then: ${daysSpan(clash.fromDay, clash.toDay)}. Remove that one first, or choose other days.`,
      } as const;
    }
    await tx.insert(supportTimeOff).values({ userId: person.id, fromDay: from, toDay: to, note, byName: me.name });
    return { name: person.name } as const;
  });
  if ("error" in said) return said;

  await audit(me, {
    area: "staff",
    action: "timetable.off_added",
    subject: said.name,
    summary: `Time off on the timetable: ${said.name}, ${daysSpan(from, to)}${note ? ` (${note})` : ""}`,
  });
  pagesChanged();
  return { ok: "Saved." };
}

export async function deleteTimeOff(offId: string): Promise<ActionState> {
  const me = await requireUser();
  if (!manages(me.role)) return ONLY_MANAGERS;
  if (!isUuid(String(offId))) return { error: "Time off not found." };
  const [gone] = await db.delete(supportTimeOff).where(eq(supportTimeOff.id, offId)).returning();
  if (gone) {
    const [person] = await db.select({ name: users.name }).from(users).where(eq(users.id, gone.userId));
    await audit(me, {
      area: "staff",
      action: "timetable.off_removed",
      subject: person?.name ?? "Customer Support",
      summary: `Removed time off from the timetable: ${person?.name ?? "someone"}, ${daysSpan(gone.fromDay, gone.toDay)}`,
    });
  }
  pagesChanged();
  return { ok: "Removed." };
}
