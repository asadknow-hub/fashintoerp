"use server";

import { audit } from "@/lib/audit";
import { and, eq, isNull, ne, sql } from "drizzle-orm";
import { pagesChanged } from "@/lib/changed";
import { redirect } from "next/navigation";
import type { ActionState } from "@/components/action-form";
import { db } from "@/db";
import { orders, payoutDraws, riderHandovers, salaryPayments, sessions, users } from "@/db/schema";
import { salaryPeople } from "@/lib/account-extras";
import { hashPassword, requireOwner } from "@/lib/auth";
import { amount, formatMoney, isUuid, optional, text } from "@/lib/format";
import { dutyLabels, knownDuties } from "@/lib/duties";
import {
  type Employment,
  employmentLabel,
  isMonth,
  methodLabel,
  monthLabel,
  payReference,
  realDay,
  restOf,
} from "@/lib/salary";
import { getPrefs } from "@/lib/settings";
import { riderCash } from "@/lib/riders";
import { canManage, givable, type Role, roleName, SUPPORT } from "@/lib/roles";

// `mine` is the role of whoever is filling the form in: they can only hand
// out the roles below their own (nobody can make a second System Admin).
function readDetails(form: FormData, mine: Role) {
  const name = text(form, "name");
  const email = text(form, "email").toLowerCase();
  // "Customer Support" is Staff by another name: the role is Staff, marked.
  const chosen = text(form, "role") || "staff";
  const asked = chosen === SUPPORT ? "staff" : chosen;
  const role = givable(mine).find((one) => one === asked);
  const support = role === "staff" && chosen === SUPPORT;
  const password = String(form.get("password") ?? "");
  if (!name) return { error: "Enter their name." };
  if (email.length > 200 || !/^\S+@\S+\.\S+$/.test(email)) return { error: "Enter a valid email." };

  // Their job. All of it may be left empty.
  const salary = text(form, "salary") === "" ? null : amount(form, "salary");
  if (text(form, "salary") !== "" && salary === null) {
    return { error: "The salary must be a number, 0 or more." };
  }
  const startDate = text(form, "startDate") || null;
  if (startDate && !realDay(startDate)) return { error: "Choose a real start date." };
  const payDayText = text(form, "payDay");
  const payDay = payDayText === "" ? null : Number(payDayText);
  if (payDay !== null && !(Number.isInteger(payDay) && payDay >= 1 && payDay <= 31)) {
    return { error: "Choose the monthly pay date." };
  }
  const asked2 = text(form, "employment");
  const employment: Employment = Object.hasOwn(employmentLabel, asked2)
    ? (asked2 as Employment)
    : "active";
  // The duties ticked for them.
  const duties = knownDuties(form.getAll("duties"));
  // A rider: what a delivery costs with them (kept for riders only).
  const riderFee = role === "rider" && text(form, "riderFee") !== "" ? amount(form, "riderFee") : null;
  if (role === "rider" && text(form, "riderFee") !== "" && riderFee === null) {
    return { error: "What they are paid per delivery must be a number, 0 or more." };
  }
  return {
    name,
    email,
    role,
    support,
    password,
    job: { salary, startDate, payDay, employment, duties: role === "rider" || role === "logistics" ? [] : duties, riderFee },
  } as const;
}

const todayIn = (timezone: string) =>
  new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());

const notYours = {
  error: "Only the System Admin can change an Owner's account, and nobody can change the System Admin's.",
}

async function emailTaken(email: string, exceptId?: string) {
  const [row] = await db
    .select({ id: users.id })
    .from(users)
    .where(
      exceptId
        ? and(eq(users.email, email), ne(users.id, exceptId))
        : eq(users.email, email),
    )
    .limit(1);
  return !!row;
}

export async function createStaff(
  _state: ActionState,
  form: FormData,
): Promise<ActionState> {
  const me = await requireOwner();
  const details = readDetails(form, me.role);
  if ("error" in details) return details;
  const role = details.role;
  if (!role) return { error: "Only the System Admin can add an Owner." };
  if (details.password.length < 8) {
    return { error: "Password must be at least 8 characters." };
  }
  if (await emailTaken(details.email)) {
    return { error: "Someone already uses that email." };
  }

  await db.insert(users).values({
    name: details.name,
    email: details.email,
    role,
    support: details.support,
    passwordHash: await hashPassword(details.password),
    ...details.job,
  });
  await audit(me, {
    area: "staff",
    action: "staff.created",
    subject: details.name,
    summary: `Added the account ${details.email} as ${roleName(role, details.support)}`,
  });
  // Every page the browser holds is thrown away: the lists show the change.
  pagesChanged();
  redirect("/staff");
}

