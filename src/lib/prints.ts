import "server-only";
import { asc, eq } from "drizzle-orm";
import { db } from "@/db";
import { prints } from "@/db/schema";

// The prints a customer can choose from now, in the order they are shown.
export function offeredPrints() {
  return db
    .select({ name: prints.name, url: prints.url })
    .from(prints)
    .where(eq(prints.active, true))
    .orderBy(asc(prints.position), asc(prints.createdAt));
}
