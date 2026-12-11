import { X } from "lucide-react";
import { Fresh } from "@/components/fresh";
import { IntentLink as Link } from "@/components/intent-link";
import { PageHeader } from "@/components/ui";
import { requireOwner } from "@/lib/auth";
import { builtAt, heldPage } from "@/lib/page-life";
import { reportHref, reportPeriods, reportRange, type ReportTab, reportTabs } from "@/lib/report-range";
import { getPrefs } from "@/lib/settings";
import { CustomPeriod } from "../orders/order-period";
import { DeliveryTab } from "./delivery-tab";
import { OrdersTab } from "./orders-tab";
import { Overview } from "./overview";
import { PeopleTab } from "./people-tab";
import { ProductsTab } from "./products-tab";
import { ReturnsTab } from "./returns-tab";
import { StockTab } from "./stock-tab";

// The business in numbers, a tab for each side of it: the overview, the
// orders, the products, what came back, the delivery companies, the people
// and the stock. Every tab looks at the same stretch of time: one of the
// usual ones, or a day or range of days picked on the calendar.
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
  const tab: ReportTab = reportTabs.find((option) => option.key === params.tab)?.key ?? "overview";
  const today = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
  const shared = { range, currency, timezone, today };
  // Only the tab on show does its sums.
  const body =
    tab === "orders"
      ? await OrdersTab(shared)
      : tab === "products"
        ? await ProductsTab(shared)
        : tab === "returns"
          ? await ReturnsTab(shared)
          : tab === "delivery"
            ? await DeliveryTab(shared)
            : tab === "people"
              ? await PeopleTab(shared)
              : tab === "stock"
                ? await StockTab(shared)
                : await Overview(shared);
  const pill = (on: boolean) =>
    "rounded-full px-3 py-1.5 text-xs font-semibold " +
    (on ? "bg-brand text-white" : "bg-stone-200/70 text-stone-700 hover:bg-stone-200");

  return (
    <>
      <Fresh at={builtAt()} />
      <PageHeader title="Reports" subtitle="Your business in numbers." />

      {/* The sides of the business. */}
      <nav className="m-slide mb-2 flex flex-wrap gap-1 border-b border-stone-200" aria-label="Report" data-report-tabs>
        {reportTabs.map((option) => (
          <Link
            key={option.key}
            href={reportHref(option.key, range)}
            aria-current={option.key === tab ? "page" : undefined}
            className={
              "-mb-px border-b-2 px-3 py-2 text-sm font-semibold " +
              (option.key === tab
                ? "border-brand text-brand"
                : "border-transparent text-stone-600 hover:border-stone-300 hover:text-stone-900")
            }
          >
            {option.label}
          </Link>
        ))}
      </nav>

      {/* The stretch of time every tab looks at. */}
      <div className="m-slide mb-3 flex flex-wrap items-center gap-1" aria-label="Period" data-report-period>
        {reportPeriods.map((option) => (
          <Link
            key={option.key}
            href={reportHref(tab, { key: option.key, from: "", to: "", by: range.by })}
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
              href={reportHref(tab, { key: "30", from: "", to: "", by: range.by })}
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

      {body}
    </>
  );
}
