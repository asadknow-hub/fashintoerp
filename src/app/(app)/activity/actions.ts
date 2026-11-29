"use server";

import type { ActionState } from "@/components/action-form";
import { db } from "@/db";
import { errorLog } from "@/db/schema";
import { audit } from "@/lib/audit";
import { requireUser } from "@/lib/auth";
import { pagesChanged } from "@/lib/changed";

// Empties the Problems list once its lines have been looked at. Only the
// System Admin sees that list; that it was cleared is itself recorded.
export async function clearProblems(): Promise<ActionState> {
  const me = await requireUser();
  if (me.role !== "admin") return { error: "Only the System Admin can do this." };
  const gone = await db.delete(errorLog).returning({ id: errorLog.id });
  if (gone.length > 0) {
    await audit(me, {
      area: "settings",
      action: "problems.cleared",
      subject: "Problems list",
      summary: `Cleared the Problems list (${gone.length} ${gone.length === 1 ? "line" : "lines"})`,
    });
  }
  pagesChanged();
  return { ok: "Cleared." };
}
