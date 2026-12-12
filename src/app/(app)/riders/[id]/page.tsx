import { Bike, Clock, CornerUpRight, PackageCheck, PackageX, Truck } from "lucide-react";
import { notFound } from "next/navigation";
import { Fresh } from "@/components/fresh";
import { IntentLink as Link } from "@/components/intent-link";
import { Live } from "@/components/live";
import { Badge, Block, PageHeader } from "@/components/ui";
import { requireDesk } from "@/lib/auth";
import { formatDateTime, formatMoney, isUuid, orderName } from "@/lib/format";
import { builtAt, heldPage } from "@/lib/page-life";
import { ridersPulse } from "@/lib/pulse";
import { deliveryRate, riderReport, type Run, type Trip } from "@/lib/rider-report";
import { manages } from "@/lib/roles";
import { getPrefs } from "@/lib/settings";

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const percent = (rate: number | null) => (rate === null ? "—" : `${rate}%`);

// A rider's report, opened from their card on the Riders page: everything
// they did in all, and trip by trip what they took out, delivered, brought
// back, and what was given to another rider. Everyone of the office sees it,
// like the Riders page itself. See src/lib/rider-report.ts for how a trip is
// counted.
export default async function RiderReportPage({ params, searchParams }: PageProps<"/riders/[id]">) {
  "use cache: private";
  heldPage();
  const [user, { id }, query, { currency, timezone }] = await Promise.all([
    requireDesk(),
    params,
    searchParams,
    getPrefs(),
  ]);
  if (!isUuid(id)) notFound();
  const [stamp, report] = await Promise.all([ridersPulse(), riderReport(id)]);
  if (!report) notFound();
  const { rider, trips, totals } = report;
  const wanted = typeof query.trip === "string" ? query.trip : "going";
  const trip = trips.find((one) => one.key === wanted) ?? trips[0];
  const going = trip.to === null;

  const when = (date: Date | null) => (date ? formatDateTime(date, timezone) : "—");
  const cash = (value: number | string) => formatMoney(value, currency);
  const tripName = (one: Trip) => `Trip ${one.number}`;
  const out = trip.picked.length + trip.carried.length;
  const movedEarly = trip.notPicked.filter((run) => run.outcome !== "cancelled");
  const cancelledEarly = trip.notPicked.filter((run) => run.outcome === "cancelled");
  const reassigned = trip.moved.length + movedEarly.length;
  const rate = deliveryRate(trip.delivered.length, trip.cameBack.length);
  const settled = trip.delivered.length + trip.cameBack.length;

  // Where an order went when it left the rider.
  const went = (run: Run) =>
    run.outcome === "reassigned"
      ? `given to ${run.wentTo ?? "another rider"}`
      : run.wentTo
        ? `given to ${run.wentTo}`
        : "taken back by the office";

  // One order of a list: what it is, and what happened to it on the trip.
  const line = (run: Run, kind: string, said: React.ReactNode, right?: React.ReactNode) => (
    <li
      key={run.id}
      data-report-order={orderName(run.ref, run.number)}
      data-kind={kind}
      className="flex flex-wrap items-baseline gap-x-2 py-1.5 text-sm"
    >
      <Link href={`/orders/${run.orderId}`} className="font-bold text-brand hover:underline">
        {orderName(run.ref, run.number)}
      </Link>
      <span className="min-w-0 flex-1 text-stone-700">
        {run.customer}
        <span className="text-xs text-stone-500">
          {" · "}
          {[run.area, run.city].filter(Boolean).join(", ") || "—"}
          {" · "}
          {said}
        </span>
      </span>
      {right}
    </li>
  );
  const list = (title: string, runs: React.ReactNode[], icon: React.ReactNode, name: string) =>
    runs.length > 0 && (
      <Block title={`${title} (${runs.length})`} icon={icon} className="mb-4">
        <ul className="divide-y divide-stone-100" data-report-list={name}>
          {runs}
        </ul>
      </Block>
    );

  const tiles: [string, string, string, string, string][] = [
    [
      "out",
      "Out with him",
      String(out),
      trip.carried.length > 0
        ? `${trip.picked.length} picked up on this trip, ${trip.carried.length} still in the car from the trip before`
        : `${count(trip.picked.length, "order", "orders")} picked up on this trip`,
      "bg-sky-50 text-sky-900",
    ],
    ["delivered", "Delivered", String(trip.delivered.length), `${cash(trip.cash)} collected`, "bg-emerald-50 text-emerald-900"],
    [
      "back",
      "Returned or cancelled",
      String(trip.cameBack.length),
      "cancelled after he took them out: they came back with him",
      trip.cameBack.length > 0 ? "bg-rose-100 text-rose-800" : "bg-stone-50 text-stone-600",
    ],
    [
      "moved",
      "Reassigned",
      String(reassigned),
      movedEarly.length > 0
        ? `given to another rider or taken back; ${movedEarly.length} of them before he picked ${movedEarly.length === 1 ? "it" : "them"} up`
        : "given to another rider, or taken back",
      reassigned > 0 ? "bg-violet-100 text-violet-800" : "bg-stone-50 text-stone-600",
    ],
    [
      "still",
      going ? "Still with him" : "Still in his car at the end",
      String(trip.still.length),
      going ? "out for delivery now" : "they went on the next trip",
      "bg-amber-50 text-amber-900",
    ],
    [
      "rate",
      "Delivery rate",
      percent(rate),
      settled === 0 ? "nothing delivered or returned yet" : `${trip.delivered.length} delivered of the ${settled} that are settled`,
      "bg-brand-50 text-brand",
    ],
  ];

  return (
    <>
      <Fresh at={builtAt()} />
      <Live of="riders" stamp={stamp} every={12000} />
      <PageHeader
        title={rider.name}
        subtitle="The rider's report: what he took out on each trip, and what became of it."
        back={{ href: "/riders", label: "Riders" }}
        {...(manages(user.role) ? { action: { href: `/staff/${rider.id}`, label: "Staff details" } } : {})}
      />

      <Block
        title="In all"
        subtitle="Everything he did so far, over all his trips."
        icon={<Bike />}
        className="mb-4"
        aside={!rider.active ? <Badge tone="red">Access off</Badge> : undefined}
      >
        <dl className="grid grid-cols-2 gap-1.5 text-center text-xs sm:grid-cols-4 xl:grid-cols-8" data-rider-totals>
          {(
            [
              ["Trips ended", String(totals.trips)],
              ["Took out", String(totals.picked)],
              ["Delivered", String(totals.delivered)],
              ["Returned or cancelled", String(totals.cameBack)],
              ["Reassigned", String(totals.moved)],
              ["Still with him", String(totals.still)],
              ["Delivery rate", percent(deliveryRate(totals.delivered, totals.cameBack))],
              ["His commission", cash(totals.fees)],
            ] as const
          ).map(([label, value]) => (
            <div key={label} className="rounded-lg bg-stone-50 px-1.5 py-2">
              <dd className="text-base leading-tight font-extrabold tabular-nums">{value}</dd>
              <dt className="leading-tight text-stone-600">{label}</dt>
            </div>
          ))}
        </dl>
        <p className="mt-2 text-xs text-stone-500" data-rider-fee>
          {rider.fee === null
            ? "His fee for a delivery is not set."
            : `His fee: ${cash(rider.fee)} for each delivery.`}{" "}
          The delivery rate is what he delivered out of the orders that are settled: delivered, or come back
          undelivered. Orders given to someone else do not count in it.
        </p>
      </Block>

      <nav className="mb-3 flex gap-1.5 overflow-x-auto pb-1" aria-label="Trips" data-trip-picks>
        {trips.map((one) => {
          const chosen = one.key === trip.key;
          return (
            <Link
              key={one.key}
              href={one.key === "going" ? `/riders/${rider.id}` : `/riders/${rider.id}?trip=${one.key}`}
              scroll={false}
              data-trip-pick={one.key === "going" ? "going" : one.number}
              aria-current={chosen ? "true" : undefined}
              className={
                "shrink-0 rounded-full px-3 py-1.5 text-xs font-semibold whitespace-nowrap " +
                (chosen ? "bg-brand text-white" : "bg-stone-100 text-stone-700 hover:bg-stone-200")
              }
            >
              {tripName(one)}
              <span className={"ml-1.5 font-normal " + (chosen ? "text-white/80" : "text-stone-500")}>
                {one.to === null
                  ? one.from
                    ? `going since ${when(one.from)}`
                    : "going now"
                  : `${when(one.from)} → ${when(one.to)}`}
              </span>
            </Link>
          );
        })}
      </nav>
      {report.older > 0 && (
        <p className="mb-3 text-xs text-stone-500">
          The last {trips.length - 1} trips are shown; {count(report.older, "older trip is", "older trips are")} counted
          under “In all”.
        </p>
      )}

      <Block
        title={going ? `Trip ${trip.number}: going now` : `Trip ${trip.number}`}
        subtitle={
          going
            ? trip.from
              ? `Started ${when(trip.from)}. It ends when he gives back the cash.`
              : "Nothing picked up yet. It ends when he gives back the cash."
            : `From ${when(trip.from)} to ${when(trip.to)}.`
        }
        icon={<Truck />}
        className="mb-4"
      >
        <div data-trip-report={going ? "going" : trip.number}>
          <dl className="grid grid-cols-2 gap-1.5 text-center text-xs sm:grid-cols-3 xl:grid-cols-6">
            {tiles.map(([name, label, value, words, tone]) => (
              <div key={name} data-trip-tile={name} className={"rounded-lg px-2 py-2 " + tone}>
                <dd className="text-xl leading-tight font-extrabold tabular-nums">{value}</dd>
                <dt className="leading-tight font-semibold">{label}</dt>
                <p className="mt-0.5 text-[11px] leading-snug opacity-80">{words}</p>
              </div>
            ))}
          </dl>
          <p className="mt-2 text-sm text-stone-700" data-trip-money>
            Cash collected <b className="tabular-nums">{cash(trip.cash)}</b> · his commission{" "}
            <b className="tabular-nums">{cash(trip.fees)}</b> · after his commission{" "}
            <b className="tabular-nums">{cash(Math.round((trip.cash - trip.fees) * 100) / 100)}</b>
            {trip.handover && (
              <>
                {" · "}
                the trip ended with <b className="tabular-nums">{cash(trip.handover.amount)}</b> handed to{" "}
                {trip.handover.toName}
                {trip.handover.confirmed ? "" : " (waiting to be confirmed)"}
              </>
            )}
          </p>
          {(trip.waiting.length > 0 || cancelledEarly.length > 0) && (
            <p className="mt-1 text-xs text-stone-500" data-trip-not-picked>
              {[
                trip.waiting.length > 0 &&
                  `${count(trip.waiting.length, "order is", "orders are")} given to him and not picked up yet`,
                cancelledEarly.length > 0 &&
                  `${count(cancelledEarly.length, "order was", "orders were")} cancelled before he picked ${cancelledEarly.length === 1 ? "it" : "them"} up`,
              ]
                .filter(Boolean)
                .join("; ")}
              . These are not counted above.
            </p>
          )}
        </div>
      </Block>

      {out + trip.waiting.length + trip.notPicked.length === 0 && (
        <p className="card mb-4 px-4 py-6 text-center text-sm text-stone-500" data-trip-empty>
          {going ? "He has nothing out on this trip yet." : "Nothing happened on this trip."}
        </p>
      )}

      {list(
        "Delivered",
        trip.delivered.map((run) =>
          line(
            run,
            "delivered",
            <>
              delivered {when(run.endedAt)}
              {run.status === "returned" && (
                <>
                  {" "}
                  <Badge tone="amber">Returned later by the customer</Badge>
                </>
              )}
            </>,
            <>
              <span className="font-semibold whitespace-nowrap tabular-nums">{cash(run.cash)}</span>
              <span className="w-full text-right text-xs text-stone-500 tabular-nums sm:w-auto">
                his commission {cash(run.fee)}
              </span>
            </>,
          ),
        ),
        <PackageCheck />,
        "delivered",
      )}
      {list(
        "Returned or cancelled",
        trip.cameBack.map((run) =>
          line(run, "back", `taken out ${when(run.pickedAt)}, cancelled ${when(run.endedAt)}`),
        ),
        <PackageX />,
        "back",
      )}
      {list(
        "Reassigned",
        [...trip.moved, ...movedEarly].map((run) =>
          line(
            run,
            "moved",
            <>
              {went(run)} {when(run.endedAt)}
              {run.pickedAt ? `, after he took it out ${when(run.pickedAt)}` : ", before he picked it up"}
            </>,
          ),
        ),
        <CornerUpRight />,
        "moved",
      )}
      {list(
        going ? "Still with him" : "Still in his car at the end of the trip",
        trip.still.map((run) =>
          line(
            run,
            "still",
            <>
              taken out {when(run.pickedAt)}
              {going && run.failedAt && (
                <>
                  {" "}
                  <Badge tone="red">Could not deliver</Badge> {run.note || "no reason given"}
                </>
              )}
            </>,
          ),
        ),
        <Truck />,
        "still",
      )}
      {list(
        "Given to him, not picked up yet",
        trip.waiting.map((run) => line(run, "waiting", `given ${when(run.givenAt)}`)),
        <Clock />,
        "waiting",
      )}
    </>
  );
}
