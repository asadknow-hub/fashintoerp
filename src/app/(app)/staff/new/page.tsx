import { IntentLink as Link } from "@/components/intent-link";
import { ActionForm } from "@/components/action-form";
import { FreshOnVisit } from "@/components/fresh-on-visit";
import { PageHeader } from "@/components/ui";
import { requireOwner } from "@/lib/auth";
import { getPrefs } from "@/lib/settings";
import { createStaff } from "../actions";
import { StaffFields } from "../staff-fields";
import { Fresh } from "@/components/fresh";
import { builtAt, heldPage } from "@/lib/page-life";

export default async function NewStaffPage() {
  "use cache: private";
  heldPage();
  const [me, { currency }] = await Promise.all([requireOwner(), getPrefs()]);
  return (
    <div className="max-w-2xl">
      <Fresh at={builtAt()} />
      <PageHeader title="Add staff" />
      <FreshOnVisit>
        <ActionForm action={createStaff} submit="Add staff" className="card space-y-3 p-3">
          <StaffFields mine={me.role} currency={currency} />
        </ActionForm>
      </FreshOnVisit>
      <Link href="/staff" className="mt-4 inline-block text-sm text-stone-600 hover:underline">
        ← Back to staff
      </Link>
    </div>
  );
}
