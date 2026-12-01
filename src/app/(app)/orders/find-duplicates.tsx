"use client";

import { CopyCheck, LoaderCircle } from "lucide-react";
import { useState, useTransition } from "react";
import { IntentLink as Link } from "@/components/intent-link";
import { Modal } from "@/components/modal";
import { type DuplicateGroup, findDuplicates, notDuplicates } from "./actions";

const kinds = {
  same: {
    label: "Same customer, same items",
    hint: "Almost certainly one order entered twice.",
    look: "bg-rose-100 text-rose-800",
  },
  day: {
    label: "Same customer, same day",
    hint: "Different items, taken within a day of each other: possibly the same order.",
    look: "bg-amber-100 text-amber-900",
  },
} as const;

// "Find Duplicates": looks through the orders for ones that seem to be the
// same order entered twice, and lists them side by side. Each can be opened
// (to cancel the extra one), or the group can be called different orders,
// after which it is not shown again.
export function FindDuplicates() {
  const [open, setOpen] = useState(false);
  const [groups, setGroups] = useState<DuplicateGroup[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [looking, look] = useTransition();
  const [marking, mark] = useTransition();

  const find = () =>
    look(async () => {
      setError(null);
      try {
        setGroups(await findDuplicates());
      } catch {
        setError("The orders could not be looked through. Check the connection and try again.");
      }
    });

  return (
    <>
      <button
        type="button"
        data-find-duplicates
        onClick={() => {
          setOpen(true);
          setGroups(null);
          find();
        }}
        className="btn-secondary shrink-0 whitespace-nowrap"
      >
        <CopyCheck className="size-4" /> Find Duplicates
      </button>
      {open && (
        <Modal
          title="Possible duplicate orders"
          subtitle="Orders of the last 90 days that look like the same order entered twice"
          onClose={() => setOpen(false)}
          wide
        >
          <div className="max-h-[70dvh] space-y-3 overflow-y-auto p-4 text-sm" data-duplicates>
            {error && (
              <p role="alert" className="font-semibold text-rose-700">
                {error}
              </p>
            )}
            {groups === null && !error && (
              <p className="flex items-center gap-2 py-6 text-stone-600" data-duplicates-looking>
                <LoaderCircle className="size-4 animate-spin" /> Looking through the orders…
              </p>
            )}
            {groups?.length === 0 && (
              <p className="py-6 text-center text-stone-600" data-duplicates-none>
                No duplicates found. Every order of the last 90 days looks like an order of its own.
              </p>
            )}
            {groups && groups.length > 0 && (
              <p className="text-xs text-stone-600" data-duplicates-count>
                {groups.length} {groups.length === 1 ? "group" : "groups"} to look at. Open the extra
                order to cancel it, or say they are different orders.
              </p>
            )}
            {groups?.map((group) => {
              const kind = kinds[group.kind];
              const ids = group.orders.map((order) => order.id);
              return (
                <section
                  key={ids.join()}
                  data-duplicate-group={group.kind}
                  className="overflow-hidden rounded-xl border border-stone-200"
                >
                  <header className="flex flex-wrap items-center gap-x-2 gap-y-1 bg-stone-50 px-3 py-2">
                    <span className={"rounded-full px-2 py-0.5 text-[11px] font-bold " + kind.look}>
                      {kind.label}
                    </span>
                    <b className="min-w-0 truncate">{group.customer}</b>
                    {group.phone && <span className="text-xs text-stone-600">{group.phone}</span>}
                    <button
                      type="button"
                      data-not-duplicates
                      disabled={marking}
                      onClick={() =>
                        mark(async () => {
                          const result = await notDuplicates(ids);
                          if (result?.error) setError(result.error);
                          else setGroups((now) => now?.filter((other) => other !== group) ?? null);
                        })
                      }
                      className="btn-secondary btn-sm ml-auto whitespace-nowrap"
                    >
                      These are different orders
                    </button>
                    <span className="w-full text-[11px] text-stone-500">{kind.hint}</span>
                  </header>
                  <ul className="divide-y divide-stone-100">
                    {group.orders.map((order) => (
                      <li
                        key={order.id}
                        data-duplicate-order={order.name}
                        className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 px-3 py-2"
                      >
                        <Link
                          href={`/orders/${order.id}`}
                          onClick={() => setOpen(false)}
                          className="font-bold text-brand tabular-nums hover:underline"
                        >
                          {order.name}
                        </Link>
                        <span className="rounded-full bg-stone-100 px-2 py-0.5 text-[11px] font-semibold text-stone-700">
                          {order.status}
                        </span>
                        <span className="text-xs text-stone-600">
                          {order.when}
                          {order.by ? ` · by ${order.by}` : ""}
                        </span>
                        <b className="ml-auto whitespace-nowrap tabular-nums">{order.cod}</b>
                        <span className="w-full text-xs text-stone-700">
                          {order.items}
                          {order.place ? ` · ${order.place}` : ""}
                        </span>
                      </li>
                    ))}
                  </ul>
                </section>
              );
            })}
          </div>
          <footer className="flex items-center gap-2 border-t border-stone-200 bg-stone-50 px-4 py-3">
            <button type="button" onClick={find} disabled={looking} className="btn-secondary">
              {looking ? "Looking…" : "Look again"}
            </button>
            <button type="button" onClick={() => setOpen(false)} className="btn ml-auto px-5">
              Close
            </button>
          </footer>
        </Modal>
      )}
    </>
  );
}
