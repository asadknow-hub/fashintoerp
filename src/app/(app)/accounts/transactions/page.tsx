import { sql } from "drizzle-orm";
import {
  ArrowRight,
  ArrowUp,
  CalendarClock,
  ChevronLeft,
  ChevronRight,
  CircleDollarSign,
  Ellipsis,
  Megaphone,
  Package,
  Plus,
  Receipt,
  UserRound,
  Users,
  Wallet,
} from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { Empty, pageNumber, Pager } from "@/components/ui";
import { db } from "@/db";
import { requireOwner } from "@/lib/auth";
import { formatMoney, isUuid, likeTerm } from "@/lib/format";
import { billsNow, leftOn, moneyInHand, moneyPeople } from "@/lib/in-hand";
import { SPEND_KINDS, type SpendKind, spendKind } from "@/lib/spend-kinds";
import { getPrefs } from "@/lib/settings";
import { BillButton } from "../bill-form";
import { type Recurring, RecurringButton } from "../recurring-form";
import { makeRecurringBills } from "@/lib/recurring";
import { PAY_KINDS } from "@/lib/spend-kinds";
import { type Line, type PayBill, TransactionButton } from "../transaction-form";
import { Fresh } from "@/components/fresh";
import { builtAt, heldPage } from "@/lib/page-life";
import { dayText, isFuture, MONTHS, periodOf, stepOf, todayIn } from "@/lib/account-period";
import { matchedOf } from "@/lib/payout-match";
import { openPayouts } from "@/lib/payout-pays";
import { marketingSoFar, monthlyBills, salariesDue, stockUse } from "@/lib/account-extras";
import { dayLabel } from "@/lib/salary";

const PAGE_SIZE = 50;

type Row = {
  source: "manual" | "stock" | "salary" | "payout";
  id: string;
  day: string;
  direction: "out" | "in";
  amount: string | null;
  purpose: string;
  by_name: string;
  by_user_id: string | null;
  product_id: string | null;
  staff_id: string | null;
  // What a line paid: "bill:<id>", "stock:<id>", "other", "in" or "owner".
  pay: string | null;
  // The kind of spending, for money out.
  category: SpendKind | null;
  // A bill paid straight from a payout: it goes with that payout.
  from_payout: boolean;
};

// Each kind of spending's look: its icon and colours (whole class names, so
// the stylesheet keeps them).
const LOOK: Record<
  SpendKind,
  { icon: typeof Users; card: string; badge: string; button: string }
> = {
  salaries: {
    icon: Users,
    card: "border-sky-100 bg-sky-50/60",
    badge: "bg-sky-100 text-sky-700",
    button: "border-sky-200 text-sky-800 hover:bg-sky-100",
  },
  marketing: {
    icon: Megaphone,
    card: "border-emerald-100 bg-emerald-50/60",
    badge: "bg-emerald-100 text-emerald-700",
    button: "border-emerald-200 text-emerald-800 hover:bg-emerald-100",
  },
  stock: {
    icon: Package,
    card: "border-indigo-100 bg-indigo-50/60",
    badge: "bg-indigo-100 text-indigo-700",
    button: "border-indigo-200 text-indigo-800 hover:bg-indigo-100",
  },
  subscriptions: {
    icon: CalendarClock,
    card: "border-orange-100 bg-orange-50/60",
    badge: "bg-orange-100 text-orange-700",
    button: "border-orange-200 text-orange-800 hover:bg-orange-100",
  },
  personal: {
    icon: UserRound,
    card: "border-rose-100 bg-rose-50/60",
    badge: "bg-rose-100 text-rose-700",
    button: "border-rose-200 text-rose-800 hover:bg-rose-100",
  },
  misc: {
    icon: Ellipsis,
    card: "border-violet-100 bg-violet-50/60",
    badge: "bg-violet-100 text-violet-700",
    button: "border-violet-200 text-violet-800 hover:bg-violet-100",
  },
};

// How many lines a column shows; the rest are a click away.
const COLUMN_LINES = 100;

