"use server";

import { and, asc, eq, inArray, sql } from "drizzle-orm";
import type { ActionState } from "@/components/action-form";
import { db } from "@/db";
import { deliveryCompanies, orders } from "@/db/schema";
import { audit } from "@/lib/audit";
import { requireDesk } from "@/lib/auth";
import {
  type AwbFormat,
  type AwbOrder,
  type BookedOrder,
  awbFile,
  awbFormatOf,
  bookedOrders,
  newOrders,
  pendingAwb,
} from "@/lib/awb";
import { pagesChanged } from "@/lib/changed";
import { formatDateTime, isUuid } from "@/lib/format";
import { getPrefs } from "@/lib/settings";

// "Export for AWB" on the Order Board, in two steps:
//   1. The New orders are written into the delivery company's own file (an
//      Excel sheet, or RideNow's CSV) and downloaded. From then on those
//      orders are "exported": still New, and waiting to be confirmed.
//   2. The file is uploaded in the delivery company's system. Back here,
//      the orders that made it are confirmed and move to the board's
//      "Assigned to Delivery Companies"; any that were left out go back to
//      plain New, and are in the next export.
// One export at a time: the next can be made once this one is confirmed or
// called off.

type Listed = Pick<AwbOrder, "id" | "name" | "customer" | "city" | "area" | "cod" | "items" | "held" | "problems">;
const listed = (order: AwbOrder): Listed => ({
  id: order.id,
  name: order.name,
  customer: order.customer,
  city: order.city,
  area: order.area,
  cod: order.cod,
  items: order.items,
  held: order.held,
  problems: order.problems,
});

export type AwbState = {
  // The delivery companies, each with the file its system takes.
  companies: { id: string; name: string; format: AwbFormat }[];
  // New orders not exported yet.
  fresh: Listed[];
  // The export that waits to be confirmed, if there is one.
  waiting: {
    at: string;
    by: string | null;
    companyId: string | null;
    company: string | null;
    format: AwbFormat;
    orders: Listed[];
  } | null;
  // Already given out, not picked up yet: with our riders, and with the
  // delivery companies. Only shown.
  riders: BookedOrder[];
  assigned: BookedOrder[];
};

export async function awbState(): Promise<AwbState> {
  await requireDesk();
  const { timezone } = await getPrefs();
  const [all, booked, companies] = await Promise.all([
    newOrders(db),
    bookedOrders(db),
    db
      .select({ id: deliveryCompanies.id, name: deliveryCompanies.name, active: deliveryCompanies.active })
      .from(deliveryCompanies)
      // The company used the longest comes first: it is the one chosen to
      // start with.
      .orderBy(asc(deliveryCompanies.createdAt), asc(deliveryCompanies.name)),
  ]);
  const exported = all.filter((order) => order.exportedAt !== null);
  const last = exported.reduce<AwbOrder | null>(
    (latest, order) => (!latest || order.exportedAt! > latest.exportedAt! ? order : latest),
    null,
  );
  const lastCompany = last ? (companies.find((company) => company.id === last.companyId)?.name ?? null) : null;
  return {
    companies: companies
      .filter((company) => company.active)
      .map(({ id, name }) => ({ id, name, format: awbFormatOf(name) })),
    fresh: all.filter((order) => order.exportedAt === null).map(listed),
    waiting: last
      ? {
          at: formatDateTime(last.exportedAt!, timezone),
          by: last.exportedBy,
          companyId: last.companyId,
          company: lastCompany,
          format: awbFormatOf(lastCompany),
          orders: exported.map(listed),
        }
      : null,
    riders: booked.filter((order) => order.rider),
    assigned: booked.filter((order) => !order.rider),
  };
}

const fileName = (count: number, format: AwbFormat) =>
  `AWB-${format === "ridenow" ? "RideNow-" : ""}${new Date().toISOString().slice(0, 10)}-${count}-${count === 1 ? "order" : "orders"}.${format === "ridenow" ? "csv" : "xlsx"}`;

// Step 1: writes the chosen New orders into the company's file and marks
// them as exported. The file comes back as text (base64) for the browser to save.
export async function exportAwb(
  orderIds: string[],
  companyId: string,
): Promise<{ error: string } | { file: string; name: string; count: number }> {
  const user = await requireDesk();
  const ids = Array.isArray(orderIds) ? [...new Set(orderIds.map(String).filter(isUuid))].slice(0, 2000) : [];
  if (ids.length === 0) return { error: "Tick at least one order." };
  if (!isUuid(String(companyId))) return { error: "Choose the delivery company." };
  let made: { bytes: Buffer; names: string[]; company: string; format: AwbFormat } | { error: string };
  try {
    made = await db.transaction(async (tx) => {
      const [company] = await tx
        .select({ id: deliveryCompanies.id, name: deliveryCompanies.name })
        .from(deliveryCompanies)
        .where(eq(deliveryCompanies.id, companyId));
      if (!company) return { error: "That delivery company no longer exists." };
      // One export at a time, also when two people press at the same moment:
      // the second waits here, and then finds the first one's export waiting.
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext('awb-export'))`);
      const [open] = await tx.select({ id: orders.id }).from(orders).where(pendingAwb).limit(1);
      if (open) {
        return { error: "The last export is still waiting to be confirmed. Confirm it, or call it off, first." };
      }
      const chosen = await newOrders(tx, { ids, lock: true });
      if (chosen.length !== ids.length) {
        return { error: "Some of these orders are no longer New. Look at the list again." };
      }
      const format = awbFormatOf(company.name);
      const wrong = chosen.find((order) => order.problems[format]);
      if (wrong) return { error: `Order ${wrong.name} can't be exported. ${wrong.problems[format]}` };
      await tx
        .update(orders)
        .set({ awbExportedAt: sql`now()`, awbExportedByName: user.name, awbCompanyId: company.id })
        .where(
          inArray(
            orders.id,
            chosen.map((order) => order.id),
          ),
        );
      return {
        bytes: awbFile(chosen, format),
        names: chosen.map((order) => order.name),
        company: company.name,
        format,
      };
    });
  } catch (err) {
    console.error("Export for AWB failed", err);
    return { error: "The file could not be made. Nothing was changed; try again." };
  }
  if ("error" in made) return made;
  await audit(user, {
    area: "orders",
    action: "orders.awb_exported",
    subject: "Export for AWB",
    summary: `Exported ${made.names.length} new ${made.names.length === 1 ? "order" : "orders"} for ${made.company}'s system: ${made.names.join(", ")}`.slice(0, 1000),
  });
  pagesChanged();
  return {
    file: made.bytes.toString("base64"),
    name: fileName(made.names.length, made.format),
    count: made.names.length,
  };
}

