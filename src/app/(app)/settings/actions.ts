"use server";

import { randomBytes } from "node:crypto";
import { and, eq, ne, sql } from "drizzle-orm";
import { pagesChanged } from "@/lib/changed";
import type { ActionState } from "@/components/action-form";
import { db } from "@/db";
import { deliveryCompanies, deliveryReceipts, loginAttempts, orders, settings, users } from "@/db/schema";
import { audit } from "@/lib/audit";
import { endOtherSessions, hashPassword, requireOwner, requireUser, verifyPassword } from "@/lib/auth";
import { amount, isTimeZone, isUuid, text } from "@/lib/format";

export async function updateBusiness(
  _state: ActionState,
  form: FormData,
): Promise<ActionState> {
  const me = await requireOwner();
  const businessName = text(form, "businessName");
  if (!businessName) return { error: "Enter your business name." };
  const timezone = text(form, "timezone");
  if (!timezone || !isTimeZone(timezone)) return { error: "Pick a time zone." };
  await db.update(settings).set({ businessName, timezone }).where(eq(settings.id, 1));
  await audit(me, {
    area: "settings",
    action: "settings.business",
    subject: "Business settings",
    summary: `Saved the business name "${businessName}" and time zone ${timezone}`,
  });
  pagesChanged();
  return { ok: "Saved." };
}

// Wrong tries of one's own current password, from a session that is already
// signed in (a device left open, say): counted like wrong sign-ins, and
// after a handful within a quarter of an hour no more are looked at.
const OWN_TRIES = 8;
const ownTries = (userId: string) => `own:${userId}`;
async function tooManyOwnTries(userId: string) {
  const [{ tries }] = await db
    .select({ tries: sql<number>`count(*)::int` })
    .from(loginAttempts)
    .where(and(eq(loginAttempts.email, ownTries(userId)), sql`${loginAttempts.createdAt} > now() - interval '15 minutes'`));
  return tries >= OWN_TRIES;
}
const TOO_MANY_OWN = { error: "Too many wrong tries. Wait 15 minutes and try again." };

export async function changePassword(
  _state: ActionState,
  form: FormData,
): Promise<ActionState> {
  const user = await requireUser();
  const current = String(form.get("current") ?? "");
  const next = String(form.get("next") ?? "");
  if (next.length < 8) return { error: "New password must be at least 8 characters." };

  const [row] = await db
    .select({ passwordHash: users.passwordHash })
    .from(users)
    .where(eq(users.id, user.id));
  if (await tooManyOwnTries(user.id)) return TOO_MANY_OWN;
  if (!row || !(await verifyPassword(current, row.passwordHash))) {
    await db.insert(loginAttempts).values({ email: ownTries(user.id) });
    return { error: "Your current password is wrong." };
  }
  await db
    .update(users)
    .set({ passwordHash: await hashPassword(next) })
    .where(eq(users.id, user.id));
  // Anyone signed in elsewhere with the old password is signed out.
  await endOtherSessions(user.id);
  await audit(user, {
    area: "account",
    action: "account.password",
    subject: user.name,
    summary: "Changed their own password",
  });
  return { ok: "Password changed. Other devices were signed out." };
}

// Letters and digits that are hard to mix up when written down.
const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

// Makes a fresh one-time code for getting back in after a forgotten password.
// Only its scrambled form is stored, so it is shown this once and never again.
// It asks for the current password, like changing the password does: a code
// is as good as the password itself, so a device left signed in must not be
// enough to make one.
export async function createRecoveryCode(
  _state: ActionState,
  form: FormData,
): Promise<ActionState> {
  const user = await requireUser();
  const [row] = await db
    .select({ passwordHash: users.passwordHash })
    .from(users)
    .where(eq(users.id, user.id));
  if (await tooManyOwnTries(user.id)) return TOO_MANY_OWN;
  if (!row || !(await verifyPassword(String(form.get("current") ?? ""), row.passwordHash))) {
    await db.insert(loginAttempts).values({ email: ownTries(user.id) });
    return { error: "Your current password is wrong." };
  }
  const bytes = randomBytes(20);
  const letters = [...bytes].map((byte) => CODE_ALPHABET[byte % CODE_ALPHABET.length]);
  const code = [0, 5, 10, 15].map((start) => letters.slice(start, start + 5).join("")).join("-");
  await db
    .update(users)
    .set({ recoveryHash: await hashPassword(code.replaceAll("-", "")) })
    .where(eq(users.id, user.id));
  await audit(user, {
    area: "account",
    action: "account.recovery_code",
    subject: user.name,
    summary: "Created a new recovery code",
  });
  pagesChanged();
  return {
    ok: `Your recovery code is ${code} — write it down and keep it somewhere safe. It will not be shown again.`,
  };
}