// Accounts, laid out as a desk. On the left, the money in each owner's hand
// (the payouts they took to hold, less what they paid from them) and the
// bills still to pay. On the right, the month (or year) in a frame: what
// came in and went out, and what was spent on each kind of thing, a tall
// column each with its payments, its monthly costs and a "+" to add one.
// A list of lines shows only when asked for: one owner's, money in, a
// search. Only Owners and the System Admin.
export default async function AccountsPage({
  searchParams,
}: PageProps<"/accounts/transactions">) {
  "use cache: private";
  heldPage();
  const [me, params, { currency, timezone }] = await Promise.all([
    requireOwner(),
    searchParams,
    getPrefs(),
  ]);
  const one = (key: string) =>
    typeof params[key] === "string" ? (params[key] as string).trim() : "";
  const today = todayIn(timezone);
  // Old addresses (?kind=…) still land on the same list, over all time.
  const old = one("cat") ? "" : one("kind");
  const period = periodOf(one("p") || (old ? "all" : ""), today);
  const cat = one("cat") || (old === "salary" ? "salaries" : old);
  const missing = cat === "missing";
  const q = one("q").slice(0, 80);
  const by = isUuid(one("by")) ? one("by") : "";
  const page = pageNumber(params.page);
  // The list of lines below the columns: only when asked for.
  const listing = Boolean(cat || by || q);
  // The month whose salaries and monthly costs are shown: the month on
  // screen, or this month for a year or all time.
  const dueKey = period.kind === "month" ? period.key : today.slice(0, 7);
  const [dueYear, dueMonth] = dueKey.split("-").map(Number);
  // This month's bills of the monthly costs, made the first time it is looked at.
  await makeRecurringBills(timezone);

  // Every line, as one list. Payments, payouts and salaries; money out has
  // its kind of spending.
  const book = sql`(
    select 'manual'::text as source, t.id, t.day, t.direction, t.amount,
      coalesce(
        b.name,
        case when sp.id is not null then 'Stock: ' || spp.name
          || case when coalesce(sp.note, '') <> '' then ' · ' || sp.note else '' end
          || ' (' || sp.units || ' pcs)' end,
        t.purpose)
        || case when pd.id is not null then ' · from Payout ' || pd.number else '' end as purpose,
      coalesce(pd.taken_by_name, t.by_name) as by_name, coalesce(pd.taken_by_id, t.by_user_id) as by_user_id,
      sp.product_id, null::uuid as staff_id, t.created_at,
      case when t.bill_id is not null then 'bill:' || t.bill_id
        when t.stock_purchase_id is not null then 'stock:' || t.stock_purchase_id
        when t.direction = 'in' then case when t.category = 'personal' then 'owner' else 'in' end
        else 'other' end as pay,
      case when t.direction = 'out' then t.category end as category,
      t.payout_id is not null as from_payout
    from transactions t
    left join bills b on b.id = t.bill_id
    left join stock_purchases sp on sp.id = t.stock_purchase_id
    left join products spp on spp.id = sp.product_id
    left join payout_draws pd on pd.id = t.payout_id
    union all
    -- A payout "To hold" is money in the hand of who took it. One "For"
    -- something was spent on it: all of it, less the bills and salaries it
    -- is matched to (those are lines of their own).
    select 'payout', d.id, (d.created_at at time zone ${timezone})::date,
      case when d.purpose = 'hold' then 'in' else 'out' end,
      d.amount - case when d.purpose = 'hold' then 0 else ${matchedOf} end,
      'Payout ' || d.number || ': ' || d.note,
      coalesce(d.taken_by_name, d.by_name), coalesce(d.taken_by_id, d.by_id), null::uuid, null::uuid,
      d.created_at, null, case when d.purpose = 'hold' then null else d.purpose end, false
    from payout_draws d
    where d.purpose = 'hold'
      or d.amount - ${matchedOf} >= 0.005
    union all
    -- Stock purchases are bills (on the left); here only the ones that have
    -- no amount yet, when asked for.
    select 'stock', p.id, (p.created_at at time zone ${timezone})::date, 'out', null::numeric,
      'Stock: ' || pr.name
        || case when coalesce(p.note, '') <> '' then ' · ' || p.note else '' end
        || ' (' || p.units || ' pcs)',
      coalesce(u.name, '—'), p.created_by, p.product_id, null::uuid, p.created_at, null, null, false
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
        || case when s.deducted > 0 then ' (advance deducted)' else '' end
        || case when sd.id is not null then ' · from Payout ' || sd.number else '' end,
      coalesce(sd.taken_by_name, sd.by_name, s.created_by_name),
      case when sd.id is not null then coalesce(sd.taken_by_id, sd.by_id) else s.created_by end,
      null::uuid, s.user_id, s.created_at, null, 'salaries', sd.id is not null
    from salary_payments s
    left join payout_draws sd on sd.id = s.payout_id
    where s.amount - s.deducted > 0
  ) book`;
  const inPeriod = period.from
    ? sql`book.day >= ${period.from}::date and book.day < ${period.to}::date`
    : sql`true`;
  const whose = by ? sql`book.by_user_id = ${by}` : sql`true`;
  const catWhere =
    cat === "in"
      ? sql`book.direction = 'in'`
      : cat === "out"
        ? sql`book.direction = 'out'`
        : cat === "payouts"
          ? sql`book.source = 'payout'`
          : SPEND_KINDS.some((kind) => kind.key === cat)
            ? sql`book.category = ${cat}`
            : missing
              ? sql`book.source = 'stock' and book.amount is null`
              : sql`true`;
  const where = sql`
    ${missing ? sql`true` : inPeriod}
    and ${catWhere}
    and ${whose}
    and ${q ? sql`book.purpose ilike ${likeTerm(q)}` : sql`true`}`;

  const [
    periodRows,
    kindRows,
    topRows,
    totalRows,
    rows,
    owners,
    purposes,
    [unpriced],
    bills,
    hands,
    monthly,
    salaries,
    adsSoFar,
    stockNow,
    costMonth,
    loose,
  ] = await Promise.all([
    db.execute<{ out: string; in: string }>(sql`
        select coalesce(sum(book.amount) filter (where book.direction = 'out'), 0) as out,
          coalesce(sum(book.amount) filter (where book.direction = 'in'), 0) as in
        from ${book} where ${inPeriod} and ${whose}`),
    db.execute<{ kind: SpendKind; lines: number; total: string }>(sql`
        select book.category as kind, count(*)::int as lines, coalesce(sum(book.amount), 0) as total
        from ${book}
        where ${inPeriod} and ${whose} and book.direction = 'out' and book.category is not null
        group by book.category`),
    db.execute<Row>(sql`
        select source, id, day, direction, amount, purpose, by_name, by_user_id, product_id, staff_id, pay,
          category, from_payout
        from (
          select book.source, book.id, book.day::text as day, book.direction, book.amount, book.purpose,
            book.by_name, book.by_user_id, book.product_id, book.staff_id, book.pay, book.category,
            book.from_payout,
            row_number() over (partition by book.category order by book.day desc, book.created_at desc) as place
          from ${book}
          where ${inPeriod} and ${whose} and book.direction = 'out' and book.category is not null
        ) ranked
        where place <= ${COLUMN_LINES}
        order by place`),
    listing
      ? db.execute<{ lines: number }>(
          sql`select count(*)::int as lines from ${book} where ${where}`,
        )
      : Promise.resolve([{ lines: 0 }]),
    listing
      ? db.execute<Row>(sql`
            select book.source, book.id, book.day::text as day, book.direction, book.amount,
              book.purpose, book.by_name, book.by_user_id, book.product_id, book.staff_id, book.pay, book.category,
              book.from_payout
            from ${book} where ${where}
            order by book.day desc, book.created_at desc
            limit ${PAGE_SIZE} offset ${(page - 1) * PAGE_SIZE}`)
      : Promise.resolve([] as Row[]),
    moneyPeople(),
    db.execute<{ purpose: string }>(sql`
        select purpose from transactions
        where bill_id is null and stock_purchase_id is null
        group by purpose order by count(*) desc, purpose limit 30`),
    db.execute<{ batches: number }>(sql`
        select count(*)::int as batches from stock_purchases where total_cost is null`),
    billsNow(timezone),
    moneyInHand(),
    db.execute<{
      id: string;
      name: string;
      amount: string;
      category: SpendKind;
      day_of_month: number;
      stopped: boolean;
    }>(sql`
        select id, name, amount, category, day_of_month, stopped_at is not null as stopped
        from recurring_costs order by stopped_at is not null, name`),
    salariesDue(dueKey, today),
    marketingSoFar(),
    stockUse(),
    monthlyBills(dueKey),
    openPayouts(timezone),
  ]);
  const sums = periodRows[0];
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
  // A line that was typed in can be opened to correct or delete it.
  const editOf = (row: Row) =>
    row.source === "manual" && !row.from_payout ? (
      <TransactionButton
        {...formProps}
        own={
          row.pay && billOf.get(row.pay)
            ? payBill(billOf.get(row.pay)!)
            : undefined
        }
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
            category: row.category ?? "misc",
          } satisfies Line
        }
      />
    ) : null;
  // Payouts nobody said what they paid: money that is out already, while the
  // bills or salaries it was for still stand here as to pay.
  const looseOn = (purpose: "stock" | "salaries") => {
    const found = loose.filter((one) => one.purpose === purpose);
    return { left: found.reduce((sum, one) => sum + one.left, 0), names: found.map((one) => one.number) };
  };
  const looseNote = (purpose: "stock" | "salaries") => {
    const { left, names } = looseOn(purpose);
    if (left < 0.01) return null;
    return (
      <Link
        href="/accounts/payouts#made"
        className="block rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900 hover:bg-amber-100"
        data-loose-payouts={purpose}
      >
        <b className="tabular-nums">{formatMoney(left, currency)}</b> was already taken for{" "}
        {purpose === "stock" ? "stock" : "salaries"} (Payout {names.join(", ")}).{" "}
        <span className="font-semibold underline">
          {purpose === "stock" ? "Say which bills it paid" : "Say whose salary it was"}
        </span>
        , so {purpose === "stock" ? "they are" : "it is"} not paid twice.
      </Link>
    );
  };
  const held = hands.reduce((sum, hand) => sum + hand.held, 0);
  const person = by ? hands.find((hand) => hand.id === by) : undefined;
  const salaryLeft = salaries.reduce((sum, one) => sum + one.left, 0);
  const salaryOpen = salaries.filter((one) => one.left >= 0.01);
  const adsTotal = adsSoFar.reduce((sum, one) => sum + one.amount, 0);
  const reinvest = stockNow.reduce((sum, one) => sum + one.soldCost, 0);
  const shelfCost = stockNow.reduce((sum, one) => sum + one.leftCost, 0);
  const stockLeft = stockNow.reduce((sum, one) => sum + one.left, 0);
  const stockSold = stockNow.reduce((sum, one) => sum + one.sold, 0);
  const noCost = stockNow.reduce((sum, one) => sum + one.unknown, 0);
  const dueLabel = `${MONTHS[dueMonth - 1]} ${dueYear}`;
  // A monthly cost's bill for the month shown: paid, due, or late.
  const costState = (cost: (typeof monthly)[number]) => {
    if (cost.stopped) return undefined;
    const bill = costMonth.get(cost.id);
    if (!bill) return undefined;
    const left = bill.total - bill.paid;
    if (left < 0.01) return { text: `Paid for ${MONTHS[dueMonth - 1].slice(0, 3)}`, tone: "paid" as const };
    return bill.day < today
      ? { text: `Late · was due ${dayLabel(bill.day)}`, tone: "late" as const }
      : { text: `Due ${dayLabel(bill.day)}`, tone: "due" as const };
  };
  const running = (kind: string) =>
    monthly
      .filter((cost) => cost.category === kind && !cost.stopped)
      .reduce((sum, cost) => sum + Number(cost.amount), 0);
  const percent = (part: number, whole: number) =>
    whole > 0 ? Math.round((part / whole) * 100) : 0;
  const spentAll = kindRows.reduce((sum, row) => sum + Number(row.total), 0);

  const href = (
    change: { cat?: string; p?: string; page?: number; by?: string },
    anchor = "",
  ) => {
    const next = { cat, p: period.key, page: 1, by, ...change };
    const query = new URLSearchParams();
    if (next.p !== periodOf("", today).key) query.set("p", next.p);
    if (next.cat) query.set("cat", next.cat);
    if (next.by) query.set("by", next.by);
    if (q) query.set("q", q);
    if (next.page > 1) query.set("page", String(next.page));
    const text = query.toString();
    return (text ? `/accounts/transactions?${text}` : "/accounts/transactions") + anchor;
  };
  // The month (or year) before and after.
  const before = stepOf(period, -1);
  const after = stepOf(period, 1);
  const afterIsFuture = after !== null && isFuture(after, today);
  const thisMonth = today.slice(0, 7);
  const thisYear = today.slice(0, 4);
  const segment = (on: boolean) =>
    "inline-flex items-center gap-1 rounded-full px-3 py-1 text-xs font-semibold " +
    (on
      ? "bg-brand text-white shadow-sm"
      : "text-stone-600 hover:bg-stone-100");
  const chip = (on: boolean) =>
    "rounded-full px-3 py-1.5 text-xs font-medium whitespace-nowrap " +
    (on
      ? "bg-brand text-white"
      : "bg-stone-200/70 text-stone-700 hover:bg-stone-200");
  const signed = (value: number) =>
    `${value < -0.005 ? "− " : ""}${formatMoney(Math.abs(value), currency)}`;
  const chosenKind = SPEND_KINDS.find((kind) => kind.key === cat);

  return (
    <>
      <Fresh at={builtAt()} />
      <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-2xl leading-tight font-extrabold tracking-tight">
            Transactions
          </h1>
          <p className="mt-0.5 text-xs text-stone-500">
            What was spent, on what, and what is still to pay.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <nav
            className="flex items-center gap-0.5 rounded-full border border-stone-200 bg-white p-1 shadow-sm"
            aria-label="Time shown"
            data-period-kind={period.kind}
          >
            <Link
              href={href({ p: thisMonth })}
              className={segment(period.kind === "month")}
            >
              Month
            </Link>
            <Link
              href={href({ p: thisYear })}
              className={segment(period.kind === "year")}
            >
              Year
            </Link>
            <Link
              href={href({ p: "all" })}
              className={segment(period.kind === "all")}
            >
              All time
            </Link>
          </nav>
          <TransactionButton {...formProps} />
        </div>
      </div>

      <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-4 xl:grid-cols-[18.5rem_minmax(0,1fr)]">
        <aside className="min-w-0 space-y-4 xl:sticky xl:top-3">
          <section className="card overflow-hidden text-sm" data-in-hand>
            <header className="flex items-start gap-3 px-4 pt-4">
              <span className="flex size-11 shrink-0 items-center justify-center rounded-full bg-brand-100 text-brand">
                <Wallet className="size-5" />
              </span>
              <div className="min-w-0">
                <h2 className="font-extrabold">Money in Hand</h2>
                <p className="text-xs text-stone-500">
                  Payouts taken to hold, less what was paid from them.
                </p>
              </div>
            </header>
            <p
              className={
                "px-4 pt-2 pb-3 text-right text-2xl font-extrabold tracking-tight tabular-nums " +
                (held < -0.005 ? "text-rose-700" : "")
              }
              data-held-big
            >
              {signed(held)}
            </p>
            <ul className="divide-y divide-stone-100 border-t border-stone-100">
              {hands.map((hand) => {
                const on = hand.id !== null && hand.id === by;
                const body = (
                  <>
                    <span className="flex items-baseline justify-between gap-2">
                      <span className="min-w-0 truncate font-semibold">
                        {hand.name}
                        {hand.other && hand.id && (
                          <span className="font-normal text-stone-500">
                            {" "}
                            (not an owner)
                          </span>
                        )}
                      </span>
                      <b
                        className={
                          "shrink-0 tabular-nums " +
                          (hand.held < -0.005 ? "text-rose-700" : "")
                        }
                        data-held
                      >
                        {signed(hand.held)}
                      </b>
                    </span>
                    <span className="block text-xs text-stone-500 tabular-nums">
                      Took {formatMoney(hand.taken, currency)}
                      {hand.received >= 0.005 && (
                        <> · received {formatMoney(hand.received, currency)}</>
                      )}{" "}
                      · paid {formatMoney(hand.paid, currency)}
                    </span>
                  </>
                );
                return (
                  <li key={hand.id ?? "gone"} data-hand={hand.name}>
                    {hand.id ? (
                      <Link
                        href={href({ by: on ? "" : hand.id })}
                        title={
                          on
                            ? "Show everyone again"
                            : `Show only ${hand.name}'s lines`
                        }
                        className={
                          "block px-4 py-2.5 " +
                          (on ? "bg-brand-50" : "hover:bg-stone-50")
                        }
                      >
                        {body}
                      </Link>
                    ) : (
                      <div className="px-4 py-2.5">{body}</div>
                    )}
                  </li>
                );
              })}
            </ul>
            <p
              className="grid grid-cols-2 gap-1.5 p-2 font-bold"
              data-held-total
            >
              <span className="rounded-lg bg-brand-50 px-3 py-2 text-center text-brand">
                All Together
              </span>
              <span
                className={
                  "rounded-lg bg-brand-50 px-3 py-2 text-center tabular-nums " +
                  (held < -0.005 ? "text-rose-700" : "text-brand")
                }
              >
                {signed(held)}
              </span>
            </p>
          </section>

          <section className="card overflow-hidden text-sm" data-bills>
            <header className="flex items-center gap-3 px-4 py-3">
              <span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-amber-100 text-amber-800">
                <Receipt className="size-4.5" />
              </span>
              <div className="min-w-0 flex-1">
                <h2 className="font-extrabold">Bills to pay</h2>
                <p
                  className="text-xs text-stone-500 tabular-nums"
                  data-bills-owed
                >
                  {toPay.length === 0
                    ? "Nothing left to pay."
                    : `${toPay.length} ${toPay.length === 1 ? "bill" : "bills"} · ${formatMoney(owed, currency)} left`}
                </p>
              </div>
              <BillButton today={today} currency={currency} />
            </header>
            {toPay.some((bill) => bill.kind === "stock") && looseNote("stock") && (
              <div className="px-3 pb-3">{looseNote("stock")}</div>
            )}
            {toPay.length > 0 && (
              <ul className="max-h-[30rem] divide-y divide-stone-100 overflow-y-auto border-t border-stone-100">
                {toPay.map((bill) => {
                  const done =
                    bill.total > 0
                      ? Math.min(
                          100,
                          Math.max(0, (bill.paid / bill.total) * 100),
                        )
                      : 0;
                  const Icon = bill.kind === "stock" ? Package : Receipt;
                  return (
                    <li
                      key={bill.key}
                      className="flex gap-3 px-4 py-2.5"
                      data-bill={bill.name}
                    >
                      <span
                        className={
                          "mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg " +
                          (bill.kind === "stock"
                            ? LOOK.stock.badge
                            : LOOK[bill.category].badge)
                        }
                      >
                        <Icon className="size-4" />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="flex items-start justify-between gap-2">
                          {bill.kind === "bill" ? (
                            <BillButton
                              bill={{
                                id: bill.id,
                                name: bill.name,
                                total: String(bill.total),
                                day: bill.day,
                                category: bill.category,
                              }}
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
                          <b className="shrink-0 tabular-nums" data-bill-left>
                            {formatMoney(leftOn(bill), currency)}
                          </b>
                        </span>
                        <span className="mt-0.5 flex items-center justify-between gap-2 text-xs text-stone-500">
                          <span className="whitespace-nowrap">
                            {dayText(bill.day)}
                          </span>
                          <TransactionButton {...formProps} preset={bill.key} />
                        </span>
                        {bill.paid >= 0.005 && (
                          <>
                            <span
                              className="mt-1 block h-1 overflow-hidden rounded-full bg-stone-200"
                              aria-hidden
                            >
                              <span
                                className="block h-full rounded-full bg-emerald-500"
                                style={{ width: `${done}%` }}
                              />
                            </span>
                            <span
                              className="mt-0.5 block text-xs text-stone-500 tabular-nums"
                              data-bill-paid
                            >
                              Paid {formatMoney(bill.paid, currency)} of{" "}
                              {formatMoney(bill.total, currency)}
                            </span>
                          </>
                        )}
                      </span>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        </aside>

        <div className="min-w-0 space-y-4">
          <dl data-account-totals className="grid gap-3 text-sm sm:grid-cols-3">
            {(
              [
                [
                  "Spent",
                  formatMoney(sums.out, currency),
                  `Everything paid in ${period.kind === "all" ? "all time" : period.label}`,
                  "text-rose-700",
                  CircleDollarSign,
                  "bg-rose-100 text-rose-700",
                  "out",
                ],
                [
                  "Received",
                  formatMoney(sums.in, currency),
                  "Payouts taken to hold, and money that came in",
                  "text-emerald-700",
                  ArrowUp,
                  "bg-emerald-100 text-emerald-700",
                  "in",
                ],
                [
                  "Still to pay",
                  formatMoney(owed + salaryLeft, currency),
                  `Bills, and ${dueLabel} salaries not paid yet`,
                  owed + salaryLeft >= 0.01 ? "text-amber-700" : "",
                  Receipt,
                  "bg-amber-100 text-amber-800",
                  "",
                ],
              ] as const
            ).map(([label, text, hint, tone, Icon, iconTone, target]) => {
              const body = (
                <>
                  <span
                    className={
                      "flex size-10 shrink-0 items-center justify-center rounded-full " +
                      iconTone
                    }
                  >
                    <Icon className="size-5" />
                  </span>
                  <div className="min-w-0">
                    <dt className="text-xs font-semibold text-stone-600">{label}</dt>
                    <dd className={"text-base font-extrabold tabular-nums " + tone}>
                      {text}
                    </dd>
                    <dd className="text-[0.7rem] leading-tight text-stone-500">{hint}</dd>
                  </div>
                </>
              );
              return target ? (
                <Link
                  key={label}
                  href={href({ cat: target }, "#book")}
                  title="Show the lines"
                  className="card flex items-center gap-3 px-4 py-3 hover:border-brand-200 hover:bg-brand-50/40"
                  data-total-link={label}
                >
                  {body}
                </Link>
              ) : (
                <div key={label} className="card flex items-center gap-3 px-4 py-3" data-total={label}>
                  {body}
                </div>
              );
            })}
          </dl>

          {unpriced.batches > 0 && !missing && (
            <p className="card border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
              {unpriced.batches} stock{" "}
              {unpriced.batches === 1 ? "purchase has" : "purchases have"} no
              amount yet, so it can&apos;t be paid here. Open the product and
              click the batch to type what it cost.{" "}
              <Link
                href="/accounts/transactions?cat=missing#book"
                className="font-semibold underline"
              >
                Show them
              </Link>
            </p>
          )}
          <section
            className="rounded-3xl border border-stone-200 bg-white/70 p-3 shadow-sm sm:p-4"
            data-spend-frame
          >
            <header className="mb-3 flex flex-wrap items-center justify-between gap-2 px-1">
              <div className="flex items-center gap-1">
                {before ? (
                  <Link
                    href={href({ p: before })}
                    aria-label="Before"
                    className="flex size-8 items-center justify-center rounded-full text-stone-500 hover:bg-stone-100"
                  >
                    <ChevronLeft className="size-4.5" />
                  </Link>
                ) : null}
                <h2
                  className="px-1 text-lg font-extrabold tracking-tight"
                  data-period-label
                >
                  {period.label}
                </h2>
                {after && !afterIsFuture ? (
                  <Link
                    href={href({ p: after })}
                    aria-label="After"
                    className="flex size-8 items-center justify-center rounded-full text-stone-500 hover:bg-stone-100"
                  >
                    <ChevronRight className="size-4.5" />
                  </Link>
                ) : null}
              </div>
              <p className="text-xs text-stone-500 tabular-nums" data-spent-all>
                Spent{person ? ` by ${person.name}` : ""}:{" "}
                <b className="text-stone-900">
                  {formatMoney(spentAll, currency)}
                </b>
              </p>
            </header>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-6">
              {SPEND_KINDS.map((kind) => {
                const look = LOOK[kind.key];
                const Icon = look.icon;
                const sum = kindRows.find((row) => row.kind === kind.key);
                const lines = sum?.lines ?? 0;
                const shown = topRows.filter(
                  (row) => row.category === kind.key,
                );
                const repeats = PAY_KINDS.some((one) => one === kind.key);
                const costs = monthly.filter(
                  (cost) => cost.category === kind.key,
                );
                return (
                  <section
                    key={kind.key}
                    className={
                      "flex min-h-[34rem] min-w-0 flex-col rounded-2xl border p-3 " +
                      look.card
                    }
                    data-kind={kind.key}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <span
                        className={
                          "flex size-9 items-center justify-center rounded-full " +
                          look.badge
                        }
                      >
                        <Icon className="size-4.5" />
                      </span>
                      {kind.key === "salaries" ? (
                        <Link
                          href="/staff"
                          data-kind-add="salaries"
                          aria-label="Pay a salary (on the Staff page)"
                          title="Pay a salary (on the Staff page)"
                          className="flex size-8 shrink-0 items-center justify-center rounded-full bg-white/80 text-stone-600 shadow-sm ring-1 ring-black/5 hover:bg-white hover:text-brand"
                        >
                          <Plus className="size-4" />
                        </Link>
                      ) : (
                        <TransactionButton {...formProps} addFor={kind.key} />
                      )}
                    </div>
                    <h3 className="mt-2 text-base font-extrabold">
                      {kind.label}
                    </h3>
                    <p className="text-xs text-stone-500">{kind.hint}</p>
                    {kind.key === "marketing" ? (
                      <>
                        <p
                          className="mt-2 text-lg font-extrabold text-stone-900 tabular-nums"
                          data-ads-so-far
                        >
                          {formatMoney(adsTotal, currency)}
                        </p>
                        <p className="text-xs text-stone-500">
                          Spent so far in all, as on Marketing Spend
                        </p>
                        <p className="mt-1 text-xs text-stone-500">
                          Paid in{" "}
                          {period.kind === "all" ? "all time" : period.label}:{" "}
                          <b className="text-stone-700 tabular-nums" data-kind-total>
                            {lines > 0
                              ? `− ${formatMoney(sum?.total ?? 0, currency)}`
                              : formatMoney(0, currency)}
                          </b>{" "}
                          ·{" "}
                          <span data-kind-lines>
                            {lines === 1 ? "1 payment" : `${lines} payments`}
                          </span>
                        </p>
                      </>
                    ) : (
                      <>
                        <p
                          className={
                            "mt-2 text-lg font-extrabold tabular-nums " +
                            (lines > 0 ? "text-rose-700" : "text-stone-400")
                          }
                          data-kind-total
                        >
                          {lines > 0
                            ? `− ${formatMoney(sum?.total ?? 0, currency)}`
                            : formatMoney(0, currency)}
                        </p>
                        <p className="text-xs text-stone-500" data-kind-lines>
                          {lines === 1 ? "1 payment" : `${lines} payments`}
                          {" in "}
                          {period.kind === "all" ? "all time" : period.label}
                        </p>
                      </>
                    )}
                    {kind.key === "salaries" && (
                      <div
                        className="mt-3 rounded-xl bg-black/[0.03] p-1.5"
                        data-salaries-due
                      >
                        <p className="flex items-center justify-between gap-2 px-1 pb-1 text-[0.7rem] font-bold tracking-wide text-stone-500 uppercase">
                          {dueLabel}
                          <span
                            className={
                              "normal-case tracking-normal tabular-nums " +
                              (salaryLeft >= 0.01 ? "text-amber-700" : "text-emerald-700")
                            }
                            data-salaries-left
                          >
                            {salaries.length === 0
                              ? ""
                              : salaryLeft >= 0.01
                                ? `${formatMoney(salaryLeft, currency)} to pay`
                                : "All paid"}
                          </span>
                        </p>
                        {looseNote("salaries") && <div className="pb-1.5">{looseNote("salaries")}</div>}
                        {salaries.length === 0 ? (
                          <p className="px-1 pb-0.5 text-xs text-stone-400">
                            No salaries on the staff profiles yet. Add a
                            salary and pay day on{" "}
                            <Link href="/staff" className="font-semibold underline">
                              Staff
                            </Link>
                            .
                          </p>
                        ) : (
                          <ul className="max-h-60 space-y-1 overflow-y-auto">
                            {salaries.map((one) => (
                              <li key={one.id}>
                                <Link
                                  href={`/staff/${one.id}`}
                                  title={
                                    one.state === "paid"
                                      ? `${one.name}: paid`
                                      : `Pay ${one.name}'s salary`
                                  }
                                  className="flex items-center gap-2 rounded-lg bg-white/70 px-2 py-1.5 text-xs hover:bg-white"
                                  data-salary-due={one.name}
                                  data-salary-state={one.state}
                                >
                                  <span className="min-w-0 flex-1">
                                    <span className="block truncate font-semibold text-stone-800">
                                      {one.name}
                                    </span>
                                    <span
                                      className={
                                        "block " +
                                        (one.state === "paid"
                                          ? "text-emerald-700"
                                          : one.state === "late"
                                            ? "font-semibold text-rose-700"
                                            : "text-stone-500")
                                      }
                                    >
                                      {one.state === "paid"
                                        ? one.advance >= 0.01
                                          ? "Covered by advances"
                                          : "Paid"
                                        : `${one.state === "late" ? "Late · was due" : "Due"} ${dayLabel(one.due)}`}
                                      {one.paid >= 0.01 && one.state !== "paid"
                                        ? ` · ${formatMoney(one.paid, currency)} paid`
                                        : ""}
                                      {one.advance >= 0.01 && one.state !== "paid"
                                        ? ` · ${formatMoney(one.advance, currency)} advance taken off`
                                        : ""}
                                    </span>
                                  </span>
                                  <b className="shrink-0 text-stone-900 tabular-nums">
                                    {formatMoney(
                                      one.state === "paid" ? one.paid + one.advance : one.left,
                                      currency,
                                    )}
                                  </b>
                                </Link>
                              </li>
                            ))}
                          </ul>
                        )}
                        {salaryOpen.length > 0 && (
                          <p className="px-1 pt-1 text-[0.7rem] text-stone-500">
                            Click a name to pay it on their profile.
                          </p>
                        )}
                      </div>
                    )}
                    {kind.key === "marketing" && (
                      <div
                        className="mt-3 rounded-xl bg-black/[0.03] p-1.5"
                        data-ads-list
                      >
                        <p className="flex items-center justify-between gap-2 px-1 pb-1 text-[0.7rem] font-bold tracking-wide text-stone-500 uppercase">
                          By product
                          <Link
                            href="/accounts/marketing"
                            className="normal-case tracking-normal text-emerald-800 hover:underline"
                            data-ads-update
                          >
                            Update
                          </Link>
                        </p>
                        {adsSoFar.length === 0 ? (
                          <p className="px-1 pb-0.5 text-xs text-stone-400">
                            Nothing yet. Click Update to type or paste what
                            was spent on each product.
                          </p>
                        ) : (
                          <ul className="max-h-60 space-y-1 overflow-y-auto">
                            {adsSoFar.map((one) => (
                              <li
                                key={one.productId ?? "general"}
                                className="rounded-lg bg-white/70 px-2 py-1.5 text-xs"
                                data-ads-line={one.product}
                              >
                                <span className="flex items-baseline justify-between gap-2">
                                  <span className="min-w-0 truncate font-semibold text-stone-800">
                                    {one.product}
                                    {one.sku && (
                                      <span className="font-normal text-stone-500">
                                        {" "}
                                        · {one.sku}
                                      </span>
                                    )}
                                  </span>
                                  <b className="shrink-0 text-stone-900 tabular-nums">
                                    {formatMoney(one.amount, currency)}
                                  </b>
                                </span>
                                <span
                                  className="mt-1 block h-1 overflow-hidden rounded-full bg-stone-200"
                                  aria-hidden
                                >
                                  <span
                                    className="block h-full rounded-full bg-emerald-500"
                                    style={{ width: `${percent(one.amount, adsTotal)}%` }}
                                  />
                                </span>
                              </li>
                            ))}
                          </ul>
                        )}
                      </div>
                    )}
                    {kind.key === "stock" && (
                      <div
                        className="mt-3 rounded-xl bg-black/[0.03] p-1.5"
                        data-stock-use
                      >
                        <p className="px-1 text-[0.7rem] font-bold tracking-wide text-stone-500 uppercase">
                          Stock now
                        </p>
                        <p className="px-1 text-xs text-stone-600" data-stock-use-sum>
                          {percent(stockSold, stockLeft + stockSold)}% sold ·{" "}
                          {stockLeft.toLocaleString("en")} pieces left (cost{" "}
                          {formatMoney(shelfCost, currency)})
                        </p>
                        <p
                          className="mt-1 rounded-lg bg-indigo-100/70 px-2 py-1.5 text-xs text-indigo-900"
                          data-stock-reinvest
                        >
                          Can go back into stock:{" "}
                          <b className="tabular-nums">{formatMoney(reinvest, currency)}</b>
                          <span className="block text-[0.7rem] text-indigo-800/80">
                            What the pieces sold so far cost to buy.
                            {noCost > 0 &&
                              ` ${noCost} sold ${noCost === 1 ? "piece has" : "pieces have"} no cost price, so it is more.`}
                          </span>
                        </p>
                        {stockNow.length === 0 ? (
                          <p className="px-1 pt-1 text-xs text-stone-400">No stock yet.</p>
                        ) : (
                          <ul className="mt-1 max-h-60 space-y-1 overflow-y-auto">
                            {stockNow.map((one) => {
                              const used = percent(one.sold, one.total);
                              return (
                                <li key={one.productId}>
                                  <Link
                                    href={`/inventory/${one.productId}`}
                                    className="block rounded-lg bg-white/70 px-2 py-1.5 text-xs hover:bg-white"
                                    data-stock-line={one.product}
                                  >
                                    <span className="flex items-baseline justify-between gap-2">
                                      <span className="min-w-0 truncate font-semibold text-stone-800">
                                        {one.product}
                                      </span>
                                      <b className="shrink-0 text-stone-900 tabular-nums">
                                        {used}% sold
                                      </b>
                                    </span>
                                    <span
                                      className="mt-1 block h-1 overflow-hidden rounded-full bg-stone-200"
                                      aria-hidden
                                    >
                                      <span
                                        className="block h-full rounded-full bg-indigo-500"
                                        style={{ width: `${used}%` }}
                                      />
                                    </span>
                                    <span className="mt-0.5 flex justify-between gap-2 text-stone-500 tabular-nums">
                                      <span>
                                        {one.sold} of {one.total} sold · {one.left} left
                                      </span>
                                      <span title="What the pieces sold cost to buy">
                                        {formatMoney(one.soldCost, currency)}
                                      </span>
                                    </span>
                                  </Link>
                                </li>
                              );
                            })}
                          </ul>
                        )}
                      </div>
                    )}
                    {repeats && (
                      <div
                        className="mt-3 rounded-xl bg-black/[0.03] p-1.5"
                        data-kind-recurring
                      >
                        <p className="flex items-center justify-between gap-2 px-1 pb-1 text-[0.7rem] font-bold tracking-wide text-stone-500 uppercase">
                          <span>
                            {kind.key === "subscriptions" ? "Running subscriptions" : "Every month"}
                            {running(kind.key) > 0 && (
                              <span
                                className="block normal-case tracking-normal font-semibold text-stone-600 tabular-nums"
                                data-recurring-month
                              >
                                {formatMoney(running(kind.key), currency)} a month
                              </span>
                            )}
                          </span>
                          <RecurringButton
                            kind={kind.key}
                            currency={currency}
                          />
                        </p>
                        {costs.length === 0 ? (
                          <p className="px-1 pb-0.5 text-xs text-stone-400">
                            Nothing monthly yet.
                          </p>
                        ) : (
                          <div className="space-y-1">
                            {costs.map((cost) => (
                              <RecurringButton
                                key={cost.id}
                                kind={kind.key}
                                currency={currency}
                                cost={
                                  {
                                    id: cost.id,
                                    name: cost.name,
                                    amount: cost.amount,
                                    category: cost.category,
                                    dayOfMonth: cost.day_of_month,
                                    stopped: cost.stopped,
                                  } satisfies Recurring
                                }
                                status={costState(cost)}
                              />
                            ))}
                          </div>
                        )}
                      </div>
                    )}
                    {shown.length === 0 ? (
                      <p className="mt-3 flex-1 text-xs text-stone-400">
                        Nothing paid in{" "}
                        {period.kind === "all" ? "the accounts" : period.label}{" "}
                        yet.
                      </p>
                    ) : (
                      <ul
                        className="mt-3 max-h-[26rem] min-h-0 flex-1 space-y-1 overflow-y-auto pr-0.5"
                        data-kind-list
                      >
                        {shown.map((row) => (
                          <li
                            key={row.source + row.id}
                            className="group flex items-start gap-1 rounded-lg px-1.5 py-1 text-xs hover:bg-white/80"
                            data-kind-line={row.purpose}
                          >
                            <span className="min-w-0 flex-1">
                              <span className="line-clamp-2 font-semibold text-stone-800">
                                {row.purpose}
                              </span>
                              <span className="flex items-baseline justify-between gap-2 text-stone-500">
                                {dayText(row.day)}
                                <b className="text-stone-900 tabular-nums">
                                  {formatMoney(row.amount ?? 0, currency)}
                                </b>
                              </span>
                            </span>
                            <span className="-mr-1 shrink-0 opacity-60 group-hover:opacity-100">
                              {editOf(row)}
                            </span>
                          </li>
                        ))}
                      </ul>
                    )}
                    {lines > shown.length && (
                      <Link
                        href={href({ cat: kind.key }, "#book")}
                        className={
                          "mt-2 flex items-center justify-center gap-1 rounded-full border bg-white/80 px-3 py-1.5 text-xs font-semibold " +
                          look.button
                        }
                        data-kind-all
                      >
                        All {lines} <ArrowRight className="size-3.5" />
                      </Link>
                    )}
                  </section>
                );
              })}
            </div>
          </section>

          {listing && (
            <section id="book" className="scroll-mt-4">
              <div className="mb-2 flex flex-wrap items-center gap-x-4 gap-y-2">
                <h2 className="text-base font-extrabold">
                  {chosenKind ? chosenKind.label : "Every line"}{" "}
                  <span className="text-sm font-semibold text-stone-500">
                    · {period.label}
                  </span>
                </h2>
                <Link
                  href={
                    period.key === periodOf("", today).key
                      ? "/accounts/transactions"
                      : `/accounts/transactions?p=${period.key}`
                  }
                  className="text-sm font-semibold text-brand hover:underline"
                  data-book-close
                >
                  Close the list
                </Link>
                <form className="ml-auto flex gap-2">
                  {period.key !== periodOf("", today).key && (
                    <input type="hidden" name="p" value={period.key} />
                  )}
                  {cat && <input type="hidden" name="cat" value={cat} />}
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
              <div
                className="m-slide mb-3 flex flex-wrap gap-1"
                data-account-kinds
              >
                {[
                  { key: "all", label: "All" },
                  { key: "out", label: "Spent" },
                  { key: "in", label: "Received" },
                  { key: "payouts", label: "Payouts" },
                  ...SPEND_KINDS.map((kind) => ({
                    key: kind.key as string,
                    label: kind.label,
                  })),
                ].map((option) => (
                  <Link
                    key={option.key}
                    href={href({ cat: option.key }, "#book")}
                    className={chip(
                      cat === option.key || (option.key === "all" && !cat),
                    )}
                  >
                    {option.label}
                  </Link>
                ))}
              </div>

              {by && (
                <p
                  className="card mb-3 flex flex-wrap items-center gap-2 border-brand-100 bg-brand-50 px-3 py-2 text-sm"
                  data-by-only
                >
                  Showing only {person?.name ?? "one person"}: the payouts they
                  took and what they paid.
                  <Link
                    href={href({ by: "" })}
                    className="ml-auto font-semibold text-brand hover:underline"
                  >
                    Show everyone
                  </Link>
                </p>
              )}
              {missing && (
                <p className="card mb-3 flex flex-wrap items-center gap-2 border-brand-100 bg-brand-50 px-3 py-2 text-sm">
                  Showing only stock purchases with no amount yet.
                  <Link
                    href="/accounts/transactions"
                    className="ml-auto font-semibold text-brand hover:underline"
                  >
                    Show everything
                  </Link>
                </p>
              )}

              {rows.length === 0 ? (
                <Empty
                  title={
                    q || cat || by
                      ? "Nothing found"
                      : `Nothing in ${period.label.toLowerCase() === "all time" ? "the accounts" : period.label} yet`
                  }
                >
                  {!q &&
                    !cat &&
                    !by &&
                    "Use Pay to record a bill paid, or anything else."}
                </Empty>
              ) : (
                <div className="card overflow-x-auto" data-transactions>
                  <table className="m-cards w-full text-sm tabular-nums">
                    <thead className="border-b border-stone-200">
                      <tr>
                        <th className="th w-px whitespace-nowrap">Date</th>
                        <th className="th w-px text-right whitespace-nowrap">
                          Amount
                        </th>
                        <th className="th">Purpose</th>
                        <th className="th w-px whitespace-nowrap">By</th>
                        <th className="th w-px" />
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-stone-100">
                      {rows.map((row) => {
                        const bill = row.pay ? billOf.get(row.pay) : undefined;
                        const left = bill ? leftOn(bill) : 0;
                        const kind = row.category
                          ? spendKind(row.category)
                          : null;
                        return (
                          <tr
                            key={row.source + row.id}
                            data-source={row.source}
                            className="hover:bg-stone-50"
                          >
                            <td
                              data-label="Date"
                              className="td whitespace-nowrap text-stone-600"
                            >
                              {dayText(row.day)}
                            </td>
                            <td
                              data-label="Amount"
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
                              {(row.source === "stock" ||
                                row.pay?.startsWith("stock:")) &&
                              row.product_id ? (
                                <Link
                                  href={`/inventory/${row.product_id}`}
                                  className="hover:text-brand hover:underline"
                                >
                                  {row.purpose}
                                </Link>
                              ) : row.source === "payout" ? (
                                <Link
                                  href="/accounts/payouts"
                                  className="hover:text-brand hover:underline"
                                >
                                  {row.purpose}
                                </Link>
                              ) : row.source === "salary" && row.staff_id ? (
                                <Link
                                  href={`/staff/${row.staff_id}`}
                                  className="hover:text-brand hover:underline"
                                >
                                  {row.purpose}
                                </Link>
                              ) : (
                                row.purpose
                              )}
                              {kind && (
                                <span
                                  className={
                                    "ml-1.5 inline-block rounded-full px-1.5 py-px align-middle text-[0.65rem] font-semibold " +
                                    LOOK[kind.key].badge
                                  }
                                  data-line-kind
                                >
                                  {kind.label}
                                </span>
                              )}
                              {bill && (
                                <span
                                  className="block text-xs font-normal text-stone-500"
                                  data-paid-of
                                >
                                  {left >= 0.01
                                    ? `Part payment: ${formatMoney(left, currency)} of ${formatMoney(bill.total, currency)} still to pay`
                                    : `Bill of ${formatMoney(bill.total, currency)}, paid in full`}
                                </span>
                              )}
                            </td>
                            <td
                              data-label="By"
                              className="td font-semibold whitespace-nowrap"
                            >
                              {row.by_name}
                            </td>
                            <td className="td text-right">
                              {row.source === "manual" && !row.from_payout && (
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
                                      pay:
                                        row.pay ??
                                        (row.direction === "in"
                                          ? "in"
                                          : "other"),
                                      category: row.category ?? "misc",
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
                total={totalRows[0].lines}
                href={(target) => href({ page: target })}
              />
            </section>
          )}
        </div>
      </div>
    </>
  );
}
