import { getDesk } from "@/lib/auth";
import { compareSnapshot, readSnapshot } from "@/lib/snapshot";

const MAX_BYTES = 8 * 1024 * 1024;
// A file that can't be used is an answer about the file, not a failure of
// the request: it is said in the answer itself.
const refuse = (error: string, status = 200) => Response.json({ error }, { status });

// "Compare Snapshot": takes the delivery company's Excel export and answers
// with how it reads next to the orders. The file is not kept.
export async function POST(request: Request) {
  const user = await getDesk();
  if (!user) return refuse("Please sign in again.", 401);
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return refuse("No file was sent.");
  }
  const file = form.get("file");
  if (!(file instanceof File) || file.size === 0) return refuse("Choose the Excel file first.");
  if (file.size > MAX_BYTES) return refuse("That file is too big to be a snapshot.");
  const shipments = readSnapshot(new Uint8Array(await file.arrayBuffer()));
  if ("error" in shipments) return refuse(shipments.error);
  return Response.json(await compareSnapshot(shipments), { headers: { "Cache-Control": "no-store" } });
}
