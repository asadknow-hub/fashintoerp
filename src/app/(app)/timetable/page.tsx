import { and, asc, eq, sql } from "drizzle-orm";
import { Headset } from "lucide-react";
import { Fresh } from "@/components/fresh";
import { db } from "@/db";
import { supportShiftDays, supportShifts, supportTimeOff, users } from "@/db/schema";
import { requireUser } from "@/lib/auth";
import { builtAt, heldPage } from "@/lib/page-life";
import { manages } from "@/lib/roles";
import { Timetable } from "./timetable";

// The Timetable: when each Customer Support person works, week after week,
// in UAE time. The week is a grid, a column for each day and the hours down
// the side, with every shift a block in it, in the color of its person; on
// top how many are scheduled and who is off. Time off (a vacation, a day
// off) is given in whole days, and shows on the shifts of those days; one
// day of a shift can have other hours than usual.
// Everyone of the office reads it; Owners and the System Admin write it.
export default async function TimetablePage() {
  "use cache: private";
  heldPage();
  const user = await requireUser();
  // Customer Support: Staff who are marked so, and can sign in.
  const onSupport = and(eq(users.role, "staff"), eq(users.support, true), eq(users.active, true));
  const [people, shifts, timeOff, changes] = await Promise.all([
    db
      .select({ id: users.id, name: users.name, employment: users.employment, createdAt: users.createdAt })
      .from(users)
      .where(onSupport)
      .orderBy(asc(users.name), asc(users.createdAt)),
    db
      .select({
        id: supportShifts.id,
        userId: supportShifts.userId,
        weekday: supportShifts.weekday,
        startMin: supportShifts.startMin,
        endMin: supportShifts.endMin,
        breakStartMin: supportShifts.breakStartMin,
        breakEndMin: supportShifts.breakEndMin,
      })
      .from(supportShifts)
      .innerJoin(users, eq(users.id, supportShifts.userId))
      .where(onSupport)
      .orderBy(asc(supportShifts.weekday), asc(supportShifts.startMin), asc(users.name)),
    // Time off that is on now, still to come, or over not long ago.
    db
      .select({
        id: supportTimeOff.id,
        userId: supportTimeOff.userId,
        from: supportTimeOff.fromDay,
        to: supportTimeOff.toDay,
        note: supportTimeOff.note,
      })
      .from(supportTimeOff)
      .innerJoin(users, eq(users.id, supportTimeOff.userId))
      .where(and(onSupport, sql`${supportTimeOff.toDay} >= current_date - 60`))
      .orderBy(asc(supportTimeOff.fromDay), asc(users.name)),
    // The days whose hours are not the usual ones (the same stretch).
    db
      .select({
        shiftId: supportShiftDays.shiftId,
        day: supportShiftDays.day,
        startMin: supportShiftDays.startMin,
        endMin: supportShiftDays.endMin,
        breakStartMin: supportShiftDays.breakStartMin,
        breakEndMin: supportShiftDays.breakEndMin,
      })
      .from(supportShiftDays)
      .innerJoin(supportShifts, eq(supportShifts.id, supportShiftDays.shiftId))
      .innerJoin(users, eq(users.id, supportShifts.userId))
      .where(and(onSupport, sql`${supportShiftDays.day} >= current_date - 60`)),
  ]);
  // Everyone keeps their own color: by when their account was made.
  const colorOf = new Map(
    [...people].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime()).map((one, index) => [one.id, index]),
  );

  return (
    <>
      <Fresh at={builtAt()} />
      <div className="mb-4 flex items-center gap-3">
        <span className="flex size-11 shrink-0 items-center justify-center rounded-xl bg-brand-100 text-brand">
          <Headset className="size-6" />
        </span>
        <div className="min-w-0">
          <h1 className="text-2xl leading-tight font-extrabold tracking-tight">Support Team Schedule</h1>
          <p className="text-xs text-stone-600">
            Manage customer support schedules and chat coverage for your e-commerce store.
          </p>
        </div>
      </div>
      <Timetable
        people={people.map((one) => ({
          id: one.id,
          name: one.name,
          onLeave: one.employment === "on_leave",
          color: colorOf.get(one.id) ?? 0,
        }))}
        shifts={shifts}
        timeOff={timeOff}
        changes={changes}
        canEdit={manages(user.role)}
        me={user.id}
      />
    </>
  );
}