export async function updateStaff(
  staffId: string,
  _state: ActionState,
  form: FormData,
): Promise<ActionState> {
  const me = await requireOwner();
  if (!isUuid(staffId)) return { error: "Staff member not found." };
  const details = readDetails(form, me.role);
  if ("error" in details) return details;
  const [them] = await db.select({ role: users.role }).from(users).where(eq(users.id, staffId));
  if (!them) return { error: "Staff member not found." };
  const self = staffId === me.id;
  // Your own details, or the account of someone below you.
  if (!self && !canManage(me.role, them.role)) return notYours;
  // Your own role stays as it is; for anyone else it must be one you can give.
  const role = self ? me.role : details.role;
  if (!role) return { error: "Only the System Admin can make someone an Owner." };
  const support = role === "staff" && details.support;
  // A rider who still has parcels or cash stays a rider until those are
  // settled: under another role the orders would stay "with the rider"
  // with nobody able to mark them, and the cash would drop off the page.
  if (them.role === "rider" && role !== "rider") {
    const [open] = await db
      .select({ id: orders.id })
      .from(orders)
      .where(and(eq(orders.riderId, staffId), sql`${orders.status} in ('confirmed', 'packed', 'shipped')`))
      .limit(1);
    const cash = open ? null : await riderCash(db, staffId);
    if (open || (cash && Math.abs(cash.holds) > 0.004) || (cash && cash.waiting > 0.004)) {
      return {
        error: open
          ? "This rider still has orders with them. Give those to someone else first, then change the role."
          : "This rider still has cash to settle. Settle it on the Riders page first, then change the role.",
      };
    }
  }
  // Your own password is changed in Settings, where the current one is asked.
  const password = self ? "" : details.password;
  if (password && password.length < 8) {
    return { error: "New password must be at least 8 characters." };
  }
  if (await emailTaken(details.email, staffId)) {
    return { error: "Someone already uses that email." };
  }

  const active = form.get("active") === "on";
  // You can't lock yourself out.
  if (self && !active) return { error: "You can't remove your own access." };

  const [updated] = await db
    .update(users)
    .set({
      name: details.name,
      email: details.email,
      role,
      support,
      active,
      ...details.job,
      ...(password && {
        passwordHash: await hashPassword(password),
        // A password set by someone else ends the old recovery code too, so
        // the account can't be got back into with it.
        recoveryHash: null,
      }),
    })
    // Still the role it was checked against a moment ago.
    .where(and(eq(users.id, staffId), eq(users.role, them.role)))
    .returning({ id: users.id });
  if (!updated) return { error: "This account was changed a moment ago. Open it again." };

  // A new password or removed access signs them out everywhere.
  if (!self && (password || !active)) {
    await db.delete(sessions).where(eq(sessions.userId, staffId));
  }
  await audit(me, {
    area: "staff",
    action: "staff.edited",
    subject: details.name,
    summary:
      `Edited the account ${details.email}: ${roleName(role, support)}, access ${active ? "on" : "off"}` +
      (password ? ", new password set" : "") +
      (details.job.salary !== null ? `, salary ${formatMoney(details.job.salary)}` : "") +
      `, duties: ${dutyLabels(details.job.duties).join(", ") || "none"}`,
  });
  // Every page the browser holds is thrown away: the lists show the change.
  pagesChanged();
  return { ok: "Changes saved." };
}

export async function deleteStaff(staffId: string): Promise<ActionState> {
  const me = await requireOwner();
  if (!isUuid(staffId)) return { error: "Staff member not found." };
  if (staffId === me.id) return { error: "You can't delete your own account." };
  const [them] = await db.select({ role: users.role }).from(users).where(eq(users.id, staffId));
  if (them && !canManage(me.role, them.role)) return notYours;
  // A rider's orders and cash are told apart by their account: it stays.
  const [carried] = await db
    .select({ id: orders.id })
    .from(orders)
    .where(eq(orders.riderId, staffId))
    .limit(1);
  const [handed] = await db
    .select({ id: riderHandovers.id })
    .from(riderHandovers)
    .where(eq(riderHandovers.riderId, staffId))
    .limit(1);
  if (carried || handed) {
    return {
      error: "This rider has orders or cash on record, so the account is kept. Switch off \"Can sign in\" instead.",
    };
  }
  const [gone] = await db
    .delete(users)
    // Still the role it was checked against a moment ago.
    .where(and(eq(users.id, staffId), eq(users.role, them?.role ?? "staff")))
    .returning({ name: users.name, email: users.email });
  if (gone) {
    await audit(me, {
      area: "staff",
      action: "staff.deleted",
      subject: gone.name,
      summary: `Deleted the account ${gone.email}`,
    });
  }
  // Every page the browser holds is thrown away: the lists show the change.
  pagesChanged();
  redirect("/staff");
}

