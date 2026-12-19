import { and, asc, eq, ne, sql } from "drizzle-orm";
import { db } from "@/db";
import { users } from "@/db/schema";
import { after } from "next/server";
import { getDesk } from "@/lib/auth";
import { manages } from "@/lib/roles";
import { copyIfDue } from "@/lib/backup";
import { shopifyIfDue } from "@/lib/shopify/sync";

// Someone whose screen checked in within this long is "online". A screen
// that is looked at checks in every three minutes, one in the background
// every six; the browser slows a background tab down a little more, so the
// window leaves room for that.
const ONLINE_SECONDS = 480;

// Every open screen calls this now and then to say "still here". An Owner or
// the System Admin gets back who is online, and when everyone else was last
// seen; staff only check in.
export async function POST() {
  const user = await getDesk();
  if (!user) return new Response("Please sign in.", { status: 401 });
  await db.update(users).set({ lastSeenAt: sql`now()` }).where(eq(users.id, user.id));
  // Once a day, the first screen that checks in also has the system save
  // its safety copy, after this answer has gone out.
  after(copyIfDue);
  // And the online store's sync, when it is set up (see lib/shopify/sync).
  after(() => shopifyIfDue());
  if (!manages(user.role)) return Response.json({ people: [] }, noStore);

  const people = await db
    .select({
      id: users.id,
      name: users.name,
      role: users.role,
      support: users.support,
      // How long ago, in seconds, worked out by the database so the answer
      // does not depend on the clock of the person's computer.
      ago: sql<number | null>`extract(epoch from (now() - ${users.lastSeenAt}))::int`,
    })
    .from(users)
    // (The people of the office: a rider works outside it.)
    .where(and(eq(users.active, true), ne(users.role, "rider")))
    .orderBy(asc(users.name));
  return Response.json(
    {
      people: people.map((person) => ({
        ...person,
        me: person.id === user.id,
        online: person.id === user.id || (person.ago !== null && person.ago <= ONLINE_SECONDS),
      })),
    },
    noStore,
  );
}

const noStore = { headers: { "Cache-Control": "no-store" } };
