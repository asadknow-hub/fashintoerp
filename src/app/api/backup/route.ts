import { eq } from "drizzle-orm";
import { db } from "@/db";
import { settings } from "@/db/schema";
import { audit } from "@/lib/audit";
import { getUser } from "@/lib/auth";
import { copyHead, readEverything } from "@/lib/backup";

// Lets an Owner or the System Admin download a safety copy of everything in
// the database as one file. Passwords and sign-in sessions are left out on
// purpose. It is a POST (a button, not a link) so nothing can trigger it by
// merely being opened.
export async function POST() {
  const user = await getUser();
  if (!user) return new Response("Please sign in.", { status: 401 });
  if (user.role === "staff") return new Response("Only an Owner or the System Admin can do this.", { status: 403 });

  const tables = await readEverything();

  // Only now that the copy exists is it noted as taken.
  const takenAt = new Date();
  await db.update(settings).set({ lastBackupAt: takenAt }).where(eq(settings.id, 1));
  await audit(user, {
    area: "settings",
    action: "settings.backup",
    subject: "Safety copy",
    summary: "Downloaded a safety copy of all the data",
  });

  // Written out one table at a time, so a big database is never one huge
  // piece of text in memory.
  const names = Object.keys(tables) as (keyof typeof tables)[];
  const head = copyHead(takenAt, user.email);
  const encoder = new TextEncoder();
  let next = -1;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (next === -1) {
        controller.enqueue(encoder.encode(head.slice(0, -1) + ',"tables":{'));
      } else if (next < names.length) {
        const name = names[next];
        controller.enqueue(
          encoder.encode((next ? "," : "") + JSON.stringify(name) + ":" + JSON.stringify(tables[name])),
        );
      } else {
        controller.enqueue(encoder.encode("}}"));
        controller.close();
      }
      next++;
    },
  });

  return new Response(body, {
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Disposition": `attachment; filename="erp-backup-${takenAt.toISOString().slice(0, 10)}.json"`,
      "Cache-Control": "no-store",
    },
  });
}
