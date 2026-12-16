import { sql } from "drizzle-orm";
import { HandCoins, Receipt } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { Empty, PageHeader, pageNumber, Pager } from "@/components/ui";
import { db } from "@/db";
import { requireOwner } from "@/lib/auth";
import { formatMoney, isUuid, likeTerm } from "@/lib/format";
import { billsNow, leftOn, moneyInHand, moneyPeople } from "@/lib/in-hand";
import { dayWithin, namedPeriods, type PeriodKey, periodRange } from "@/lib/order-amount";
import { getPrefs } from "@/lib/settings";
import { BillButton } from "./bill-form";
import { type Line, type PayBill, TransactionButton } from "./transaction-form";
import { Fresh } from "@/components/fresh";
import { builtAt, heldPage } from "@/lib/page-life";

const PAGE_SIZE = 50;

const kinds = [
  { key: "", label: "All" },
  { key: "out", label: "Money out" },
  { key: "in", label: "Money in" },
  { key: "payouts", label: "Payouts" },
  { key: "bills", label: "Bills" },
  { key: "stock", label: "Stock" },
  { key: "salary", label: "Salaries" },
  { key: "marketing", label: "Marketing" },
] as const;

type Row = {
  source: "manual" | "stock" | "salary" | "marketing" | "payout";
  id: string;
  day: string;
  direction: "out" | "in";
  amount: string | null;
  purpose: string;
  by_name: string;
  by_user_id: string | null;
  product_id: string | null;
  staff_id: string | null;
  // What a line paid: "bill:<id>", "stock:<id>", "other" or "in".
  pay: string | null;
};

const dayText = (day: string) =>
  new Date(day + "T00:00:00Z").toLocaleDateString("en-US", {
    timeZone: "UTC",
    month: "short",
    day: "numeric",
    year: "numeric",
  });

