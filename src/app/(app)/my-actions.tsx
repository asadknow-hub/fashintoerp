"use client";

import { Banknote, Check, ClipboardList, Hand, ListTodo, LoaderCircle, Siren, TriangleAlert } from "lucide-react";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";
import { createPortal } from "react-dom";
import { IntentLink as Link } from "@/components/intent-link";
import type { MyAction } from "@/lib/my-actions";
import { acceptTicket } from "./tickets/actions";
import { ReportBox } from "./tickets/report-box";

// The "My Actions" button of the header: what is waiting on me, one line
// each. A ticket is accepted right here, and today's report on a ticket is
// written right here, in a pop-up; the rest opens where it is done.
export function MyActionsMenu({ actions }: { actions: MyAction[] }) {
  const [open, setOpen] = useState(false);
  const [openedAt, setOpenedAt] = useState("");
  const [reporting, setReporting] = useState<{ id: string; ticket: string; about: string } | null>(null);
  const [accepting, setAccepting] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [, work] = useTransition();
  const router = useRouter();
  const pathname = usePathname();
  const box = useRef<HTMLDivElement>(null);
  const shown = open && openedAt === pathname;
  const count = actions.reduce((sum, one) => sum + ("count" in one ? one.count : 1), 0);

  useEffect(() => {
    if (!shown) return;
    const outside = (event: MouseEvent) => {
      if (!box.current?.contains(event.target as Node)) setOpen(false);
    };
    const escape = (event: KeyboardEvent) => event.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", outside);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("mousedown", outside);
      document.removeEventListener("keydown", escape);
    };
  }, [shown]);

  const accept = (id: string) => {
    setError(null);
    setAccepting(id);
    work(async () => {
      const done = await acceptTicket(id).catch(() => ({ error: "That did not go through. Try again." }));
      setAccepting(null);
      if ("error" in done && done.error) return setError(done.error);
      router.refresh();
    });
  };
  const row = "flex w-full items-start gap-2.5 px-3 py-2.5 text-left text-sm hover:bg-stone-50";

  return (
    <div ref={box} className="relative" data-my-actions>
      <button
        type="button"
        aria-label="My Actions"
        aria-expanded={shown}
        data-my-actions-button
        onClick={() => {
          setOpenedAt(pathname);
          setOpen(!shown);
        }}
        className={
          "flex cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-sm font-semibold " +
          (count > 0 ? "border-brand/40 bg-brand-50 text-brand hover:bg-brand-100" : "border-stone-200 text-stone-700 hover:bg-stone-100")
        }
      >
        <ListTodo className="size-4" />
        <span className="max-sm:hidden">My Actions</span>
        {count > 0 && (
          <span data-my-actions-count className="rounded-full bg-brand px-1.5 text-[11px] leading-5 font-bold text-white tabular-nums">
            {count}
          </span>
        )}
      </button>
      {shown && (
        <div
          data-my-actions-panel
          onClick={(event) => {
            if ((event.target as HTMLElement).closest("a")) setOpen(false);
          }}
          className="card absolute top-full right-0 z-40 mt-1.5 w-80 overflow-hidden shadow-lg max-sm:fixed max-sm:inset-x-2 max-sm:top-14 max-sm:w-auto"
        >
          <p className="border-b border-stone-200 px-3 py-2 text-xs font-bold">Waiting on you</p>
          {actions.length === 0 && (
            <p className="px-3 py-4 text-sm text-stone-500" data-my-actions-none>
              Nothing right now. All done!
            </p>
          )}
          {error && (
            <p role="alert" className="border-b border-stone-200 px-3 py-2 text-xs font-semibold text-rose-700">
              {error}
            </p>
          )}
          <ul className="max-h-[70dvh] divide-y divide-stone-100 overflow-y-auto">
            {actions.map((one) => (
              <li key={"id" in one ? `${one.kind}-${one.id}` : one.kind} data-my-action={one.kind}>
                {one.kind === "accept" && (
                  <div className={row}>
                    <Hand className="mt-0.5 size-4 shrink-0 text-amber-600" />
                    <Link href={`/tickets?open=${one.id}`} className="min-w-0 flex-1">
                      <b>Accept {one.ticket}</b>
                      <span className="block truncate text-xs text-stone-500">{one.about}</span>
                    </Link>
                    <button
                      type="button"
                      data-my-action-accept={one.ticket}
                      disabled={accepting !== null}
                      onClick={() => accept(one.id)}
                      className="btn shrink-0 px-2.5 py-1 text-xs"
                    >
                      {accepting === one.id ? <LoaderCircle className="size-3.5 animate-spin" /> : <Check className="size-3.5" />}
                      Accept
                    </button>
                  </div>
                )}
                {one.kind === "report" && (
                  <button
                    type="button"
                    data-my-action-report={one.ticket}
                    onClick={() => {
                      setOpen(false);
                      setReporting(one);
                    }}
                    className={row + " cursor-pointer"}
                  >
                    <ClipboardList className="mt-0.5 size-4 shrink-0 text-sky-600" />
                    <span className="min-w-0 flex-1">
                      <b>Daily report: {one.ticket}</b>
                      <span className="block truncate text-xs text-stone-500">{one.about}</span>
                    </span>
                  </button>
                )}
                {one.kind === "late" && (
                  <Link href={`/tickets?open=${one.id}`} className={row} data-my-action-late={one.ticket}>
                    <TriangleAlert className="mt-0.5 size-4 shrink-0 text-rose-600" />
                    <span className="min-w-0 flex-1">
                      <b>{one.ticket}: its time is over</b>
                      <span className="block text-xs text-stone-500">Mark it as done, or ask for more time.</span>
                      <span className="block truncate text-xs text-stone-500">{one.about}</span>
                    </span>
                  </Link>
                )}
                {one.kind === "escalated" && (
                  <Link href="/riders" className={row}>
                    <Siren className="mt-0.5 size-4 shrink-0 text-rose-600" />
                    <span className="min-w-0 flex-1">
                      <b className="tabular-nums">{one.count}</b>{" "}
                      {one.count === 1 ? "order a rider escalated" : "orders riders escalated"}
                    </span>
                  </Link>
                )}
                {one.kind === "shopifyCancelled" && (
                  <Link href={one.count === 1 ? `/orders/${one.first}` : "/orders?shopify=cancelled"} className={row}>
                    <TriangleAlert className="mt-0.5 size-4 shrink-0 text-rose-600" />
                    <span className="min-w-0 flex-1">
                      <b className="tabular-nums">{one.count}</b>{" "}
                      {one.count === 1 ? "order cancelled in Shopify" : "orders cancelled in Shopify"}
                      <span className="block text-xs text-stone-500">Cancel {one.count === 1 ? "it" : "them"} here too.</span>
                    </span>
                  </Link>
                )}
                {one.kind === "cash" && (
                  <Link href="/riders" className={row}>
                    <Banknote className="mt-0.5 size-4 shrink-0 text-brand" />
                    <span className="min-w-0 flex-1">
                      <b className="tabular-nums">{one.count}</b>{" "}
                      {one.count === 1 ? "rider cash handover to confirm" : "rider cash handovers to confirm"}
                    </span>
                  </Link>
                )}
                {one.kind === "short" && (
                  <Link href="/riders#missing" className={row}>
                    <Banknote className="mt-0.5 size-4 shrink-0 text-rose-600" />
                    <span className="min-w-0 flex-1">
                      <b className="tabular-nums">{one.count}</b>{" "}
                      {one.count === 1 ? "order a rider took less cash for" : "orders riders took less cash for"}
                      <span className="block text-xs text-stone-500">Say if it was a discount or the rider owes it.</span>
                    </span>
                  </Link>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
      {reporting && (
        // Out of the header: a pop-up inside it would be held in its strip.
        createPortal(
          <ReportBox
            ticketId={reporting.id}
            name={reporting.ticket}
            about={reporting.about}
            onClose={() => setReporting(null)}
            onSaved={() => router.refresh()}
          />,
          document.body,
        )
      )}
    </div>
  );
}
