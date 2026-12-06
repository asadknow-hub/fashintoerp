import { asc } from "drizzle-orm";
import { IntentLink as Link } from "@/components/intent-link";
import { Badge, PageHeader } from "@/components/ui";
import { roleName } from "@/lib/roles";
import { db } from "@/db";
import { users } from "@/db/schema";
import { requireOwner } from "@/lib/auth";
import { formatDate, formatMoney } from "@/lib/format";
import { employmentLabel } from "@/lib/salary";
import { ClickableRow } from "@/components/clickable-row";
import { canManage } from "@/lib/roles";
import { getPrefs } from "@/lib/settings";
import { Fresh } from "@/components/fresh";
import { builtAt, heldPage } from "@/lib/page-life";

export default async function StaffPage() {
  "use cache: private";
  heldPage();
  const me = await requireOwner();
  const { timezone, currency } = await getPrefs();
  const staff = await db
    .select({
      id: users.id,
      name: users.name,
      email: users.email,
      role: users.role,
      support: users.support,
      active: users.active,
      salary: users.salary,
      employment: users.employment,
      createdAt: users.createdAt,
    })
    .from(users)
    .orderBy(asc(users.createdAt));

  return (
    <>
      <Fresh at={builtAt()} />
      <PageHeader
        title="Staff"
        subtitle="Everyone who can sign in to this system."
        action={{ href: "/staff/new", label: "Add staff" }}
      />
      <div className="card overflow-x-auto">
        <table className="m-cards w-full">
          <thead className="border-b border-stone-200">
            <tr>
              <th className="th">Name</th>
              <th className="th">Email</th>
              <th className="th">Role</th>
              <th className="th">Access</th>
              <th className="th text-right">Salary</th>
              <th className="th">Added</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-stone-100">
            {staff.map((person) => {
              // Your own account, and the accounts below yours.
              const mine = person.id === me.id || canManage(me.role, person.role);
              const Row = mine ? ClickableRow : "tr";
              return (
              <Row
                key={person.id}
                {...(mine ? { href: `/staff/${person.id}` } : ({} as { href: string }))}
                data-staff-role={person.role}
                data-staff-support={person.support || undefined}
                data-staff-row={person.name}
                className="hover:bg-brand-50/60"
              >
                <td data-main className="td font-medium">
                  {mine ? (
                    <Link href={`/staff/${person.id}`} className="hover:underline">
                      {person.name}
                    </Link>
                  ) : (
                    person.name
                  )}
                  {person.id === me.id && (
                    <span className="ml-2 text-xs font-normal text-stone-500">(you)</span>
                  )}
                </td>
                <td data-label="Email" className="td text-stone-600">{person.email}</td>
                <td data-label="Role" className="td">
                  <Badge
                    tone={
                      person.role === "admin"
                        ? "purple"
                        : person.role === "owner"
                          ? "blue"
                          : person.role === "rider"
                            ? "amber"
                            : person.role === "logistics"
                              ? "green"
                            : "gray"
                    }
                  >
                    {roleName(person.role, person.support)}
                  </Badge>
                </td>
                <td data-label="Access" className="td">
                  <span className="flex flex-wrap gap-1">
                    <Badge tone={person.active ? "green" : "red"}>
                      {person.active ? "Can sign in" : "Access off"}
                    </Badge>
                    {person.employment !== "active" && (
                      <Badge tone={person.employment === "on_leave" ? "amber" : "gray"}>
                        {employmentLabel[person.employment]}
                      </Badge>
                    )}
                  </span>
                </td>
                <td data-label="Salary" className="td text-right whitespace-nowrap tabular-nums">
                  {mine && person.salary !== null ? formatMoney(person.salary, currency) : "—"}
                </td>
                <td data-label="Added" className="td whitespace-nowrap text-stone-600">
                  {formatDate(person.createdAt, timezone)}
                </td>
              </Row>
              );
            })}
          </tbody>
        </table>
      </div>
    </>
  );
}
