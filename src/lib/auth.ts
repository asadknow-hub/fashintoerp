import "server-only";
import { createHash, randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { and, eq, sql } from "drizzle-orm";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { cache } from "react";
import { db, readAgain } from "@/db";
import { sessions, users } from "@/db/schema";
import { type DeskRole, homeOf, manages, type OfficeRole } from "@/lib/roles";

const scryptAsync = promisify(scrypt) as (
  password: string,
  salt: Buffer,
  keylen: number,
) => Promise<Buffer>;

const COOKIE = "session";
const SESSION_DAYS = 30;

export type CurrentUser = {
  id: string;
  name: string;
  email: string;
  role: OfficeRole;
  // Staff who are called "Customer Support" (it changes nothing they may do).
  support: boolean;
};
// Someone of the office, or the Logistics Manager.
export type DeskUser = { id: string; name: string; email: string; role: DeskRole; support: boolean };
// A private delivery rider who is signed in.
export type CurrentRider = { id: string; name: string; email: string; role: "rider"; support: boolean };

export async function hashPassword(password: string) {
  const salt = randomBytes(16);
  const hash = await scryptAsync(password, salt, 64);
  return ["scrypt", salt.toString("hex"), hash.toString("hex")].join("$");
}

export async function verifyPassword(password: string, stored: string) {
  const [scheme, saltHex, hashHex] = stored.split("$");
  if (scheme !== "scrypt" || !saltHex || !hashHex) return false;
  const expected = Buffer.from(hashHex, "hex");
  const actual = await scryptAsync(
    password,
    Buffer.from(saltHex, "hex"),
    expected.length,
  );
  return timingSafeEqual(actual, expected);
}

const hashToken = (token: string) =>
  createHash("sha256").update(token).digest("hex");

export async function createSession(userId: string) {
  const token = randomBytes(32).toString("hex");
  const expiresAt = new Date(Date.now() + SESSION_DAYS * 24 * 60 * 60 * 1000);
  await db
    .insert(sessions)
    .values({ tokenHash: hashToken(token), userId, expiresAt });
  await db.delete(sessions).where(sql`${sessions.expiresAt} < now()`);
  (await cookies()).set(COOKIE, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    expires: expiresAt,
  });
}

export async function destroySession() {
  const store = await cookies();
  const token = store.get(COOKIE)?.value;
  if (token) {
    await db.delete(sessions).where(eq(sessions.tokenHash, hashToken(token)));
  }
  store.delete(COOKIE);
}

// After a password change: every other device is signed out, this one stays.
export async function endOtherSessions(userId: string) {
  const token = (await cookies()).get(COOKIE)?.value;
  await db
    .delete(sessions)
    .where(
      token
        ? and(eq(sessions.userId, userId), sql`${sessions.tokenHash} <> ${hashToken(token)}`)
        : eq(sessions.userId, userId),
    );
}

// Whoever is signed in, of the office or a rider. Checked once per request.
const signedIn = cache(async () => {
  const token = (await cookies()).get(COOKIE)?.value;
  if (!token) return null;
  // The first thing every page and every save asks: asked again on a new
  // connection if the old one turns out to have been dropped.
  const [row] = await readAgain(() =>
    db
      .select({
        id: users.id,
        name: users.name,
        email: users.email,
        role: users.role,
        support: users.support,
      })
      .from(sessions)
      .innerJoin(users, eq(users.id, sessions.userId))
      .where(
        and(
          eq(sessions.tokenHash, hashToken(token)),
          sql`${sessions.expiresAt} > now()`,
          eq(users.active, true),
        ),
      )
      .limit(1),
  );
  return row ?? null;
});

// The signed-in user of the office, or null.
//
// A rider is never one, and neither is the Logistics Manager: to every
// page, action and file of the system itself they are the same as someone
// who is not signed in. What they may see and do is only what asks for them
// by name, with getRider or getDesk.
export async function getUser(): Promise<CurrentUser | null> {
  const who = await signedIn();
  return who && who.role !== "rider" && who.role !== "logistics" ? { ...who, role: who.role } : null;
}
// The signed-in user of the office or the Logistics Manager, or null. Only
// for what the Logistics Manager works with: the order board and what is
// done from it, the riders, the delivery status.
export async function getDesk(): Promise<DeskUser | null> {
  const who = await signedIn();
  return who && who.role !== "rider" ? { ...who, role: who.role } : null;
}

// The signed-in rider, or null (someone of the office is not one).
export async function getRider(): Promise<CurrentRider | null> {
  const who = await signedIn();
  return who && who.role === "rider" ? { ...who, role: "rider" } : null;
}

// Use at the top of every page and action that needs a signed-in user.
export async function requireUser() {
  const user = await getUser();
  // (A rider or the Logistics Manager is sent to what is theirs.)
  if (!user) {
    const who = await signedIn();
    redirect(who ? homeOf(who.role) : "/login");
  }
  return user;
}
// Use at the top of what the Logistics Manager may also see and do.
export async function requireDesk() {
  const user = await getDesk();
  if (!user) redirect((await getRider()) ? "/rider" : "/login");
  return user;
}

// Use at the top of the rider's own screen and of everything it can do.
export async function requireRider() {
  const rider = await getRider();
  if (!rider) {
    const who = await signedIn();
    redirect(who ? homeOf(who.role) : "/login");
  }
  return rider;
}

// For what only an Owner or the System Admin may do.
export async function requireOwner() {
  const user = await requireUser();
  if (!manages(user.role)) redirect("/");
  return user;
}
