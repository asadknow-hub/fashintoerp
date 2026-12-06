"use server";

import { and, eq, ne } from "drizzle-orm";
import type { ActionState } from "@/components/action-form";
import { db } from "@/db";
import { supportShifts, users } from "@/db/schema";
import { audit } from "@/lib/audit";
import { requireUser } from "@/lib/auth";
import { pagesChanged } from "@/lib/changed";
import { isUuid } from "@/lib/format";
import { manages } from "@/lib/roles";
import { breakOf, clock, clockEnd, DAY, DAYS, overlap, STEP } from "@/lib/timetable";

// The Timetable is read by everyone of the office, and written by Owners
// and the System Admin.

const ONLY_MANAGERS = { error: "Only an Owner or the System Admin can change the timetable." };

// A time of the day as the form sends it: whole minutes, on the quarter hour.
const time = (value: unknown) =>
  typeof value === "number" && Number.isInteger(value) && value >= 0 && value < DAY && value % STEP === 0
    ? value
    : null;

const daysSaid = (days: number[]) => {
  const names = days.map((day) => DAYS[day]);
  return names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : names[0];
};

export type ShiftInput = {
  // The shift being changed; nothing for a new one.
  id?: string | null;
  userId: string;
  // A new shift can be put on several days at once.
  weekdays: number[];
  startMin: number;
  endMin: number;
  breakStartMin: number | null;
  breakEndMin: number | null;
};

export async function saveShift(input: ShiftInput): Promise<ActionState> {
  const me = await requireUser();
  if (!manages(me.role)) return ONLY_MANAGERS;
  const id = input?.id ? String(input.id) : null;
  if ((id && !isUuid(id)) || !isUuid(String(input?.userId))) return { error: "Choose who the shift is for." };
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
      error: `The break must be inside the shift (${clock(startMin)} to ${clockEnd(endMin)}), and shorter than it.`,
    };
  }
  const weekdays = [...new Set(Array.isArray(input.weekdays) ? input.weekdays : [])]
    .filter((day) => Number.isInteger(day) && day >= 0 && day <= 6)
    .sort((a, b) => a - b);
  if (weekdays.length === 0) return { error: "Choose at least one day." };
  if (id && weekdays.length !== 1) return { error: "A shift is on one day. Add another shift for another day." };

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
    if (id) {
      const [old] = await tx.select({ id: supportShifts.id }).from(supportShifts).where(eq(supportShifts.id, id));
      if (!old) return { error: "This shift was removed a moment ago." } as const;
    }
    const others = await tx
      .select({ weekday: supportShifts.weekday, startMin: supportShifts.startMin, endMin: supportShifts.endMin })
      .from(supportShifts)
      .where(and(eq(supportShifts.userId, person.id), id ? ne(supportShifts.id, id) : undefined));
    const fresh = weekdays.map((weekday) => ({ weekday, startMin, endMin }));
    for (const [at, one] of fresh.entries()) {
      const clash = [...others, ...fresh.slice(0, at)].find((other) => overlap(one, other));
      if (clash) {
        return {
          error: `${person.name} already has a shift then: ${DAYS[clash.weekday]} ${clock(clash.startMin)} to ${clockEnd(clash.endMin)}. Change that one, or choose other hours.`,
        } as const;
      }
    }
    const values = { userId: person.id, startMin, endMin, breakStartMin, breakEndMin };
    if (id) {
      await tx.update(supportShifts).set({ ...values, weekday: weekdays[0] }).where(eq(supportShifts.id, id));
    } else {
      await tx.insert(supportShifts).values(weekdays.map((weekday) => ({ ...values, weekday })));
    }
    return { name: person.name } as const;
  });
  if ("error" in said) return said;

  await audit(me, {
    area: "staff",
    action: id ? "timetable.changed" : "timetable.added",
    subject: said.name,
    summary:
      `${id ? "Changed a shift on" : "Added to"} the timetable: ${said.name}, ${daysSaid(weekdays)}, ` +
      `${clock(startMin)} to ${clockEnd(endMin)}` +
      (breakStartMin !== null && breakEndMin !== null ? `, break ${clock(breakStartMin)} to ${clockEnd(breakEndMin)}` : ""),
  });
  pagesChanged();
  return { ok: "Saved." };
}

export async function deleteShift(shiftId: string): Promise<ActionState> {
  const me = await requireUser();
  if (!manages(me.role)) return ONLY_MANAGERS;
  if (!isUuid(String(shiftId))) return { error: "Shift not found." };
  const [gone] = await db
    .delete(supportShifts)
    .where(eq(supportShifts.id, shiftId))
    .returning({
      userId: supportShifts.userId,
      weekday: supportShifts.weekday,
      startMin: supportShifts.startMin,
      endMin: supportShifts.endMin,
    });
  if (gone) {
    const [person] = await db.select({ name: users.name }).from(users).where(eq(users.id, gone.userId));
    await audit(me, {
      area: "staff",
      action: "timetable.removed",
      subject: person?.name ?? "Customer Support",
      summary: `Removed from the timetable: ${person?.name ?? "someone"}, ${DAYS[gone.weekday]}, ${clock(gone.startMin)} to ${clockEnd(gone.endMin)}`,
    });
  }
  pagesChanged();
  return { ok: "Removed." };
}