// The same file once more, for the export that waits to be confirmed.
export async function awbFileAgain(): Promise<{ error: string } | { file: string; name: string; count: number }> {
  await requireDesk();
  const waiting = (await newOrders(db)).filter((order) => order.exportedAt !== null);
  if (waiting.length === 0) return { error: "There is no export waiting to be confirmed." };
  // The file of the company it was exported for.
  const companyId = waiting.find((order) => order.companyId)?.companyId;
  const [company] = companyId
    ? await db.select({ name: deliveryCompanies.name }).from(deliveryCompanies).where(eq(deliveryCompanies.id, companyId))
    : [];
  const format = awbFormatOf(company?.name);
  return {
    file: awbFile(waiting, format).toString("base64"),
    name: fileName(waiting.length, format),
    count: waiting.length,
  };
}

// Step 2: the orders that made it into the delivery company's system move
// to "Assigned to Delivery Companies"; the rest of the export goes back to
// New.
export async function confirmAwb(uploadedIds: string[], companyId: string): Promise<ActionState> {
  const user = await requireDesk();
  const uploaded = new Set(Array.isArray(uploadedIds) ? uploadedIds.map(String).filter(isUuid) : []);
  if (!isUuid(String(companyId))) return { error: "Choose the delivery company." };
  let done: { company: string; made: { id: string; name: string }[]; left: string[] } | { error: string };
  try {
    done = await db.transaction(async (tx) => {
      const [company] = await tx
        .select({ id: deliveryCompanies.id, name: deliveryCompanies.name })
        .from(deliveryCompanies)
        .where(eq(deliveryCompanies.id, companyId));
      if (!company) return { error: "That delivery company no longer exists." };
      const waiting = (await newOrders(tx, { lock: true })).filter((order) => order.exportedAt !== null);
      if (waiting.length === 0) return { error: "There is no export waiting to be confirmed." };
      const made = waiting.filter((order) => uploaded.has(order.id));
      const left = waiting.filter((order) => !uploaded.has(order.id));
      if (made.length > 0) {
        await tx
          .update(orders)
          .set({
            status: "confirmed",
            portalAt: sql`coalesce(${orders.portalAt}, now())`,
            deliveryCompanyId: company.id,
            awbExportedAt: null,
            awbExportedByName: null,
            awbCompanyId: null,
          })
          .where(
            and(
              eq(orders.status, "new"),
              inArray(
                orders.id,
                made.map((order) => order.id),
              ),
            ),
          );
      }
      if (left.length > 0) {
        await tx
          .update(orders)
          .set({ awbExportedAt: null, awbExportedByName: null, awbCompanyId: null })
          .where(
            inArray(
              orders.id,
              left.map((order) => order.id),
            ),
          );
      }
      return {
        company: company.name,
        made: made.map((order) => ({ id: order.id, name: order.name })),
        left: left.map((order) => order.name),
      };
    });
  } catch (err) {
    console.error("Confirming the AWB export failed", err);
    return { error: "Not saved. Nothing was changed; try again." };
  }
  if ("error" in done) return done;
  // Each order's own history says how it got there.
  for (const order of done.made) {
    await audit(user, {
      area: "orders",
      action: "order.portal",
      subject: `Order ${order.name}`,
      summary: `Created in the delivery portal (${done.company}), confirmed after the AWB upload`,
      orderId: order.id,
    });
  }
  await audit(user, {
    area: "orders",
    action: "orders.awb_confirmed",
    subject: "Export for AWB",
    summary: (
      `Confirmed ${done.made.length} ${done.made.length === 1 ? "order" : "orders"} as created in ${done.company}'s system` +
      (done.left.length ? `; left out, back to New: ${done.left.join(", ")}` : "")
    ).slice(0, 1000),
  });
  pagesChanged();
  return {
    ok:
      `${done.made.length} ${done.made.length === 1 ? "order is" : "orders are"} now in Assigned to Delivery Companies.` +
      (done.left.length
        ? ` ${done.left.length} left out ${done.left.length === 1 ? "is" : "are"} back in New, for the next export.`
        : ""),
  };
}

// The export is called off: nothing was uploaded. Its orders are plain New
// again.
export async function cancelAwb(): Promise<ActionState> {
  const user = await requireDesk();
  const cleared = await db
    .update(orders)
    .set({ awbExportedAt: null, awbExportedByName: null, awbCompanyId: null })
    .where(pendingAwb)
    .returning({ id: orders.id });
  if (cleared.length > 0) {
    await audit(user, {
      area: "orders",
      action: "orders.awb_cancelled",
      subject: "Export for AWB",
      summary: `Called off the export of ${cleared.length} ${cleared.length === 1 ? "order" : "orders"}: nothing was uploaded`,
    });
  }
  pagesChanged();
  return { ok: "The export was called off. The orders are New again." };
}
