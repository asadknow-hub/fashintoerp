import { audit } from "@/lib/audit";
import { getUser } from "@/lib/auth";
import { latestCopy } from "@/lib/backup";

// Lets an Owner or the System Admin download the newest safety copy the
// system saved by itself. A POST, like the download by hand, so nothing can
// trigger it by merely being opened.
export async function POST() {
  const user = await getUser();
  if (!user) return new Response("Please sign in.", { status: 401 });
  if (user.role === "staff") return new Response("Only an Owner or the System Admin can do this.", { status: 403 });

  let copy: Awaited<ReturnType<typeof latestCopy>>;
  try {
    copy = await latestCopy();
  } catch (err) {
    console.error("Could not open the automatic safety copy", err);
    return new Response("The automatic copy could not be opened. Use “Download backup” instead.", { status: 500 });
  }
  if (!copy) return new Response("No automatic copy has been saved yet. It is saved once a day.", { status: 404 });

  await audit(user, {
    area: "settings",
    action: "settings.backup",
    subject: "Safety copy",
    summary: "Downloaded the latest automatic safety copy",
  });
  return new Response(new Uint8Array(copy.text), {
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Disposition": `attachment; filename="erp-backup-automatic-${copy.takenAt.toISOString().slice(0, 10)}.json"`,
      "Cache-Control": "no-store",
    },
  });
}