// The accounts book. On the left, the money in each owner's hand (the
// payouts they took, less what they paid from them) and the bills still to
// pay: every stock purchase, and the bills typed in here. On the right,
// every line, newest first: payouts taken, what was paid (a bill, a part of
// one, anything else), salaries, marketing, and money received.
// Only Owners and the System Admin can see it.
export default async function AccountsPage({ searchParams }: PageProps<"/accounts">) {
  "use cache: private";
  heldPage();
  const [me, params, { currency, timezone }] = await Promise.all([
    requireOwner(),
    searchParams,
    getPrefs(),
  ]);
  const one = (key: string) => (typeof params[key] === "string" ? (params[key] as string).trim() : "");
  const kind = one("kind");
  const missing = kind === "missing";
  const period: PeriodKey = namedPeriods.some((p) => p.key === one("period"))
    ? (one("period") as PeriodKey)
    : "all";
  const q = one("q").slice(0, 80);
  const by = isUuid(one("by")) ? one("by") : "";
  const page = pageNumber(params.page);
  const range = periodRange(period, timezone);

  // Every kind of line, as one list.
  const book = sql`(
    select 'manual'::text as source, t.id, t.day, t.direction, t.amount,
      coalesce(
        b.name,
        case when sp.id is not null then 'Stock: ' || spp.name
          || case when coalesce(sp.note, '') <> '' then ' · ' || sp.note else '' end
          || ' (' || sp.units || ' pcs)' end,
        t.purpose) as purpose,
      t.by_name, t.by_user_id, sp.product_id, null::uuid as staff_id, t.created_at,
      case when t.bill_id is not null then 'bill:' || t.bill_id
        when t.stock_purchase_id is not null then 'stock:' || t.stock_purchase_id
        when t.direction = 'in' then 'in' else 'other' end as pay
    from transactions t
    left join bills b on b.id = t.bill_id
    left join stock_purchases sp on sp.id = t.stock_purchase_id
    left join products spp on spp.id = sp.product_id
    union all
    -- A payout puts money in the hand of the owner who took it.
    select 'payout', d.id, (d.created_at at time zone ${timezone})::date, 'in', d.amount,
      'Payout ' || d.number || ': ' || d.note,
      coalesce(d.taken_by_name, d.by_name), coalesce(d.taken_by_id, d.by_id), null::uuid, null::uuid,
      d.created_at, null
    from payout_draws d
    union all
    -- Stock purchases are bills (on the left); here only the ones that have
    -- no amount yet, when asked for.
    select 'stock', p.id, (p.created_at at time zone ${timezone})::date, 'out', null::numeric,
      'Stock: ' || pr.name
        || case when coalesce(p.note, '') <> '' then ' · ' || p.note else '' end
        || ' (' || p.units || ' pcs)',
      coalesce(u.name, '—'), p.created_by, p.product_id, null::uuid, p.created_at, null
    from stock_purchases p
    join products pr on pr.id = p.product_id
    left join users u on u.id = p.created_by
    where p.total_cost is null and ${missing ? sql`true` : sql`false`}
    union all
    -- Salaries and advances: the money that left on the day. A salary that
    -- deducted advances shows what was paid then (the advances left earlier).
    select 'salary', s.id, s.day, 'out', s.amount - s.deducted,
      case when s.kind = 'salary' then 'Salary: ' else 'Salary advance: ' end
        || s.staff_name
        || ' · ' || case when s.kind = 'salary' then 'PAY-' else 'ADV-' end || s.number
        || case when s.deducted > 0 then ' (advance deducted)' else '' end,
      s.created_by_name, s.created_by, null::uuid, s.user_id, s.created_at, null
    from salary_payments s
    where s.amount - s.deducted > 0
    union all
    -- Marketing spend: each time a product's running figure was raised, the
    -- rise (a figure corrected downwards comes back in).
    select 'marketing', l.id, l.day, case when l.after >= l.before then 'out' else 'in' end,
      abs(l.after - l.before),
      'Marketing spend: ' || mp.name || ' (' || l.before || ' → ' || l.after || ')',
      l.user_name, l.user_id, m.product_id, null::uuid, l.created_at, null
    from marketing_spend_log l
    join marketing_spend m on m.id = l.spend_id
    join products mp on mp.id = m.product_id
    where l.after <> l.before
  ) book`;
  const kindWhere =
    kind === "out"
      ? sql`book.direction = 'out'`
      : kind === "in"
        ? sql`book.direction = 'in'`
        : kind === "payouts"
          ? sql`book.source = 'payout'`
          : kind === "bills"
            ? sql`book.pay like 'bill:%'`
            : kind === "stock"
              ? sql`book.pay like 'stock:%'`
              : kind === "salary"
                ? sql`book.source = 'salary'`
                : kind === "marketing"
                  ? sql`book.source = 'marketing'`
                  : missing
                    ? sql`book.source = 'stock' and book.amount is null`
                    : sql`true`;
  const where = sql`
    ${dayWithin(sql`book.day`, range, timezone)}
    and ${kindWhere}
    and ${by ? sql`book.by_user_id = ${by}` : sql`true`}
    and ${q ? sql`book.purpose ilike ${likeTerm(q)}` : sql`true`}`;

  const [totalRows, rows, owners, purposes, [unpriced], bills, hands] = await Promise.all([
    db.execute<{ lines: number; out: string; in: string }>(sql`
      select count(*)::int as lines,
        coalesce(sum(book.amount) filter (where book.direction = 'out'), 0) as out,
        coalesce(sum(book.amount) filter (where book.direction = 'in'), 0) as in
      from ${book} where ${where}`),
    db.execute<Row>(sql`
      select book.source, book.id, book.day::text as day, book.direction, book.amount,
        book.purpose, book.by_name, book.by_user_id, book.product_id, book.staff_id, book.pay
      from ${book} where ${where}
      order by book.day desc, book.created_at desc
      limit ${PAGE_SIZE} offset ${(page - 1) * PAGE_SIZE}`),
    moneyPeople(),
    db.execute<{ purpose: string }>(sql`
      select purpose from transactions
      where bill_id is null and stock_purchase_id is null
      group by purpose order by count(*) desc, purpose limit 30`),
    db.execute<{ batches: number }>(sql`
      select count(*)::int as batches from stock_purchases where total_cost is null`),
    billsNow(timezone),
    moneyInHand(),
  ]);
  const totals = totalRows[0];
  const today = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
  const payBill = (bill: (typeof bills)[number]): PayBill => ({
    key: bill.key,
    name: bill.name,
    day: bill.day,
    total: bill.total,
    paid: bill.paid,
  });
  const billOf = new Map(bills.map((bill) => [bill.key, bill]));
  const toPay = bills.filter((bill) => leftOn(bill) >= 0.01);
  const openBills = toPay.map(payBill);
  const owed = toPay.reduce((sum, bill) => sum + leftOn(bill), 0);
  const formProps = {
    owners,
    me: me.id,
    today,
    currency,
    purposes: purposes.map((row) => row.purpose),
    bills: openBills,
  };
  const held = hands.reduce((sum, hand) => sum + hand.held, 0);
  const whose = by ? hands.find((hand) => hand.id === by) : undefined;

  const href = (change: { kind?: string; period?: string; page?: number; by?: string }) => {
    const next = { kind, period, page: 1, by, ...change };
    const query = new URLSearchParams();
    if (next.kind) query.set("kind", next.kind);
    if (next.period !== "all") query.set("period", next.period);
    if (next.by) query.set("by", next.by);
    if (q) query.set("q", q);
    if (next.page > 1) query.set("page", String(next.page));
    const text = query.toString();
    return text ? `/accounts?${text}` : "/accounts";
  };
  const pill = (on: boolean) =>
    "rounded-full px-3 py-1.5 text-xs font-medium " +
    (on ? "bg-brand text-white" : "bg-stone-200/70 text-stone-700 hover:bg-stone-200");
  const net = Number(totals.in) - Number(totals.out);
  const signed = (value: number) => `${value < -0.005 ? "− " : ""}${formatMoney(Math.abs(value), currency)}`;

  return (
    <>
      <Fresh at={builtAt()} />
      <div className="flex flex-wrap items-start justify-between gap-x-3">
        <PageHeader
          title="Accounts"
          subtitle="The money in hand from payouts, the bills to pay, and every line: the date, the amount, what it was for and who it was by."
        />
        <TransactionButton {...formProps} />
      </div>

      <div className="grid items-start gap-4 xl:grid-cols-[19rem_minmax(0,1fr)]">
        <aside className="space-y-3 xl:sticky xl:top-3">
          <section className="card overflow-hidden text-sm" data-in-hand>
            <header className="flex items-center gap-2.5 border-b border-stone-200 px-3 py-2.5">
              <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-brand-100 text-brand">
                <HandCoins className="size-4" />
              </span>
              <div className="min-w-0">
                <h2 className="font-extrabold">Money in hand</h2>
                <p className="text-xs text-stone-500">Payouts taken, less what was paid from them.</p>
              </div>
            </header>
            <ul className="divide-y divide-stone-100">
              {hands.map((hand) => {
                const on = hand.id !== null && hand.id === by;
                const body = (
                  <>
                    <span className="flex items-baseline justify-between gap-2">
                      <span className="min-w-0 truncate font-semibold">
                        {hand.name}
                        {hand.other && hand.id && <span className="font-normal text-stone-500"> (not an owner)</span>}
                      </span>
                      <b
                        className={"shrink-0 tabular-nums " + (hand.held < -0.005 ? "text-rose-700" : "")}
                        data-held
                      >
                        {signed(hand.held)}
                      </b>
                    </span>
                    <span className="block text-xs text-stone-500 tabular-nums">
                      Took {formatMoney(hand.taken, currency)}
                      {hand.received >= 0.005 && <> · received {formatMoney(hand.received, currency)}</>} · paid{" "}
                      {formatMoney(hand.paid, currency)}
                    </span>
                  </>
                );
                return (
                  <li key={hand.id ?? "gone"} data-hand={hand.name}>
                    {hand.id ? (
                      <Link
                        href={href({ by: on ? "" : hand.id })}
                        title={on ? "Show everyone's lines" : `Show only ${hand.name}'s lines`}
                        className={"block px-3 py-2 " + (on ? "bg-brand-50" : "hover:bg-stone-50")}
                      >
                        {body}
                      </Link>
                    ) : (
                      <div className="px-3 py-2">{body}</div>
                    )}
                  </li>
                );
              })}
            </ul>
            {hands.length > 1 && (
              <p className="flex items-baseline justify-between gap-2 bg-brand-50 px-3 py-2 font-bold" data-held-total>
                <span>All together</span>
                <span className={"tabular-nums " + (held < -0.005 ? "text-rose-700" : "")}>{signed(held)}</span>
              </p>
            )}
          </section>

          <section className="card overflow-hidden text-sm" data-bills>
            <header className="flex items-center gap-2.5 border-b border-stone-200 px-3 py-2.5">
              <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-amber-100 text-amber-800">
                <Receipt className="size-4" />
              </span>
              <div className="min-w-0 flex-1">
                <h2 className="font-extrabold">Bills to pay</h2>
                <p className="text-xs text-stone-500 tabular-nums" data-bills-owed>
                  {toPay.length === 0
                    ? "Nothing left to pay."
                    : `${toPay.length} ${toPay.length === 1 ? "bill" : "bills"} · ${formatMoney(owed, currency)} left`}
                </p>
              </div>
              <BillButton today={today} currency={currency} />
            </header>
            {toPay.length > 0 && (
              <ul className="max-h-[32rem] divide-y divide-stone-100 overflow-y-auto">
                {toPay.map((bill) => {
                  const done = bill.total > 0 ? Math.min(100, Math.max(0, (bill.paid / bill.total) * 100)) : 0;
                  return (
                    <li key={bill.key} className="px-3 py-2" data-bill={bill.name}>
                      <span className="flex items-center justify-between gap-2">
                        {bill.kind === "bill" ? (
                          <BillButton
                            bill={{ id: bill.id, name: bill.name, total: String(bill.total), day: bill.day }}
                            today={today}
                            currency={currency}
                          />
                        ) : (
                          <Link
                            href={`/inventory/${bill.productId}`}
                            title={bill.name}
                            className="min-w-0 truncate font-semibold hover:text-brand hover:underline"
                          >
                            {bill.name}
                          </Link>
                        )}
                        <TransactionButton {...formProps} preset={bill.key} />
                      </span>
                      <span className="mt-0.5 flex items-baseline justify-between gap-2 text-xs text-stone-500 tabular-nums">
                        <span className="whitespace-nowrap">{dayText(bill.day)}</span>
                        <span data-bill-left className="whitespace-nowrap">
                          <b className="text-stone-900">{formatMoney(leftOn(bill), currency)}</b> left
                        </span>
                      </span>
                      {bill.paid >= 0.005 && (
                        <>
                          <span className="mt-1 block h-1 overflow-hidden rounded-full bg-stone-200" aria-hidden>
                            <span className="block h-full rounded-full bg-emerald-500" style={{ width: `${done}%` }} />
                          </span>
                          <span className="mt-0.5 block text-xs text-stone-500 tabular-nums" data-bill-paid>
                            Paid {formatMoney(bill.paid, currency)} of {formatMoney(bill.total, currency)}
                          </span>
                        </>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        </aside>

        <div className="min-w-0">
          <dl
            data-account-totals
            className="card mb-3 grid grid-cols-3 gap-px overflow-hidden bg-stone-200 text-sm max-sm:grid-cols-1"
          >
            {[
              ["Money out", `− ${formatMoney(totals.out, currency)}`, "text-rose-700"],
              ["Money in", `+ ${formatMoney(totals.in, currency)}`, "text-emerald-700"],
              [
                "In less out",
                `${net < 0 ? "− " : ""}${formatMoney(Math.abs(net), currency)}`,
                net < 0 ? "text-rose-700" : "",
              ],
            ].map(([label, text, tone]) => (
              <div
                key={label}
                className="bg-white px-3 py-2 max-sm:flex max-sm:items-center max-sm:justify-between max-sm:gap-3"
              >
                <dt className="text-xs text-stone-500">{label}</dt>
                <dd className={"font-bold tabular-nums " + tone}>{text}</dd>
              </div>
            ))}
          </dl>

          <div className="mb-2 flex flex-wrap items-center gap-x-4 gap-y-2">
            <div className="m-slide flex flex-wrap gap-1" data-account-kinds>
              {kinds.map((option) => (
                <Link key={option.key} href={href({ kind: option.key })} className={pill(kind === option.key)}>
                  {option.label}
                </Link>
              ))}
            </div>
            <div className="m-slide flex flex-wrap gap-1" aria-label="Period">
              {namedPeriods.map((option) => (
                <Link
                  key={option.key}
                  href={href({ period: option.key })}
                  className={pill(period === option.key)}
                >
                  {option.label}
                </Link>
              ))}
            </div>
            <form className="ml-auto flex gap-2">
              {kind && <input type="hidden" name="kind" value={kind} />}
              {period !== "all" && <input type="hidden" name="period" value={period} />}
              {by && <input type="hidden" name="by" value={by} />}
              <input
                name="q"
                defaultValue={q}
                placeholder="Search the purpose"
                className="input w-52"
              />
              <button className="btn-secondary">Search</button>
            </form>
          </div>

          {by && (
            <p
              className="card mb-3 flex flex-wrap items-center gap-2 border-brand-100 bg-brand-50 px-3 py-2 text-sm"
              data-by-only
            >
              Showing only the lines of {whose?.name ?? "one person"}: the payouts they took and what they paid.
              <Link href={href({ by: "" })} className="ml-auto font-semibold text-brand hover:underline">
                Show everyone
              </Link>
            </p>
          )}
          {unpriced.batches > 0 && !missing && (
            <p className="card mb-3 border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
              {unpriced.batches} stock {unpriced.batches === 1 ? "purchase has" : "purchases have"} no
              amount yet, so it can&apos;t be paid here. Open the product and click the batch to type what it cost.{" "}
              <Link href="/accounts?kind=missing" className="font-semibold underline">
                Show them
              </Link>
            </p>
          )}
          {missing && (
            <p className="card mb-3 flex flex-wrap items-center gap-2 border-brand-100 bg-brand-50 px-3 py-2 text-sm">
              Showing only stock purchases with no amount yet.
              <Link href="/accounts" className="ml-auto font-semibold text-brand hover:underline">
                Show everything
              </Link>
            </p>
          )}

          {rows.length === 0 ? (
            <Empty title={q || kind || by || period !== "all" ? "Nothing found" : "Nothing in the accounts yet"}>
              {!q && !kind && !by && period === "all" && "Use Pay to record a bill paid, or anything else."}
            </Empty>
          ) : (
            <div className="card overflow-x-auto" data-transactions>
              <table className="m-cards w-full text-sm tabular-nums">
                <thead className="border-b border-stone-200">
                  <tr>
                    <th className="th w-px whitespace-nowrap">Date</th>
                    <th className="th w-px text-right whitespace-nowrap">Amount</th>
                    <th className="th">Purpose</th>
                    <th className="th w-px whitespace-nowrap">By</th>
                    <th className="th w-px" />
                  </tr>
                </thead>
                <tbody className="divide-y divide-stone-100">
                  {rows.map((row) => {
                    const bill = row.pay ? billOf.get(row.pay) : undefined;
                    const left = bill ? leftOn(bill) : 0;
                    return (
                      <tr key={row.source + row.id} data-source={row.source} className="hover:bg-stone-50">
                        <td data-label="Date" className="td whitespace-nowrap text-stone-600">{dayText(row.day)}</td>
                        <td data-label="Amount"
                          className={
                            "td text-right font-bold whitespace-nowrap " +
                            (row.amount === null
                              ? ""
                              : row.direction === "in"
                                ? "text-emerald-700"
                                : "text-rose-700")
                          }
                        >
                          {row.amount === null ? (
                            <Link
                              href={`/inventory/${row.product_id}`}
                              className="font-semibold text-amber-700 hover:underline"
                            >
                              Add amount
                            </Link>
                          ) : (
                            `${row.direction === "in" ? "+" : "−"} ${formatMoney(row.amount, currency)}`
                          )}
                        </td>
                        <td data-main className="td">
                          {(row.source === "stock" || row.pay?.startsWith("stock:")) && row.product_id ? (
                            <Link href={`/inventory/${row.product_id}`} className="hover:text-brand hover:underline">
                              {row.purpose}
                            </Link>
                          ) : row.source === "marketing" ? (
                            <Link href="/accounts/marketing" className="hover:text-brand hover:underline">
                              {row.purpose}
                            </Link>
                          ) : row.source === "payout" ? (
                            <Link href="/accounts/payouts" className="hover:text-brand hover:underline">
                              {row.purpose}
                            </Link>
                          ) : row.source === "salary" && row.staff_id ? (
                            <Link href={`/staff/${row.staff_id}`} className="hover:text-brand hover:underline">
                              {row.purpose}
                            </Link>
                          ) : (
                            row.purpose
                          )}
                          {bill && (
                            <span className="block text-xs font-normal text-stone-500" data-paid-of>
                              {left >= 0.01
                                ? `Part payment: ${formatMoney(left, currency)} of ${formatMoney(bill.total, currency)} still to pay`
                                : `Bill of ${formatMoney(bill.total, currency)}, paid in full`}
                            </span>
                          )}
                        </td>
                        <td data-label="By" className="td font-semibold whitespace-nowrap">{row.by_name}</td>
                        <td className="td text-right">
                          {row.source === "manual" && (
                            <TransactionButton
                              {...formProps}
                              own={bill ? payBill(bill) : undefined}
                              line={
                                {
                                  id: row.id,
                                  day: row.day,
                                  direction: row.direction,
                                  amount: row.amount ?? "0",
                                  purpose: row.purpose,
                                  byUserId: row.by_user_id,
                                  byName: row.by_name,
                                  pay: row.pay ?? (row.direction === "in" ? "in" : "other"),
                                } satisfies Line
                              }
                            />
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
          <Pager
            page={page}
            pageSize={PAGE_SIZE}
            total={totals.lines}
            href={(target) => href({ page: target })}
          />
        </div>
      </div>
    </>
  );
}
