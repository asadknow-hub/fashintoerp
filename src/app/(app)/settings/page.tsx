import { asc, eq, sql } from "drizzle-orm";
import { IntentLink as Link } from "@/components/intent-link";
import { ActionForm } from "@/components/action-form";
import { Field, PageHeader } from "@/components/ui";
import { db } from "@/db";
import { deliveryCompanies, users } from "@/db/schema";
import { requireUser } from "@/lib/auth";
import { CURRENCY, formatDateTime } from "@/lib/format";
import { getSettings } from "@/lib/settings";
import { changePassword, createRecoveryCode, updateBusiness } from "./actions";
import { Companies } from "./companies";
import { Fresh } from "@/components/fresh";
import { builtAt, heldPage } from "@/lib/page-life";
import { InstallApp } from "@/components/install-app";
import { FreshOnVisit } from "@/components/fresh-on-visit";

export default async function SettingsPage() {
  "use cache: private";
  heldPage();
  const user = await requireUser();
  const owner = user.role !== "staff";
  const [business, companies, [me]] = await Promise.all([
    getSettings(),
    db
      .select({
        id: deliveryCompanies.id,
        name: deliveryCompanies.name,
        rate: deliveryCompanies.rate,
        openedFee: deliveryCompanies.openedFee,
      })
      .from(deliveryCompanies)
      .where(eq(deliveryCompanies.active, true))
      .orderBy(asc(deliveryCompanies.name)),
    db
      .select({ hasCode: sql<boolean>`${users.recoveryHash} is not null` })
      .from(users)
      .where(eq(users.id, user.id)),
  ]);

  return (
    <>
      <Fresh at={builtAt()} />
      <PageHeader title="Settings" />
      {/* Started from what is saved on every visit (nothing typed and left
          unsaved comes back). */}
      <FreshOnVisit>
      {/* On a phone only: how to put the system on the home screen. */}
      <InstallApp />
      {owner && (
        <div className="mb-3 flex flex-wrap gap-2" data-settings-links>
          <Link href="/staff" className="btn-secondary">
            Staff and their logins
          </Link>
          <Link href="/settings/shopify" className="btn-secondary">
            Shopify (online store)
          </Link>
        </div>
      )}
      <div className="grid gap-3 lg:grid-cols-2">
        {owner && (
          <section className="space-y-3">
            <h2 className="text-sm font-bold text-stone-900">
              Business
            </h2>
            <ActionForm
              action={updateBusiness}
              submit="Save"
              className="card space-y-2 p-3"
            >
              <Field label="Business name">
                <input
                  name="businessName"
                  defaultValue={business?.businessName}
                  required
                  className="input"
                />
              </Field>
              <Field label="Currency" hint="The system works in AED only.">
                <input value="AED — UAE Dirham" disabled className="input bg-stone-100" />
              </Field>
              <Field
                label="Time zone"
                hint="Used for the dates and times you see."
              >
                <select
                  name="timezone"
                  defaultValue={business?.timezone}
                  className="input"
                >
                  {Intl.supportedValuesOf("timeZone")
                    .concat("UTC")
                    .map((zone) => (
                      <option key={zone} value={zone}>
                        {zone.replaceAll("_", " ")}
                      </option>
                    ))}
                </select>
              </Field>
            </ActionForm>
          </section>
        )}

        <section className="space-y-3">
          <h2 className="text-sm font-bold text-stone-900">
            Your password
          </h2>
          <ActionForm
            action={changePassword}
            submit="Change password"
            className="card space-y-2 p-3"
          >
            <Field label="Current password">
              <input
                name="current"
                type="password"
                required
                autoComplete="current-password"
                className="input"
              />
            </Field>
            <Field label="New password" hint="At least 8 characters.">
              <input
                name="next"
                type="password"
                required
                minLength={8}
                autoComplete="new-password"
                className="input"
              />
            </Field>
          </ActionForm>
        </section>

        <section className="space-y-3">
          <h2 className="text-sm font-bold text-stone-900">
            If you forget your password
          </h2>
          <ActionForm
            action={createRecoveryCode}
            submit={me?.hasCode ? "Make a new code" : "Create my recovery code"}
            submitClassName={me?.hasCode ? "btn-secondary" : "btn"}
            confirm={
              me?.hasCode
                ? "Your old code will stop working. Make a new one?"
                : undefined
            }
            className="card space-y-2 p-3"
          >
            <p className="text-sm text-stone-600">
              A recovery code lets you set a new password from the sign-in page.
              Write it down and keep it somewhere safe; it works once.
            </p>
            <Field label="Your current password">
              <input
                name="current"
                type="password"
                required
                autoComplete="current-password"
                className="input"
              />
            </Field>
            <p
              className={
                "text-sm font-medium " +
                (me?.hasCode ? "text-emerald-700" : "text-amber-700")
              }
            >
              {me?.hasCode
                ? "You have a recovery code."
                : "You don't have one yet. Without it, a forgotten password can lock you out."}
            </p>
          </ActionForm>
        </section>

        <section className="scroll-mt-20 space-y-3" id="delivery-companies">
          <h2 className="text-sm font-bold text-stone-900">Delivery companies</h2>
          <Companies
            canEdit={owner}
            currency={CURRENCY}
            companies={companies.map((company) => ({
              ...company,
              rate: Number(company.rate),
              openedFee: Number(company.openedFee),
            }))}
          />
          <p className="text-xs text-stone-500">
            The delivery charge is what the company usually bills you for one order. It is asked
            again when an order is marked delivered, since some areas cost more. &quot;Opened&quot;
            is what they bill when a customer opens the parcel and then refuses it.
          </p>
        </section>

        {owner && (
          <section className="space-y-3">
            <h2 className="text-sm font-bold text-stone-900">
              Safety copy of your data
            </h2>
            <div className="card space-y-2 p-3" data-safety-copy>
              <p className="text-sm text-stone-600">
                The system saves a copy of everything (products, stock, orders, customers,
                activity log) by itself once a day, and keeps the last 30 days of them.
              </p>
              <p className="text-sm font-medium" data-auto-copy>
                {business?.lastAutoBackupAt
                  ? `Last automatic copy: ${formatDateTime(business.lastAutoBackupAt, business.timezone)}`
                  : "No automatic copy yet. The first one is saved within a day."}
              </p>
              <p className="text-sm text-stone-600">
                You can also download a copy as one file and keep it somewhere of your own, for
                example in your email or Google Drive. Once a month is a good habit.
              </p>
              <p className="text-sm font-medium">
                {business?.lastBackupAt
                  ? `Last downloaded: ${formatDateTime(business.lastBackupAt, business.timezone)}`
                  : "Never downloaded yet."}
              </p>
              <div className="flex flex-wrap gap-2">
                <form method="post" action="/api/backup">
                  <button type="submit" className="btn">
                    Download backup
                  </button>
                </form>
                {business?.lastAutoBackupAt && (
                  <form method="post" action="/api/backup/latest">
                    <button type="submit" className="btn-secondary">
                      Download the latest automatic copy
                    </button>
                  </form>
                )}
              </div>
            </div>
          </section>
        )}

      </div>
      </FreshOnVisit>
    </>
  );
}
