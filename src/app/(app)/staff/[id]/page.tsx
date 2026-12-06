import { and, desc, eq, sql } from "drizzle-orm";
import { notFound } from "next/navigation";
import { Fresh } from "@/components/fresh";
import { FreshOnVisit } from "@/components/fresh-on-visit";
import { db } from "@/db";
import { salaryPayments, users } from "@/db/schema";
import { requireOwner } from "@/lib/auth";
import { isUuid } from "@/lib/format";
import { builtAt, heldPage } from "@/lib/page-life";
import { canManage } from "@/lib/roles";
import { nextPayDay, payReference } from "@/lib/salary";
import { getPrefs } from "@/lib/settings";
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
  const [[staff], payments, [totals], [did]] = await Promise.all([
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
    // What they did: orders and exchanges they created, and the returns and
    // cancellations they recorded (from the activity log, one per order).
    db.execute<Record<string, number>>(sql`
      select
        (select count(*) from orders o where o.created_by = ${id} and o.exchange_of_id is null)::int as orders,
        (select count(*) from orders o where o.created_by = ${id} and o.exchange_of_id is null
          and o.created_at >= ${monthStart})::int as orders_month,
        (select count(*) from orders o where o.created_by = ${id} and o.exchange_of_id is not null)::int as exchanges,
        (select count(*) from orders o where o.created_by = ${id} and o.exchange_of_id is not null
          and o.created_at >= ${monthStart})::int as exchanges_month,
        (select count(distinct a.order_id) from audit_log a
          where a.user_id = ${id} and a.action = 'order.returned')::int as returns,
        (select count(distinct a.order_id) from audit_log a
          where a.user_id = ${id} and a.action = 'order.returned' and a.at >= ${monthStart})::int as returns_month,
        (select count(distinct a.order_id) from audit_log a
          where a.user_id = ${id} and a.action = 'order.cancelled')::int as cancelled,
        (select count(distinct a.order_id) from audit_log a
          where a.user_id = ${id} and a.action = 'order.cancelled' and a.at >= ${monthStart})::int as cancelled_month
    `),
  ]);
  if (!staff) notFound();
  const self = staff.id === me.id;
  // An Owner can open their own account and Staff accounts, nobody else's.
  if (!self && !canManage(me.role, staff.role)) notFound();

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
        }))}
        work={{
          orders: { all: Number(did.orders), month: Number(did.orders_month) },
          exchanges: { all: Number(did.exchanges), month: Number(did.exchanges_month) },
          returns: { all: Number(did.returns), month: Number(did.returns_month) },
          cancelled: { all: Number(did.cancelled), month: Number(did.cancelled_month) },
        }}
        summary={{
          lastPaid: lastSalary ? { amount: Number(lastSalary.amount), day: lastSalary.day } : null,
          nextPay: nextPayDay(staff.payDay, today, lastSalary?.day ?? null),
          paidThisYear: Number(totals.paidThisYear),
          paidInAll: Number(totals.paidInAll),
          outstanding: Number(totals.outstanding),
        }}
      />
    </FreshOnVisit>
  );
}
