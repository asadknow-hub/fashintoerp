import { and, asc, eq } from "drizzle-orm";
import { Headset } from "lucide-react";
import { Fresh } from "@/components/fresh";
import { db } from "@/db";
import { supportShifts, users } from "@/db/schema";
import { requireUser } from "@/lib/auth";
import { builtAt, heldPage } from "@/lib/page-life";
import { manages } from "@/lib/roles";
import { Timetable } from "./timetable";

// The Timetable: when each Customer Support person works, week after week,
// in UAE time. The week is a grid, a column for each day and the hours down
// the side, with every shift a block in it; on top how many are scheduled,
// how often nobody is on, and who is on leave. Everyone of the office reads
// it; Owners and the System Admin write it.
export default async function TimetablePage() {
  "use cache: private";
  heldPage();
  const user = await requireUser();
  // Customer Support: Staff who are marked so, and can sign in.
  const onSupport = and(eq(users.role, "staff"), eq(users.support, true), eq(users.active, true));
  const [people, shifts] = await Promise.all([
    db
      .select({ id: users.id, name: users.name, employment: users.employment })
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
  ]);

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
        people={people.map((one) => ({ id: one.id, name: one.name, onLeave: one.employment === "on_leave" }))}
        shifts={shifts}
        canEdit={manages(user.role)}
        me={user.id}
      />
    </>
  );
}
