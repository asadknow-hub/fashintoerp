import { eq } from "drizzle-orm";
import { IntentLink as Link } from "@/components/intent-link";
import { notFound } from "next/navigation";
import { ActionForm } from "@/components/action-form";
import { FreshOnVisit } from "@/components/fresh-on-visit";
import { db } from "@/db";
import { users } from "@/db/schema";
import { requireOwner } from "@/lib/auth";
import { isUuid } from "@/lib/format";
import { canManage } from "@/lib/roles";
import { deleteStaff, updateStaff } from "../actions";
import { StaffFields } from "../staff-fields";
import { Fresh } from "@/components/fresh";
import { builtAt, heldPage } from "@/lib/page-life";

export default async function EditStaffPage({ params }: PageProps<"/staff/[id]">) {
  "use cache: private";
  heldPage();
  const me = await requireOwner();
  const { id } = await params;
  if (!isUuid(id)) notFound();

  const [staff] = await db
    .select({
      id: users.id,
      name: users.name,
      email: users.email,
      role: users.role,
      active: users.active,
    })
    .from(users)
    .where(eq(users.id, id));
  if (!staff) notFound();
  const self = staff.id === me.id;
  // An Owner can open their own account and Staff accounts, nobody else's.
  if (!self && !canManage(me.role, staff.role)) notFound();

  return (
    <div className="max-w-2xl space-y-3">
      <Fresh at={builtAt()} />
      <div>
        <Link href="/staff" className="text-sm text-stone-500 hover:underline">
          ← Staff
        </Link>
        <h1 className="mt-1 text-xl font-semibold tracking-tight">{staff.name}</h1>
      </div>

      {/* Started clean on every visit: a password typed here earlier must
          not still be in its box (and be set again) next time. */}
      <FreshOnVisit>
        <ActionForm
          action={updateStaff.bind(null, staff.id)}
          submit="Save changes"
          className="card space-y-3 p-3"
        >
          <StaffFields staff={staff} self={self} mine={me.role} />
        </ActionForm>
      </FreshOnVisit>

      {!self && (
        <ActionForm
          action={deleteStaff.bind(null, staff.id)}
          submit="Delete staff member"
          submitClassName="btn-secondary text-rose-700"
          confirm={`Delete ${staff.name}? This can't be undone.`}
          danger
          className="card space-y-2 p-3"
        >
          <h2 className="text-sm font-bold text-stone-900">Delete</h2>
          <p className="text-sm text-stone-600">
            Removes their login for good. Orders and stock changes they made
            stay, but will no longer show their name. To only stop them signing
            in, untick “Can sign in” above instead.
          </p>
        </ActionForm>
      )}
    </div>
  );
}
