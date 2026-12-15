import { asc, eq } from "drizzle-orm";
import { db } from "@/db";
import { deliveryCompanies } from "@/db/schema";
import { getDesk } from "@/lib/auth";
import { type Act, guessCompany, updateFromFile } from "@/lib/delivery-status";
import { isUuid } from "@/lib/format";
import { updatesFromFile } from "@/lib/roles";
import { getPrefs } from "@/lib/settings";
import { readSnapshot } from "@/lib/snapshot";

// (The hosting takes no request over 4.5 MB: a bigger limit here would
// never be reached, and the file would be turned away without a word.)
const MAX_BYTES = 4 * 1024 * 1024;
// A file that can't be used is an answer about the file, not a failure of
// the request: it is said in the answer itself.
const refuse = (error: string, status = 200, more: object = {}) =>
  Response.json({ error, ...more }, { status });

// "Update from File", on the order board and the Delivery Status page:
// takes the delivery company's own export (Turbo Dash: Excel, RideNow: CSV)
// and answers with what it would do to the orders; sent again
// with `apply`, it does it. Sent with `fix`, `ignore` or `unignore`, one
// button of the pop-up is carried out on one line, and the answer is how
// things stand after it. The file is not kept. Owners, the System Admin
// and the Logistics Manager only.
export async function POST(request: Request) {
  const user = await getDesk();
  if (!user) return refuse("Please sign in again.", 401);
  if (!updatesFromFile(user.role)) {
    return refuse("Only an Owner, the System Admin or the Logistics Manager can do this.", 403);
  }
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return refuse("No file was sent.");
  }
  const file = form.get("file");
  if (!(file instanceof File) || file.size === 0) return refuse("Choose the file first.");
  if (file.size > MAX_BYTES) return refuse("That file is too big to be the delivery company's export (over 4 MB).");
  const shipments = readSnapshot(new Uint8Array(await file.arrayBuffer()));
  if ("error" in shipments) return refuse(shipments.error);

  // Whose file it is: the company that was picked, the only one there is,
  // or the one its tracking numbers point to.
  const companies = await db
    .select({ id: deliveryCompanies.id, name: deliveryCompanies.name })
    .from(deliveryCompanies)
    .where(eq(deliveryCompanies.active, true))
    .orderBy(asc(deliveryCompanies.name));
  const asked = String(form.get("companyId") ?? "");
  const looksLike = guessCompany(shipments, companies);
  const company = isUuid(asked) ? { id: asked } : companies.length === 1 ? companies[0] : looksLike;
  if (!company) {
    return refuse(
      companies.length === 0
        ? "Add the delivery company in Settings first."
        : "Choose the delivery company this file is from.",
      200,
      { chooseCompany: true },
    );
  }
  // One button of the pop-up, on one of its lines.
  const said = (field: string) => String(form.get(field) ?? "").slice(0, 300);
  const act: Act | undefined = isUuid(said("fix"))
    ? { type: "fix", orderId: said("fix"), to: said("to") }
    : said("ignore")
      ? { type: "ignore", key: said("ignore") }
      : said("unignore")
        ? { type: "unignore", key: said("unignore") }
        : undefined;
  const { timezone } = await getPrefs();
  const plan = await updateFromFile(shipments, {
    companyId: company.id,
    fileName: file.name || "Excel file",
    timezone,
    user: { id: user.id, name: user.name, role: user.role },
    apply: !act && form.get("apply") === "1",
    stamp: said("stamp") || undefined,
    act,
  });
  if ("error" in plan) return refuse(plan.error);
  // A file whose tracking numbers are plainly another company's.
  const warning =
    looksLike && looksLike.id !== company.id
      ? `The tracking numbers in this file look like ${looksLike.name}'s, but ${plan.company} is chosen. Check the delivery company before you update the orders.`
      : undefined;
  return Response.json({ ...plan, companyId: company.id, warning }, { headers: { "Cache-Control": "no-store" } });
}