/* ---------- Salary ---------- */

// Records money paid to a member of staff: their salary, or an advance on
// it. A salary payment can deduct the advances still outstanding: it is
// then recorded in full, and only the rest leaves on its day.
export async function paySalary(
  staffId: string,
  _state: ActionState,
  form: FormData,
): Promise<ActionState> {
  const me = await requireOwner();
  if (!isUuid(staffId)) return { error: "Staff member not found." };
  const [them] = await db
    .select({ id: users.id, name: users.name, role: users.role })
    .from(users)
    .where(eq(users.id, staffId));
  if (!them) return { error: "Staff member not found." };
  if (them.id !== me.id && !canManage(me.role, them.role)) return notYours;
  const { timezone } = await getPrefs();

  const kind = text(form, "kind") === "advance" ? "advance" : "salary";
  const typed = text(form, "amount");
  const sum = amount(form, "amount");
  if (typed === "" || sum === null || Number(sum) <= 0) {
    return { error: "Enter the amount, more than 0." };
  }
  const day = text(form, "day");
  if (!realDay(day)) return { error: "Choose the date." };
  if (day > todayIn(timezone)) return { error: "The date can't be in the future." };
  const method = text(form, "method") === "cash" ? "cash" : "bank";
  const note = optional(form, "note")?.slice(0, 200) ?? null;
  const deduct = kind === "salary" && form.get("deduct") === "on";
  // The month the salary is for, whatever day it is paid on.
  const month = kind === "salary" ? text(form, "month") : null;
  if (month !== null && !isMonth(month)) return { error: "Choose the month this salary is for." };
  const sure = form.get("sure") === "on";
  // "That is all for December": less than the salary, and still finished.
  const all = form.get("all") === "on";

  const paid = await db.transaction(async (tx) => {
    // (One salary of a person at a time, so two can't both pay what is left.)
    await tx.select({ id: users.id }).from(users).where(eq(users.id, staffId)).for("update");
    let monthDone = false;
    if (month !== null) {
      const [person] = await salaryPeople(todayIn(timezone), tx, { only: staffId });
      const rest = person ? restOf(person, month) : null;
      monthDone = all || rest === null || Number(sum) > rest - 0.005;
      if (!sure && rest !== null && Number(sum) > rest + 0.005) {
        return {
          error:
            rest >= 0.01
              ? `Only ${formatMoney(rest)} is left of the salary for ${monthLabel(month)}. Enter that, or tick that you want to pay more.`
              : `The salary for ${monthLabel(month)} is paid already. Choose another month, or tick that you want to pay more.`,
        } as const;
      }
    }
    // The advances this salary settles, if asked: all that are outstanding.
    const owed = deduct
      ? await tx
          .select({ id: salaryPayments.id, amount: salaryPayments.amount })
          .from(salaryPayments)
          .where(
            and(
              eq(salaryPayments.userId, staffId),
              eq(salaryPayments.kind, "advance"),
              isNull(salaryPayments.settledById),
            ),
          )
          .for("update")
      : [];
    const deducted = owed.reduce((total, one) => total + Number(one.amount), 0);
    if (deducted > Number(sum) + 0.005) {
      return {
        error: `The advances still outstanding (${formatMoney(deducted)}) are more than this payment. Untick the deduction, or pay more.`,
      } as const;
    }
    const [made] = await tx
      .insert(salaryPayments)
      .values({
        userId: staffId,
        staffName: them.name,
        kind,
        amount: sum,
        deducted: deducted.toFixed(2),
        method,
        day,
        month,
        monthDone,
        note,
        createdBy: me.id,
        createdByName: me.name,
      })
      .returning({ id: salaryPayments.id, number: salaryPayments.number });
    if (owed.length) {
      await tx
        .update(salaryPayments)
        .set({ settledById: made.id })
        .where(
          sql`${salaryPayments.id} in (${sql.join(owed.map((one) => sql`${one.id}::uuid`), sql`, `)})`,
        );
    }
    return { number: made.number, deducted } as const;
  });
  if ("error" in paid) return { error: paid.error };

  const reference = payReference(kind, paid.number);
  await audit(me, {
    area: "money",
    action: kind === "salary" ? "salary.paid" : "salary.advance",
    subject: them.name,
    summary:
      (kind === "salary"
        ? `Paid ${them.name} a salary of ${formatMoney(sum)} for ${monthLabel(month!)}`
        : `Gave ${them.name} an advance of ${formatMoney(sum)}`) +
      ` (${reference}, ${methodLabel[method].toLowerCase()}, ${day})` +
      (paid.deducted > 0 ? `; ${formatMoney(paid.deducted)} of advances deducted` : ""),
  });
  pagesChanged();
  return { ok: `${reference} recorded.` };
}

