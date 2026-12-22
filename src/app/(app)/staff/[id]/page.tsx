import { and, desc, eq, sql } from "drizzle-orm";
import { notFound } from "next/navigation";
import { Fresh } from "@/components/fresh";
import { FreshOnVisit } from "@/components/fresh-on-visit";
import { db } from "@/db";
import { payoutDraws, salaryPayments, users } from "@/db/schema";
import { requireOwner } from "@/lib/auth";
import { isUuid } from "@/lib/format";
import { builtAt, heldPage } from "@/lib/page-life";
import { canManage } from "@/lib/roles";
import { salaryPeople } from "@/lib/account-extras";
import { openPayouts } from "@/lib/payout-pays";
import { nextPayDay, payReference } from "@/lib/salary";
import { getPrefs } from "@/lib/settings";
import { staffStats } from "@/lib/staff-stats";
import { StaffDetails } from "./staff-details";

// The money that really left for a payment: an advance in full, a salary
// less the advances it deducted (those left when they were given).
const cash = sql`(${salaryPayments.amount} - ${salaryPayments.deducted})`;

// Staff Details: one member of staff, what they are paid, and every salary
// payment and advance. Only Owners and the System Admin can open it.
export default async function EditStaffPage({ params }: PageProps<"/staff/[id]">) {
  "use cache: private";
  heldPage();
  const [me, { id }, { currency, timezone }] = await Promise.all([
    requireOwner(),
    params,
    getPrefs(),
  ]);
  if (!isUuid(id)) notFound();

  const today = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
  // Where this month starts, by the business's calendar.
  const monthStart = sql`(date_trunc('month', now() at time zone ${timezone}) at time zone ${timezone})`;
  const [[staff], payments, [totals], [person], loose, payouts] = await Promise.all([
    db
      .select({
        id: users.id,
        name: users.name,
        email: users.email,
        role: users.role,
        support: users.support,
        active: users.active,
        salary: users.salary,
        startDate: users.startDate,
        payDay: users.payDay,
        employment: users.employment,
        duties: users.duties,
        riderFee: users.riderFee,
      })
      .from(users)
      .where(eq(users.id, id)),
    db
      .select()
      .from(salaryPayments)
      .where(eq(salaryPayments.userId, id))
      .orderBy(desc(salaryPayments.day), desc(salaryPayments.createdAt))
      .limit(300),
    db
      .select({
        paidInAll: sql<string>`coalesce(sum(${cash}), 0)`,
        paidThisYear: sql<string>`coalesce(sum(${cash}) filter (
          where ${salaryPayments.day} >= ${today.slice(0, 4) + "-01-01"}::date
        ), 0)`,
        outstanding: sql<string>`coalesce(sum(${salaryPayments.amount}) filter (
          where ${salaryPayments.kind} = 'advance' and ${salaryPayments.settledById} is null
        ), 0)`,
      })
      .from(salaryPayments)
      .where(and(eq(salaryPayments.userId, id))),
    // What was paid for each month, and the month to pay next.
    salaryPeople(today, db, { only: id }),
    // Payouts For Salaries with no name on them yet: maybe theirs.
    openPayouts(timezone),
    db
      .select({ id: payoutDraws.id, number: payoutDraws.number })
      .from(payoutDraws)
      .where(sql`${payoutDraws.id} in (select s.payout_id from salary_payments s where s.user_id = ${id})`),
  ]);
  if (!staff || !person) notFound();
  const self = staff.id === me.id;
  // An Owner can open their own account and Staff accounts, nobody else's.
  if (!self && !canManage(me.role, staff.role)) notFound();
  // What they did, as fits their role.
  const work = await staffStats(staff.id, staff.role, monthStart, today.slice(0, 8) + "01");

  const lastSalary = payments.find((payment) => payment.kind === "salary");

  return (
    // Started clean on every visit: a password typed here earlier must not
    // still be in its box (and be set again) next time.
    <FreshOnVisit>
      <Fresh at={builtAt()} />
      <StaffDetails
        staff={{
          ...staff,
          salary: staff.salary === null ? null : Number(staff.salary),
          riderFee: staff.riderFee === null ? null : Number(staff.riderFee),
        }}
        self={self}
        mine={me.role}
        currency={currency}
        today={today}
        rows={payments.map((payment) => ({
          id: payment.id,
          reference: payReference(payment.kind, payment.number),
          kind: payment.kind,
          day: payment.day,
          amount: Number(payment.amount),
          deducted: Number(payment.deducted),
          method: payment.method,
          note: payment.note,
          settled: payment.settledById !== null,
          month: payment.kind === "salary" ? (payment.month ?? payment.day.slice(0, 7)) : null,
          payout: payouts.find((one) => one.id === payment.payoutId)?.number ?? null,
          payoutMade: payment.payoutMade,
        }))}
        work={work}
        person={{
          id: person.id,
          name: person.name,
          salary: person.salary,
          payDay: person.payDay,
          paid: person.paid,
          done: person.done,
          advances: person.advances,
          gone: person.gone,
          month: person.month,
        }}
        loose={loose.filter((one) => one.purpose === "salaries").map(({ number, left }) => ({ number, left }))}
        summary={{
          lastPaid: lastSalary ? { amount: Number(lastSalary.amount), day: lastSalary.day } : null,
          // (Nobody who left is waiting for a next one.)
          nextPay: person.gone ? null : nextPayDay(person),
          paidThisYear: Number(totals.paidThisYear),
          paidInAll: Number(totals.paidInAll),
          outstanding: Number(totals.outstanding),
        }}
      />
    </FreshOnVisit>
  );
}
