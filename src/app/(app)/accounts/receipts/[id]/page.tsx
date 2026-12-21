import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { BackButton } from "@/components/back-button";
import { IntentLink as Link } from "@/components/intent-link";
import { notFound } from "next/navigation";
import { Badge } from "@/components/ui";
import { db } from "@/db";
import {
  customers,
  deliveryCompanies,
  deliveryReceiptLines,
  deliveryReceipts,
  orders,
} from "@/db/schema";
import { requireOwner } from "@/lib/auth";
import { formatDate, formatDateTime, formatMoney, isUuid, orderName } from "@/lib/format";
import {
  eventAt,
  expected,
  type Issue,
  judgeLines,
  nameOf,
  owedWhere,
  settled,
  type Verdict,
} from "@/lib/receipts";
import { mediaMode } from "@/lib/media";
import { getPrefs } from "@/lib/settings";
import { moneyHolders } from "@/lib/in-hand";
import { CopyButton } from "@/components/copy-button";
import { ReceiptControls } from "../receipt-controls";
import { type SettleRow, SettleTable, type Tone } from "../settle-table";
import { Fresh } from "@/components/fresh";
import { builtAt, heldPage } from "@/lib/page-life";

const toneOf: Record<Verdict, Tone> = {
  match: "green",
  mark: "blue",
  differs: "amber",
  check: "red",
  missing: "red",
};
const dayText = (day: string | null) =>
  day
    ? new Date(day + "T00:00:00Z").toLocaleDateString("en-US", {
        timeZone: "UTC",
        month: "short",
        day: "numeric",
        year: "numeric",
      })
    : "—";

