"use client";

import { Barcode, Check, ExternalLink, LoaderCircle, Pencil } from "lucide-react";
import { useState, useTransition } from "react";
import { Modal } from "@/components/modal";
import { createOwnAwb, type OwnAwbState, ownAwbState, saveShipper } from "./own-awb-actions";

type Row = OwnAwbState["orders"][number];

// One order of the list, with its tick.
function Line({ order, ticked, onTick }: { order: Row; ticked: boolean; onTick: (on: boolean) => void }) {
  return (
    <li data-own-awb-order={order.name}>
      <label className="flex cursor-pointer items-start gap-3 px-3 py-2 hover:bg-brand-50/50">
        <input
          type="checkbox"
          aria-label={`Order ${order.name}`}
          checked={ticked}
          onChange={(event) => onTick(event.target.checked)}
          className="mt-0.5 size-4 shrink-0 cursor-pointer accent-[#5b4fd9]"
        />
        <span className="min-w-0 flex-1">
          <span className="flex flex-wrap items-baseline gap-x-2">
            <b className="text-brand tabular-nums">{order.name}</b>
            <span className="font-semibold">{order.customer}</span>
            <span className="text-xs text-stone-600">{order.place || "no area"}</span>
            <b className="ml-auto whitespace-nowrap tabular-nums">{order.cod}</b>
          </span>
          <span className="block truncate text-xs text-stone-600">{order.items || "—"}</span>
          <span className="mt-0.5 flex flex-wrap items-center gap-x-3 text-xs">
            <span className="font-mono text-[11px] text-stone-500">{order.awb}</span>
            {order.made && (
              <span data-own-awb-made className="flex items-center gap-1 font-semibold text-emerald-700">
                <Check className="size-3.5 shrink-0" /> Label made {order.made}
                {order.madeBy ? ` by ${order.madeBy}` : ""}
              </span>
            )}
          </span>
        </span>
      </label>
    </li>
  );
}

