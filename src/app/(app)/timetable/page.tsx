import { and, asc, eq } from "drizzle-orm";
import { Fresh } from "@/components/fresh";
import { PageHeader } from "@/components/ui";
import { db } from "@/db";
import { supportShifts, users } from "@/db/schema";
import { requireUser } from "@/lib/auth";
import { builtAt, heldPage } from "@/lib/page-life";
import { manages } from "@/lib/roles";
import { Timetable } from "./timetable";

// The Timetable: when each Customer Support person works, week after week,
// in UAE time. On top a 24-hour clock of today; under it the week, day by
// day. Everyone of the office reads it; Owners and the System Admin write it.
export default async function TimetablePage() {
  "use cache: private";
  heldPage();
  const user = await requireUser();
  // Customer Support: Staff who are marked so, and can sign in.
  const onSupport = and(eq(users.role, "staff"), eq(users.support, true), eq(users.active, true));
  const [people, shifts] = await Promise.all([
    db.select({ id: users.id, name: users.name }).from(users).where(onSupport).orderBy(asc(users.name), asc(users.createdAt)),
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
      <PageHeader title="Timetable" subtitle="Who is on Customer Support, and when. All times are UAE time, in 24 hours." />
      <Timetable people={people} shifts={shifts} canEdit={manages(user.role)} me={user.id} />
    </>
  );
}