// One statement from a delivery company, line by line, next to the orders.
// Before it is accepted the comparison is worked out afresh each time the
// page is opened; afterwards each line shows what it was found to be.
export default async function ReceiptPage({ params }: PageProps<"/accounts/receipts/[id]">) {
  "use cache: private";
  heldPage();
  const [, { id }, { currency, timezone }] = await Promise.all([requireOwner(), params, getPrefs()]);
  if (!isUuid(id)) notFound();
  const [receipt] = await db
    .select({ receipt: deliveryReceipts, company: deliveryCompanies.name })
    .from(deliveryReceipts)
    .innerJoin(deliveryCompanies, eq(deliveryCompanies.id, deliveryReceipts.companyId))
    .where(eq(deliveryReceipts.id, id));
  if (!receipt) notFound();
  const statement = receipt.receipt;
  const accepted = statement.acceptedAt !== null;
  const people = await moneyHolders();
  const lines = await db
    .select()
    .from(deliveryReceiptLines)
    .where(eq(deliveryReceiptLines.receiptId, id))
    .orderBy(asc(deliveryReceiptLines.sr));

  // The orders the lines are for: found afresh by FO number while the
  // statement is still to be checked, as recorded once it was accepted.
  const live = accepted ? [] : await judgeLines(db, { id, companyId: statement.companyId }, lines);
  const liveOf = new Map(live.map((row) => [row.line.id, row]));
  const recorded = accepted
    ? await db
        .select({ id: orders.id, number: orders.number, ref: orders.trackingNumber })
        .from(orders)
        .where(
          inArray(
            orders.id,
            lines.flatMap((line) => (line.orderId ? [line.orderId] : [])).concat(id),
          ),
        )
    : [];
  const liveIds = live.flatMap((row) => (row.order ? [row.order.id] : []));

  type Row = SettleRow & {
    verdict: Verdict;
    fixes: number;
    marks: boolean;
    issue: Issue | null;
    tracking: string | null;
  };
  const rows: Row[] = lines.map((line): Row => {
    const base = {
      key: line.id,
      who: [line.consignee, line.phone].filter(Boolean).join(" · "),
      day: line.day ? dayText(line.day).replace(/, \d{4}$/, "") : "—",
      status: line.status,
      cod: Number(line.cod),
      charges: Number(line.charges),
      settle: Number(line.toSettle),
      tracking: line.tracking,
    };
    if (accepted) {
      const order = recorded.find((row) => row.id === line.orderId);
      const verdict = (line.outcome ?? "check") as Verdict;
      const open = verdict === "check" || verdict === "missing";
      const claim = open ? Number(line.claim ?? 0) : 0;
      return {
        ...base,
        ref: order ? orderName(order.ref, order.number) : line.ref,
        href: order ? `/orders/${order.id}` : null,
        tone: toneOf[verdict],
        notes: line.note ? [line.note] : [],
        verdict,
        fixes: 0,
        marks: false,
        issue: open ? (line.issue as Issue | null) : null,
        money: {
          claim,
          canOkay: open && (line.issue === "short" || line.issue === "over"),
          okayedBy: line.okayedByName,
          canUndoOkay: false,
          canSort: claim > 0,
          sortedBy: line.sortedAt ? (line.sortedByName ?? "someone") : null,
        },
        // A line that never found its order can still be given one.
        link:
          verdict === "missing" || line.linkedRef
            ? { stated: line.ref, byHand: !!line.linkedRef, open: verdict === "missing", canClear: false, final: true }
            : undefined,
      };
    }
    const judged = liveOf.get(line.id)!;
    const order = judged.order;
    return {
      ...base,
      ref: order ? nameOf(order) : line.ref,
      href: order ? `/orders/${order.id}` : null,
      tone: toneOf[judged.verdict],
      notes: judged.notes,
      verdict: judged.verdict,
      fixes: judged.verdict === "differs" ? 1 : 0,
      marks: !!(judged.fix.deliver || judged.fix.cancel),
      issue: judged.issue,
      money: {
        claim: judged.claim,
        canOkay: judged.issue === "short" || judged.issue === "over",
        okayedBy: line.okayedByName,
        canUndoOkay: line.okayedAt !== null,
        canSort: false,
        sortedBy: null,
      },
      link:
        judged.verdict === "missing" || line.linkedRef
          ? { stated: line.ref, byHand: !!line.linkedRef, open: true, canClear: !!line.linkedRef }
          : undefined,
    };
  });
  // What there is to ask the company for: lines that take money they
  // should not, not yet paid back.
  const why: Record<Issue, string> = {
    double: "already billed before",
    short: "less COD reported than the order says",
    over: "charged more than was agreed",
    missing: "not one of our orders",
  };
  const claims = rows.flatMap((row) =>
    row.issue && row.money && row.money.claim > 0 && !row.money.sortedBy
      ? [{ key: row.key, ref: row.ref, tracking: row.tracking, why: why[row.issue], amount: row.money.claim }]
      : [],
  );
  const claimTotal = claims.reduce((sum, one) => sum + one.amount, 0);
  const claimText =
    `Statement ${statement.invoiceNo}: please check these lines.\n` +
    claims
      .map(
        (one) =>
          `- ${one.ref}${one.tracking ? ` (${one.tracking})` : ""}: ${one.why}, ${formatMoney(one.amount, currency)}`,
      )
      .join("\n") +
    `\nTotal: ${formatMoney(claimTotal, currency)}`;
  const count = (verdicts: Verdict[]) => rows.filter((row) => verdicts.includes(row.verdict)).length;
  const added = rows.reduce((sum, row) => sum + row.settle, 0);

  // Orders of this company whose delivery, return or cancellation falls in
  // the statement's period, still owed, and not on it: possibly forgotten.
  const onIt = lines.flatMap((line) => (line.orderId ? [line.orderId] : [])).concat(liveIds);
  const eventDay = sql`(${eventAt} at time zone ${timezone})::date`;
  const today = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
  const left =
    statement.periodFrom && statement.periodTo
      ? await db
          .select({
            id: orders.id,
            number: orders.number,
            ref: orders.trackingNumber,
            customer: customers.name,
            at: eventAt,
            owed: sql<string>`${expected} - ${settled}`,
          })
          .from(orders)
          .innerJoin(customers, eq(customers.id, orders.customerId))
          .where(
            and(
              owedWhere(statement.companyId),
              sql`${eventDay} between ${statement.periodFrom}::date and ${statement.periodTo}::date`,
              onIt.length ? sql`${orders.id} not in (${sql.join(onIt.map((one) => sql`${one}::uuid`), sql`, `)})` : undefined,
            ),
          )
          .orderBy(asc(eventAt))
          .limit(200)
      : [];

  const fact = "flex flex-col rounded-lg bg-white px-3 py-2";
  return (
    <div className="space-y-4" data-receipt>
      <Fresh at={builtAt()} />
      <div>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <BackButton href="/accounts/receipts" label="Back to delivery receipts" />
          <h1 className="text-xl font-extrabold tracking-tight">Statement {statement.invoiceNo}</h1>
          {!accepted ? (
            <Badge tone="amber">To check</Badge>
          ) : statement.receivedAt ? (
            <Badge tone="green">Money received</Badge>
          ) : (
            <Badge tone="blue">Accepted · money not in yet</Badge>
          )}
          <div className="ml-auto">
            <ReceiptControls
              id={statement.id}
              invoiceNo={statement.invoiceNo}
              accepted={accepted}
              paid={statement.receivedAt !== null}
              toMark={rows.filter((row) => row.marks).length}
              toCorrect={rows.reduce((sum, row) => sum + row.fixes, 0)}
              toCheck={count(["check", "missing"])}
              total={formatMoney(statement.statedTotal, currency)}
              today={today}
              mode={mediaMode()}
              payment={
                statement.receivedAt
                  ? {
                      day: statement.receivedOn,
                      method: statement.paymentMethod,
                      proofUrl: statement.proofUrl,
                      amount: statement.receivedAmount,
                      holderId: statement.heldById,
                      holder: statement.heldByName,
                    }
                  : null
              }
              people={people}
            />
          </div>
        </div>
      </div>

      <dl
        data-receipt-facts
        className="grid gap-px overflow-hidden rounded-xl border border-stone-200 bg-stone-200 text-sm sm:grid-cols-2 lg:grid-cols-5"
      >
        {[
          ["From", receipt.company],
          ["Statement date", dayText(statement.invoiceDate)],
          [
            "Settlement period",
            statement.periodFrom && statement.periodTo
              ? `${dayText(statement.periodFrom)} – ${dayText(statement.periodTo)}`
              : "—",
          ],
          ["Shipments", String(lines.length)],
          ["Net total they pay", formatMoney(statement.statedTotal, currency)],
        ].map(([label, value]) => (
          <div key={label} className={fact}>
            <dt className="text-xs text-stone-500">{label}</dt>
            <dd className="font-bold tabular-nums">{value}</dd>
          </div>
        ))}
      </dl>

      <p className="text-xs text-stone-500">
        Uploaded by {statement.uploadedByName} on {formatDateTime(statement.createdAt, timezone)}
        {statement.acceptedAt &&
          ` · accepted by ${statement.acceptedByName ?? "—"} on ${formatDateTime(statement.acceptedAt, timezone)}`}
        {statement.receivedAt &&
          ` · money received ${statement.receivedOn ? dayText(statement.receivedOn) : formatDate(statement.receivedAt, timezone)}` +
            (statement.paymentMethod ? ` by ${statement.paymentMethod === "cash" ? "cash" : "bank transfer"}` : "")}
        {statement.receivedAt && statement.proofUrl && (
          <>
            {" · "}
            <a
              href={statement.proofUrl}
              target="_blank"
              rel="noreferrer"
              data-proof-link
              className="font-semibold text-brand hover:underline"
            >
              receipt proof
            </a>
          </>
        )}
        {Math.abs(added - Number(statement.statedTotal)) > 0.05 &&
          ` · its lines add up to ${formatMoney(added, currency)}`}
      </p>

      {!accepted && (
        <p
          data-receipt-plan
          className="card border-brand-100 bg-brand-50 px-3 py-2.5 text-sm"
        >
          <b>{count(["match"])}</b> {count(["match"]) === 1 ? "line matches" : "lines match"} your
          orders. Accepting marks <b>{rows.filter((row) => row.marks).length}</b>{" "}
          {rows.filter((row) => row.marks).length === 1 ? "order" : "orders"} for you and takes{" "}
          <b>{rows.reduce((sum, row) => sum + row.fixes, 0)}</b> of their figures where yours differ.{" "}
          <b>{count(["check", "missing"])}</b> {count(["check", "missing"]) === 1 ? "line needs" : "lines need"}{" "}
          you to look and {count(["check", "missing"]) === 1 ? "is" : "are"} left as {count(["check", "missing"]) === 1 ? "it is" : "they are"}.
          Nothing has been changed yet.
        </p>
      )}

      {claims.length > 0 && (
        <section className="card border-rose-300 bg-rose-50 p-3 text-sm" data-receipt-claims>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <h2 className="font-bold text-rose-950">
              To ask {receipt.company} about: <span data-claim-total>{formatMoney(claimTotal, currency)}</span>
            </h2>
            <span className="text-xs text-rose-900">
              {claims.length} {claims.length === 1 ? "line takes" : "lines take"} money they should not.
              Copy the list and send it to them
              <CopyButton text={claimText} label="list to send them" />
            </span>
          </div>
          <ul className="mt-2 grid gap-x-6 gap-y-0.5 text-xs tabular-nums sm:grid-cols-2">
            {claims.map((one) => (
              <li key={one.key} className="flex items-baseline justify-between gap-2">
                <span className="min-w-0">
                  <b>{one.ref}</b>
                  {one.tracking ? ` · ${one.tracking}` : ""} · {one.why}
                </span>
                <b className="shrink-0">{formatMoney(one.amount, currency)}</b>
              </li>
            ))}
          </ul>
          <p className="mt-2 text-xs text-rose-900">
            {accepted
              ? "When they pay one back, press “They paid it back” on its line below."
              : "These stay open after you accept the statement, until each one is sorted."}
          </p>
        </section>
      )}

      <SettleTable
        rows={rows.map((row) => ({
          key: row.key,
          ref: row.ref,
          href: row.href,
          who: row.who,
          day: row.day,
          status: row.status,
          cod: row.cod,
          charges: row.charges,
          settle: row.settle,
          tone: row.tone,
          notes: row.notes,
          link: row.link,
          money: row.money,
        }))}
        currency={currency}
        compared
        markedWord={accepted ? "Was marked" : "Will be marked"}
      />

      {left.length > 0 && (
        <section className="card border-amber-300 bg-amber-50 p-3 text-sm" data-receipt-left>
          <h2 className="font-bold text-amber-950">
            {left.length} {left.length === 1 ? "order" : "orders"} from this period{" "}
            {left.length === 1 ? "is" : "are"} not on this statement
          </h2>
          <p className="text-xs text-amber-900">
            You have {left.length === 1 ? "it" : "them"} as delivered, returned or charged between{" "}
            {dayText(statement.periodFrom)} and {dayText(statement.periodTo)}, and nothing has settled{" "}
            {left.length === 1 ? "it" : "them"} yet. {left.length === 1 ? "It stays" : "They stay"} under
            “What they owe us”.
          </p>
          <ul className="mt-2 grid gap-x-6 gap-y-0.5 text-xs tabular-nums sm:grid-cols-2 lg:grid-cols-3">
            {left.map((order) => (
              <li key={order.id} className="flex items-baseline justify-between gap-2">
                <span className="min-w-0 truncate">
                  <Link href={`/orders/${order.id}`} className="font-bold text-brand underline">
                    {orderName(order.ref, order.number)}
                  </Link>{" "}
                  · {order.customer}
                  {order.at ? ` · ${formatDate(new Date(order.at), timezone)}` : ""}
                </span>
                <b className="shrink-0">{formatMoney(order.owed, currency)}</b>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
