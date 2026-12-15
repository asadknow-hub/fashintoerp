import { and, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { deliveryCompanies, deliveryReceiptLines, deliveryReceipts } from "@/db/schema";
import { audit } from "@/lib/audit";
import { getUser } from "@/lib/auth";
import { formatMoney, isUuid } from "@/lib/format";
import { awbFormatOf } from "@/lib/awb";
import { orderFor, ordersByRef } from "@/lib/receipts";
import { looksLikeXlsx, readRideNow } from "@/lib/ridenow";
import { readTurboDash } from "@/lib/turbodash";

// (The hosting takes no request over 4.5 MB: a bigger limit here would
// never be reached, and the file would be turned away without a word.)
const MAX_BYTES = 4 * 1024 * 1024;
const refuse = (error: string, status = 400) => Response.json({ error }, { status });

// Takes the statement a delivery company sent (Turbo Dash's PDF, or
// RideNow's Excel sheet), reads it, and keeps it as a receipt "to check":
// nothing about any order changes until someone accepts it on its page.
// Owners and the System Admin only.
export async function POST(request: Request) {
  const user = await getUser();
  if (!user) return refuse("Please sign in again.", 401);
  if (user.role === "staff") return refuse("Only an Owner or the System Admin can do this.", 403);

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return refuse("No file was sent.");
  }
  const file = form.get("file");
  const companyId = String(form.get("companyId") ?? "");
  if (!(file instanceof File) || file.size === 0) return refuse("Choose the statement first.");
  if (file.size > MAX_BYTES) return refuse("That file is too big to be a statement (over 4 MB).");
  if (!isUuid(companyId)) return refuse("Choose the delivery company.");
  const [company] = await db
    .select({ id: deliveryCompanies.id, name: deliveryCompanies.name })
    .from(deliveryCompanies)
    .where(eq(deliveryCompanies.id, companyId));
  if (!company) return refuse("That delivery company no longer exists.");

  // Whose statement it is shows in the file itself: RideNow sends an Excel
  // sheet, Turbo Dash a PDF. It has to be the company that was chosen, or
  // its lines would be settled under the wrong name.
  const bytes = new Uint8Array(await file.arrayBuffer());
  const fromRideNow = looksLikeXlsx(bytes);
  const forRideNow = awbFormatOf(company.name) === "ridenow";
  if (fromRideNow && !forRideNow) {
    return refuse(`This is an Excel sheet, as RideNow sends it, but "${company.name}" is chosen. Choose RideNow under "From".`);
  }
  if (!fromRideNow && forRideNow) {
    return refuse("RideNow's statement is an Excel sheet (.xlsx). Upload that file, or choose the company this file is from.");
  }
  const statement = fromRideNow ? readRideNow(bytes) : await readTurboDash(bytes);
  if ("error" in statement) return refuse(statement.error);

  const [already] = await db
    .select({ id: deliveryReceipts.id })
    .from(deliveryReceipts)
    .where(
      and(
        eq(deliveryReceipts.companyId, company.id),
        sql`upper(${deliveryReceipts.invoiceNo}) = ${statement.invoiceNo}`,
      ),
    );
  if (already) {
    return Response.json(
      { error: `Statement ${statement.invoiceNo} was already uploaded.`, id: already.id },
      { status: 409 },
    );
  }

  // Each line is tied to its order by the FO number, where there is one.
  const found = await ordersByRef(
    db,
    statement.lines.map((line) => line.ref),
  );
  const id = await db.transaction(async (tx) => {
    const [receipt] = await tx
      .insert(deliveryReceipts)
      .values({
        companyId: company.id,
        invoiceNo: statement.invoiceNo,
        invoiceDate: statement.invoiceDate,
        periodFrom: statement.periodFrom,
        periodTo: statement.periodTo,
        statedTotal: statement.statedTotal.toFixed(2),
        fileName: file.name.slice(0, 200),
        uploadedBy: user.id,
        uploadedByName: user.name,
      })
      .returning({ id: deliveryReceipts.id });
    await tx.insert(deliveryReceiptLines).values(
      statement.lines.map((line) => ({
        receiptId: receipt.id,
        sr: line.sr,
        ref: line.ref,
        tracking: line.tracking || null,
        day: line.day,
        consignee: line.consignee || null,
        phone: line.phone || null,
        status: line.status,
        cod: line.cod.toFixed(2),
        prepaid: line.prepaid.toFixed(2),
        charges: line.charges.toFixed(2),
        toSettle: line.toSettle.toFixed(2),
        orderId: orderFor(found, line.ref)?.id ?? null,
      })),
    );
    return receipt.id;
  });
  await audit(user, {
    area: "money",
    action: "money.receipt_uploaded",
    subject: `Delivery receipt ${statement.invoiceNo}`,
    summary: `Uploaded a ${company.name} statement: ${statement.lines.length} shipments, net ${formatMoney(statement.statedTotal)}`,
  });
  return Response.json({ id });
}