/* ---------- Delivery companies ---------- */

function readCompany(form: FormData) {
  const name = text(form, "name").slice(0, 80);
  if (!name) return { error: "Enter the company's name." };
  const rate = text(form, "rate") === "" ? "0" : amount(form, "rate");
  if (rate === null) return { error: "The delivery charge must be a number." };
  const openedFee = text(form, "openedFee") === "" ? "10" : amount(form, "openedFee");
  if (openedFee === null) return { error: "The opened-parcel charge must be a number." };
  return { name, rate, openedFee };
}

export async function addCompany(_state: ActionState, form: FormData): Promise<ActionState> {
  const me = await requireOwner();
  const values = readCompany(form);
  if ("error" in values) return { error: values.error };
  // Two companies of one name can't be told apart on an order. One that was
  // taken off the list earlier comes back as it was, with its orders.
  const [same] = await db
    .select({ id: deliveryCompanies.id, active: deliveryCompanies.active })
    .from(deliveryCompanies)
    .where(sql`lower(${deliveryCompanies.name}) = lower(${values.name})`)
    .orderBy(sql`${deliveryCompanies.active} desc`)
    .limit(1);
  if (same?.active) return { error: `${values.name} is already on the list.` };
  if (same) {
    await db.update(deliveryCompanies).set({ ...values, active: true }).where(eq(deliveryCompanies.id, same.id));
  } else {
    await db.insert(deliveryCompanies).values(values);
  }
  await audit(me, {
    area: "settings",
    action: "company.added",
    subject: values.name,
    summary: `Added the delivery company: delivery charge ${values.rate}, opened-parcel charge ${values.openedFee}`,
  });
  pagesChanged();
  return { ok: "Added." };
}

export async function updateCompany(
  companyId: string,
  _state: ActionState,
  form: FormData,
): Promise<ActionState> {
  const me = await requireOwner();
  if (!isUuid(companyId)) return { error: "That company no longer exists." };
  const values = readCompany(form);
  if ("error" in values) return { error: values.error };
  const [same] = await db
    .select({ id: deliveryCompanies.id })
    .from(deliveryCompanies)
    .where(
      and(
        ne(deliveryCompanies.id, companyId),
        eq(deliveryCompanies.active, true),
        sql`lower(${deliveryCompanies.name}) = lower(${values.name})`,
      ),
    )
    .limit(1);
  if (same) return { error: `Another company on the list is already called ${values.name}.` };
  await db.update(deliveryCompanies).set(values).where(eq(deliveryCompanies.id, companyId));
  await audit(me, {
    area: "settings",
    action: "company.edited",
    subject: values.name,
    summary: `Changed the delivery company: delivery charge ${values.rate}, opened-parcel charge ${values.openedFee}`,
  });
  pagesChanged();
  return { ok: "Saved." };
}

// A company that orders already went out with is kept for those orders and
// only taken off the list to choose from; an unused one is deleted.
export async function removeCompany(companyId: string): Promise<ActionState> {
  const me = await requireOwner();
  if (!isUuid(companyId)) return { error: "That company no longer exists." };
  const [withOrders] = await db
    .select({ id: orders.id })
    .from(orders)
    .where(eq(orders.deliveryCompanyId, companyId))
    .limit(1);
  // (Its statements are kept as well.)
  const [withStatements] = await db
    .select({ id: deliveryReceipts.id })
    .from(deliveryReceipts)
    .where(eq(deliveryReceipts.companyId, companyId))
    .limit(1);
  const used = withOrders ?? withStatements;
  if (used) {
    await db
      .update(deliveryCompanies)
      .set({ active: false })
      .where(eq(deliveryCompanies.id, companyId));
  } else {
    await db.delete(deliveryCompanies).where(eq(deliveryCompanies.id, companyId));
  }
  await audit(me, {
    area: "settings",
    action: "company.removed",
    subject: "Delivery company",
    summary: used ? "Took a delivery company off the list (its orders and statements keep its name)" : "Deleted a delivery company",
  });
  pagesChanged();
  return null;
}