// "Create AWB" on the Order Board: our own airway bills (the label on the
// parcel), for the orders our own riders deliver. Tick the orders, and their
// labels open in a new tab, ready to print.
export function CreateAwb() {
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<OwnAwbState | null>(null);
  const [error, setError] = useState<string | null>(null);
  // What was just made: how many labels, and where they are.
  const [made, setMade] = useState<{ count: number; url: string; opened: boolean } | null>(null);
  const [on, setOn] = useState<Set<string>>(new Set());
  // The shipper's phone and address, while they are being typed.
  const [editing, setEditing] = useState(false);
  const [phone, setPhone] = useState("");
  const [address, setAddress] = useState("");
  const [working, work] = useTransition();

  // `fresh` starts the ticks over: every order with a rider that has no
  // label yet.
  const load = (fresh: boolean) =>
    work(async () => {
      try {
        const next = await ownAwbState();
        setState(next);
        setPhone(next.shipper.phone);
        setAddress(next.shipper.address);
        if (fresh) {
          setOn(new Set(next.orders.filter((order) => order.rider && !order.made).map((order) => order.id)));
          setEditing(next.canEdit && !next.shipper.phone);
        }
      } catch {
        setError("The orders could not be loaded. Check the connection and try again.");
      }
    });
  const show = () => {
    setOpen(true);
    setState(null);
    setError(null);
    setMade(null);
    load(true);
  };

  const list = state?.orders ?? [];
  const groups = [
    { key: "riders", title: "With our riders", orders: list.filter((order) => order.rider) },
    { key: "new", title: "New orders", orders: list.filter((order) => !order.rider) },
  ].filter((group) => group.orders.length > 0);
  const ticked = list.filter((order) => on.has(order.id));
  const tick = (ids: string[], add: boolean) =>
    setOn((now) => {
      const next = new Set(now);
      for (const id of ids) {
        if (add) next.add(id);
        else next.delete(id);
      }
      return next;
    });

  const create = () => {
    // The new tab is opened at once, while the click still counts as the
    // person's own (a browser stops tabs that open by themselves later).
    const tab = window.open("", "_blank");
    work(async () => {
      setError(null);
      try {
        const result = await createOwnAwb(ticked.map((order) => order.id));
        if ("error" in result) {
          tab?.close();
          return setError(result.error);
        }
        if (tab) tab.location.href = result.url;
        setMade({ count: result.count, url: result.url, opened: !!tab });
        setOn(new Set());
        const next = await ownAwbState();
        setState(next);
      } catch {
        tab?.close();
        setError("That did not go through. Check the connection and try again.");
      }
    });
  };

  return (
    <>
      <button type="button" data-create-awb onClick={show} className="btn-secondary shrink-0 whitespace-nowrap">
        <Barcode className="size-4" /> Create AWB
      </button>
      {open && (
        <Modal
          title="Create AWB"
          subtitle="Our own airway bills: the label on each parcel our riders deliver"
          onClose={() => setOpen(false)}
          wide
        >
          <div className="max-h-[68dvh] space-y-3 overflow-y-auto p-4 text-sm" data-own-awb>
            {!state && !error && (
              <p className="flex items-center gap-2 py-6 text-stone-600">
                <LoaderCircle className="size-4 animate-spin" /> Loading the orders…
              </p>
            )}
            {made && (
              <p
                data-own-awb-said
                className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-xl bg-emerald-50 px-3 py-2.5 font-semibold text-emerald-900"
              >
                <Check className="size-4 shrink-0" />
                {made.count === 1 ? "The label is ready" : `${made.count} labels are ready`}
                {made.opened ? " and opened in a new tab." : "."}
                <a
                  href={made.url}
                  target="_blank"
                  rel="noreferrer"
                  data-own-awb-open
                  className="flex items-center gap-1 text-brand underline"
                >
                  <ExternalLink className="size-3.5" /> {made.opened ? "Open again" : "Open to print"}
                </a>
              </p>
            )}
            {state && (
              <div className="rounded-xl border border-stone-200 bg-stone-50 px-3 py-2.5" data-own-awb-shipper>
                {editing ? (
                  <form
                    className="space-y-2"
                    onSubmit={(event) => {
                      event.preventDefault();
                      work(async () => {
                        setError(null);
                        try {
                          const result = await saveShipper(phone, address);
                          if (result?.error) return setError(result.error);
                          setEditing(false);
                          load(false);
                        } catch {
                          setError("That did not go through. Check the connection and try again.");
                        }
                      });
                    }}
                  >
                    <b className="block">Printed on every label as the shipper: {state.shipper.name}</b>
                    <div className="grid gap-2 sm:grid-cols-[12rem_1fr]">
                      <label className="block">
                        <span className="label">Phone number</span>
                        <input
                          aria-label="Shipper phone number"
                          value={phone}
                          onChange={(event) => setPhone(event.target.value)}
                          inputMode="tel"
                          maxLength={40}
                          placeholder="05x xxx xxxx"
                          className="input"
                          data-autofocus
                        />
                      </label>
                      <label className="block">
                        <span className="label">Address</span>
                        <input
                          aria-label="Shipper address"
                          value={address}
                          onChange={(event) => setAddress(event.target.value)}
                          maxLength={160}
                          className="input"
                        />
                      </label>
                    </div>
                    <div className="flex items-center gap-2">
                      <button type="submit" disabled={working} className="btn" data-own-awb-save>
                        {working ? "Saving…" : "Save"}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setEditing(false);
                          setPhone(state.shipper.phone);
                          setAddress(state.shipper.address);
                        }}
                        className="btn-secondary"
                      >
                        Not now
                      </button>
                      <span className="text-xs text-stone-600">Typed once; it stays for every label after.</span>
                    </div>
                  </form>
                ) : (
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
                    <span>
                      <b>Shipper on the label:</b> {state.shipper.name} · Tel {state.shipper.phone || "not set"} ·{" "}
                      {state.shipper.address}
                    </span>
                    {state.canEdit && (
                      <button
                        type="button"
                        data-own-awb-edit
                        onClick={() => setEditing(true)}
                        className="ml-auto flex cursor-pointer items-center gap-1 font-semibold text-brand hover:underline"
                      >
                        <Pencil className="size-3.5" /> Change
                      </button>
                    )}
                  </div>
                )}
              </div>
            )}
            {state && list.length === 0 && (
              <p className="py-6 text-center text-stone-600" data-own-awb-none>
                There are no orders to make a label for: none is New and none is with a rider.
              </p>
            )}
            {state &&
              groups.map((group) => {
                const ids = group.orders.map((order) => order.id);
                const count = ids.filter((id) => on.has(id)).length;
                return (
                  <div
                    key={group.key}
                    data-own-awb-group={group.key}
                    className="overflow-hidden rounded-xl border border-stone-200"
                  >
                    <div className="flex items-center gap-2 border-b border-stone-200 bg-stone-50 px-3 py-2 text-xs">
                      <b>
                        {group.title}: {count} of {ids.length} ticked
                      </b>
                      <button
                        type="button"
                        onClick={() => tick(ids, count === 0)}
                        className="ml-auto cursor-pointer font-semibold text-brand hover:underline"
                      >
                        {count ? "Untick all" : "Tick all"}
                      </button>
                    </div>
                    <ul className="divide-y divide-stone-100">
                      {(group.key === "riders"
                        ? // Each rider's parcels together, under the rider's name.
                          [...new Set(group.orders.map((order) => order.rider))]
                        : [null]
                      ).map((rider) => (
                        <li key={rider ?? ""}>
                          {rider && (
                            <p className="bg-brand-50/60 px-3 py-1 text-[11px] font-bold tracking-wide text-stone-700 uppercase">
                              {rider}
                            </p>
                          )}
                          <ul className="divide-y divide-stone-100">
                            {group.orders
                              .filter((order) => order.rider === rider)
                              .map((order) => (
                                <Line
                                  key={order.id}
                                  order={order}
                                  ticked={on.has(order.id)}
                                  onTick={(add) => tick([order.id], add)}
                                />
                              ))}
                          </ul>
                        </li>
                      ))}
                    </ul>
                  </div>
                );
              })}
            {error && (
              <p role="alert" className="font-semibold text-rose-700">
                {error}
              </p>
            )}
          </div>
          <footer className="flex flex-wrap items-center gap-2 border-t border-stone-200 bg-stone-50 px-4 py-3">
            <button type="button" onClick={() => setOpen(false)} className="btn-secondary">
              Close
            </button>
            <button
              type="button"
              data-own-awb-create
              disabled={working || ticked.length === 0 || editing}
              onClick={create}
              className="btn ml-auto px-5"
            >
              <Barcode className="size-4" />{" "}
              {working
                ? "Working…"
                : `Create AWB for ${ticked.length} ${ticked.length === 1 ? "order" : "orders"}`}
            </button>
          </footer>
        </Modal>
      )}
    </>
  );
}
