import { ChevronDown, X } from "lucide-react";
import { Fresh } from "@/components/fresh";
import { IntentLink as Link } from "@/components/intent-link";
import { PageHeader } from "@/components/ui";
import { requireOwner } from "@/lib/auth";
import { builtAt, heldPage } from "@/lib/page-life";
import { orderFates } from "@/lib/order-fates";
import { moreOf, reportHref, reportMore, reportPeriods, reportRange } from "@/lib/report-range";
import { getPrefs } from "@/lib/settings";
import { CustomPeriod } from "../orders/order-period";
import { MoneyPart } from "./money-part";
import { NeedsPart } from "./needs-part";
import { OrdersDays } from "./orders-days";
import { OrdersPart } from "./orders-part";
import { OrdersTab } from "./orders-tab";
import { PeopleTab } from "./people-tab";
import { ProductsTab } from "./products-tab";
import { ReturnsTab } from "./returns-tab";
import { StockTab } from "./stock-tab";
import { WhoPart } from "./who-part";

// The one report of the business, on one page and over one stretch of time
// (one of the usual ones, or a day or range of days picked on the calendar):
//   1. the orders, and where each of them went
//   2. who delivered them, company by company and rider by rider
//   3. the money, from sales to what is left
//   4. what needs someone right now
// Under it the details, closed until one is asked for. The other pages are
// for the work itself and do not repeat these figures.
export default async function ReportsPage({ searchParams }: PageProps<"/reports">) {
  "use cache: private";
  heldPage();
  const [, params, { currency, timezone }] = await Promise.all([
    // The money of the business is for Owners and the System Admin.
    requireOwner(),
    searchParams,
    getPrefs(),
  ]);
  const range = reportRange(params, timezone);
  const more = moreOf(params);
  const today = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
  const shared = { range, currency, timezone, today };
  // Only the detail that is open does its sums.
  const detail = async (found: Awaited<ReturnType<typeof orderFates>>) =>
    more === "orders" ? (
      <>
        {await OrdersDays({ ...shared, found })}
        {await OrdersTab(shared)}
      </>
    ) : more === "products" ? (
      <>
        {await ProductsTab(shared)}
        {await StockTab(shared)}
      </>
    ) : more === "people" ? (
      await PeopleTab(shared)
    ) : more === "returns" ? (
      await ReturnsTab(shared)
    ) : null;
  const fates = orderFates(range, timezone);
  const [found, who, money, needs, opened] = await Promise.all([
    fates,
    WhoPart(shared),
    MoneyPart(shared),
    NeedsPart(shared),
    fates.then(detail),
  ]);
  const pill = (on: boolean) =>
    "rounded-full px-3 py-1.5 text-xs font-semibold " +
    (on ? "bg-brand text-white" : "bg-stone-200/70 text-stone-700 hover:bg-stone-200");

  return (
    <>
      <Fresh at={builtAt()} />
      <PageHeader title="Reports" subtitle="Your business in numbers, on one page." />

      {/* The stretch of time the whole report looks at. */}
      <div className="m-slide mb-3 flex flex-wrap items-center gap-1" aria-label="Period" data-report-period>
        {reportPeriods.map((option) => (
          <Link
            key={option.key}
            href={reportHref(more, { key: option.key, from: "", to: "", by: range.by })}
            // (The screen stays where it is.)
            scroll={false}
            className={pill(range.key === option.key)}
          >
            {option.label}
          </Link>
        ))}
        {range.key === "custom" && (
          <span
            data-report-picked
            className="flex items-center gap-1 rounded-full bg-brand py-1.5 pr-1 pl-3 text-xs font-semibold text-white"
          >
            {range.label}
            {/* The cross takes the days off again. */}
            <Link
              href={reportHref(more, { key: "30", from: "", to: "", by: range.by })}
              scroll={false}
              data-report-clear
              aria-label="Clear the dates"
              title="Clear the dates"
              className="flex size-5 items-center justify-center rounded-full hover:bg-white/25"
            >
              <X className="size-3.5" strokeWidth={2.6} />
            </Link>
          </span>
        )}
        <CustomPeriod
          from={range.from}
          to={range.to}
          today={today}
          active={range.key === "custom"}
          target={{ path: "/reports", from: "from", to: "to", drop: ["period"] }}
        />
      </div>

      <div className="space-y-3">
        <OrdersPart found={found} currency={currency} />
        {who}
        <div className="grid items-start gap-3 lg:grid-cols-2">
          {money}
          {needs}
        </div>

        <nav className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-4" aria-label="More detail" data-report-more>
          {reportMore.map((option) => {
            const open = option.key === more;
            return (
              <Link
                key={option.key}
                href={reportHref(open ? null : option.key, range)}
                scroll={false}
                aria-expanded={open}
                data-more={option.key}
                className={
                  "flex items-center gap-2 rounded-xl border px-4 py-3 " +
                  (open ? "border-brand bg-brand-50" : "border-stone-200 bg-white hover:border-brand-200 hover:bg-brand-50/40")
                }
              >
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-bold">{option.label}</span>
                  <span className="block text-xs text-stone-500">{option.hint}</span>
                </span>
                <ChevronDown className={"size-4 shrink-0 text-stone-500 transition " + (open ? "rotate-180" : "")} />
              </Link>
            );
          })}
        </nav>
        {opened && (
          <div className="space-y-3" data-report-detail={more}>
            {opened}
          </div>
        )}
      </div>
    </>
  );
}