// Takes a salary payment or an advance out again (it was typed by mistake).
// The advances a salary payment had deducted become outstanding again.
export async function deleteSalaryPayment(paymentId: string): Promise<ActionState> {
  const me = await requireOwner();
  if (!isUuid(paymentId)) return { error: "That payment no longer exists." };
  const [payment] = await db
    .select({
      id: salaryPayments.id,
      number: salaryPayments.number,
      kind: salaryPayments.kind,
      amount: salaryPayments.amount,
      userId: salaryPayments.userId,
      staffName: salaryPayments.staffName,
      settledById: salaryPayments.settledById,
      role: users.role,
      payoutMade: salaryPayments.payoutMade,
      payout: payoutDraws.number,
    })
    .from(salaryPayments)
    .leftJoin(users, eq(users.id, salaryPayments.userId))
    .leftJoin(payoutDraws, eq(payoutDraws.id, salaryPayments.payoutId))
    .where(eq(salaryPayments.id, paymentId));
  if (!payment) return { error: "That payment no longer exists." };
  if (payment.role && payment.userId !== me.id && !canManage(me.role, payment.role)) return notYours;
  if (payment.payoutMade && payment.payout !== null) {
    return { error: `This was paid by Payout ${payment.payout}. To undo it, take it off that payout on the Payouts page.` };
  }
  if (payment.kind === "advance" && payment.settledById) {
    return {
      error: "This advance was already deducted from a salary. Delete that salary payment first.",
    };
  }
  const [gone] = await db
    .delete(salaryPayments)
    .where(
      and(
        eq(salaryPayments.id, paymentId),
        // Still not deducted (someone may have paid a salary meanwhile).
        payment.kind === "advance" ? isNull(salaryPayments.settledById) : undefined,
      ),
    )
    .returning({ id: salaryPayments.id });
  if (!gone) return { error: "This payment was changed a moment ago. Look again." };
  await audit(me, {
    area: "money",
    action: "salary.deleted",
    subject: payment.staffName,
    summary: `Deleted ${payReference(payment.kind, payment.number)}: ${payment.kind === "salary" ? "a salary payment" : "an advance"} of ${formatMoney(payment.amount)} to ${payment.staffName}`,
  });
  pagesChanged();
  return { ok: "Deleted." };
}

// The month a salary was for, set right afterwards. No money moves.
export async function changeSalaryMonth(paymentId: string, month: string): Promise<ActionState> {
  const me = await requireOwner();
  if (!isUuid(String(paymentId))) return { error: "That payment no longer exists." };
  if (!isMonth(String(month))) return { error: "Choose the month this salary is for." };
  const [payment] = await db
    .select({
      number: salaryPayments.number,
      month: salaryPayments.month,
      userId: salaryPayments.userId,
      staffName: salaryPayments.staffName,
      role: users.role,
    })
    .from(salaryPayments)
    .leftJoin(users, eq(users.id, salaryPayments.userId))
    .where(and(eq(salaryPayments.id, paymentId), eq(salaryPayments.kind, "salary")));
  if (!payment) return { error: "That payment no longer exists." };
  if (payment.role && payment.userId !== me.id && !canManage(me.role, payment.role)) return notYours;
  if (payment.month === month) return { ok: "Saved." };
  await db.update(salaryPayments).set({ month }).where(eq(salaryPayments.id, paymentId));
  await audit(me, {
    area: "money",
    action: "salary.month",
    subject: payment.staffName,
    summary: `${payReference("salary", payment.number)} of ${payment.staffName} is for ${monthLabel(month)}${payment.month ? ` (was ${monthLabel(payment.month)})` : ""}`,
  });
  pagesChanged();
  return { ok: "Saved." };
}
