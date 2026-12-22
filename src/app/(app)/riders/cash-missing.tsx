"use client";

import { Banknote, BadgePercent, Bike } from "lucide-react";
import { useState, useTransition } from "react";
import { confirmBox } from "@/components/ask";
import { IntentLink as Link } from "@/components/intent-link";
import { formatMoney } from "@/lib/format";
import type { ShortDecision } from "@/lib/rider-short";
import { decideShort } from "./actions";

// "Cash missing": the delivered orders a rider took less for than the COD.
// An Owner says for each what the rest is; everyone else of the office sees
// the list.
export type Missing = {
  id: string;
  name: string;
  rider: string;
  customer: string;
  when: string;
  cod: number;
  cash: number;
  missing: number;
  // What the rider said ("The customer did not have it all").
  why: string | null;
  // The rider still has an account their cash is counted on.
  canOwe: boolean;
};

const answers: { key: ShortDecision; label: string; icon: typeof Bike; title: string }[] = [
  { key: "discount", label: "Discount", icon: BadgePercent, title: "A lower price was agreed" },
  { key: "paid", label: "Paid to us", icon: Banknote, title: "The customer paid the rest to the office, by bank transfer for example" },
  { key: "owes", label: "Rider owes it", icon: Bike, title: "The rider has to give it to the office" },
];

export function CashMissing({ list, currency, decides }: { list: Missing[]; currency: string; decides: boolean }) {
  return (
    <ul className="divide-y divide-stone-100" data-cash-missing>
      {list.map((one) => (
        <MissingLine key={one.id} one={one} currency={currency} decides={decides} />
      ))}
    </ul>
  );
}

function MissingLine({ one, currency, decides }: { one: Missing; currency: string; decides: boolean }) {
  const [saving, work] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const money = (value: number) => formatMoney(value, currency);
  const decide = async (decision: ShortDecision) => {
    setError(null);
    const sure = await confirmBox(
      decision === "discount"
        ? `Was ${money(one.missing)} less agreed with ${one.customer}?\n\nThe COD of ${one.name} becomes ${money(one.cash)}, and the sale counts as that.`
        : decision === "paid"
          ? `Did ${one.customer} pay the ${money(one.missing)} to the office another way?\n\nThe sale of ${one.name} counts in full, and ${one.rider} owes nothing. It is in the profit already: don't type it on Transactions as money received as well.`
          : `Does ${one.rider} owe the ${money(one.missing)} of ${one.name}?\n\nIt counts as cash with ${one.rider}, and comes with the next cash they give.`,
      { title: `${one.name}: ${money(one.missing)} missing`, yes: "Yes" },
    );
    if (!sure) return;
    work(async () => {
      const outcome = await decideShort(one.id, decision, one.missing).catch(() => ({
        error: "It could not be saved. Check the connection and try again.",
      }));
      if (outcome?.error) setError(outcome.error);
    });
  };
  return (
    <li className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-2.5 text-sm" data-missing={one.name}>
      <div className="min-w-0 flex-1 basis-64">
        <Link href={`/orders/${one.id}`} className="font-bold text-brand hover:underline">
          {one.name}
        </Link>{" "}
        {one.customer}
        <span className="block text-xs text-stone-600">
          {one.rider} took {money(one.cash)} of {money(one.cod)}
          {one.when ? ` · ${one.when}` : ""}
        </span>
        <span className="block text-xs text-stone-600" data-missing-why>
          {one.why ? `“${one.why}”` : "No reason was given."}
        </span>
      </div>
      <b className="text-rose-700 tabular-nums" data-missing-amount>
        {money(one.missing)}
      </b>
      {decides && (
        <div className="flex flex-wrap gap-1.5 max-sm:w-full">
          {answers
            .filter((answer) => answer.key !== "owes" || one.canOwe)
            .map((answer) => (
              <button
                key={answer.key}
                type="button"
                title={answer.title}
                disabled={saving}
                onClick={() => decide(answer.key)}
                data-missing-answer={answer.key}
                className="btn-secondary btn-sm"
              >
                <answer.icon className="size-3.5" /> {answer.label}
              </button>
            ))}
        </div>
      )}
      {error && (
        <p role="alert" className="w-full text-xs font-semibold text-rose-700" data-missing-error>
          {error}
        </p>
      )}
    </li>
  );
}
