"use client";

import {
  Barcode,
  Bike,
  Check,
  ChevronDown,
  ExternalLink,
  Inbox,
  ListChecks,
  LoaderCircle,
  Pencil,
  Search,
  Trash2,
} from "lucide-react";
import { useEffect, useRef, useState, useTransition } from "react";
import { confirmBox } from "@/components/ask";
import { Modal } from "@/components/modal";
import { setAwbSelect, useAwbSelect } from "./awb-select";
import { createOwnAwb, deleteOwnAwb, type OwnAwbState, ownAwbState, saveShipper } from "./own-awb-actions";

type Row = OwnAwbState["orders"][number];

// The number in an order's name ("FO046" is 46): the lists have the highest
// first, as the Order Board does.
const numberOf = (order: Row) => Number(/\d+/.exec(order.name)?.[0] ?? 0);
const highestFirst = (a: Row, b: Row) => numberOf(b) - numberOf(a);

// One order of a list, with its tick: two short lines, so many fit.
function Line({
  order,
  pack,
  ticked,
  onTick,
  onDelete,
}: {
  order: Row;
  // Whether it can be packed from what is on the shelf (nothing said for a
  // packed one, or one that has gone out).
  pack: "ready" | "short" | null;
  ticked: boolean;
  onTick: (on: boolean) => void;
  // Deletes the record of its printed label.
  onDelete: () => void;
}) {
  return (
    <li data-own-awb-order={order.name}>
      <label
        className={
          "flex cursor-pointer items-center gap-3 px-3 py-2 " + (ticked ? "bg-brand-50" : "hover:bg-stone-50")
        }
      >
        <input
          type="checkbox"
          aria-label={`Order ${order.name}`}
          checked={ticked}
          onChange={(event) => onTick(event.target.checked)}
          className="size-[18px] shrink-0 cursor-pointer accent-[#5b4fd9]"
        />
        <span className="min-w-0 flex-1">
          <span className="flex items-baseline gap-2">
            <b className="shrink-0 text-brand tabular-nums">{order.name}</b>
            <span className="min-w-0 flex-1 truncate font-semibold">{order.customer}</span>
            <b className="shrink-0 whitespace-nowrap tabular-nums">{order.cod}</b>
          </span>
          <span className="flex items-baseline gap-2 text-xs text-stone-600">
            <span className="min-w-0 flex-1 truncate">
              {[order.place || "no area", order.items].filter(Boolean).join(" · ")}
            </span>
            {pack && (
              <span
                data-own-awb-pack={pack}
                title={
                  pack === "ready"
                    ? "Every piece of it is on the shelf"
                    : "Not every piece of it is on the shelf (orders with an airway bill, then the oldest, come first)"
                }
                className={
                  "shrink-0 rounded px-1.5 py-0.5 text-[11px] font-semibold " +
                  (pack === "ready" ? "bg-emerald-100 text-emerald-800" : "bg-rose-100 text-rose-800")
                }
              >
                {pack === "ready" ? "Can be packed" : "Not enough stock"}
              </span>
            )}
            {order.made ? (
              <span
                data-own-awb-made
                title={`Label ${order.awb} was printed ${order.made}${order.madeBy ? ` by ${order.madeBy}` : ""}`}
                className="flex shrink-0 items-center gap-1 font-semibold text-emerald-700"
              >
                <Check className="size-3.5 shrink-0" /> Printed {order.made}
                <button
                  type="button"
                  data-own-awb-delete
                  title="Delete this AWB: the order shows as not printed again"
                  aria-label={`Delete the AWB of order ${order.name}`}
                  onClick={(event) => {
                    // (The row is a label: this must not tick it.)
                    event.preventDefault();
                    event.stopPropagation();
                    onDelete();
                  }}
                  className="-my-1 ml-0.5 cursor-pointer rounded p-1 text-rose-700 hover:bg-rose-50"
                >
                  <Trash2 className="size-3.5" />
                </button>
              </span>
            ) : (
              <span className="shrink-0 font-mono text-[11px] text-stone-400">{order.awb}</span>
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
  // What is typed to find an order, and whether the printed ones are hidden.
  const [find, setFind] = useState("");
  const [fresh, setFresh] = useState(false);
  // On a phone one list is shown at a time.
  const [tab, setTab] = useState<string | null>(null);
  const [working, work] = useTransition();
  // The small menu under the arrow beside the button: where it opens (it is
  // placed on the screen itself, so the row of tools can't cut it off).
  const [menu, setMenu] = useState<{ top: number; right: number } | null>(null);
  const arrow = useRef<HTMLButtonElement>(null);
  const selecting = useAwbSelect() > 0;
  useEffect(() => {
    if (!menu) return;
    const away = (event: Event) => {
      if (event instanceof KeyboardEvent ? event.key === "Escape" : !arrow.current?.contains(event.target as Node)) {
        setMenu(null);
      }
    };
    const gone = () => setMenu(null);
    document.addEventListener("click", away);
    document.addEventListener("keydown", away);
    window.addEventListener("resize", gone);
    window.addEventListener("scroll", gone, true);
    return () => {
      document.removeEventListener("click", away);
      document.removeEventListener("keydown", away);
      window.removeEventListener("resize", gone);
      window.removeEventListener("scroll", gone, true);
    };
  }, [menu]);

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
  // "Delete AWB" on a printed order: asked first, then the lists are read
  // again (the ticks stay as they are).
  const forget = async (order: Row) => {
    if (
      !(await confirmBox(
        `Delete the airway bill ${order.awb} of order ${order.name}? The order will show as not printed. You can print a new one any time.`,
        { title: "Delete AWB", yes: "Yes, delete it", no: "Keep it", danger: true },
      ))
    ) {
      return;
    }
    work(async () => {
      setError(null);
      try {
        const result = await deleteOwnAwb(order.id);
        if (result?.error) setError(result.error);
        setState(await ownAwbState());
      } catch {
        setError("That did not go through. Check the connection and try again.");
      }
    });
  };
  const show = () => {
    setOpen(true);
    setState(null);
    setError(null);
    setMade(null);
    setFind("");
    setFresh(false);
    setTab(null);
    load(true);
  };

  // The two lists, as on the Order Board: New, and the orders with our
  // riders (each rider's parcels together). The highest FO number is first.
  const all = state?.orders ?? [];
  const list = [
    ...all
      .filter((order) => order.rider)
      .sort((a, b) => (a.rider ?? "").localeCompare(b.rider ?? "") || highestFirst(a, b)),
    ...all.filter((order) => !order.rider).sort(highestFirst),
  ];
  const words = find.trim().toLowerCase();
  const shown = (order: Row) =>
    (!fresh || !order.made) &&
    (!words ||
      [order.name, order.customer, order.place, order.rider ?? "", order.awb].join(" ").toLowerCase().includes(words));
  const groups = [
    { key: "new", title: "New", icon: Inbox, head: "bg-amber-50 text-amber-900", orders: list.filter((order) => !order.rider) },
    {
      key: "riders",
      title: "With our riders",
      icon: Bike,
      head: "bg-violet-50 text-violet-800",
      orders: list.filter((order) => order.rider),
    },
  ].filter((group) => group.orders.length > 0);
  const printed = list.filter((order) => order.made).length;
  // The list a phone shows: the one with ticks in it first.
  const showing = tab ?? (groups.some((group) => group.key === "riders") ? "riders" : "new");
  const ticked = list.filter((order) => on.has(order.id));
  // What the shelf says about each order.
  const ready = new Set(state?.ready ?? []);
  const short = new Set(state?.short ?? []);
  const packOf = (order: Row) => (ready.has(order.id) ? "ready" : short.has(order.id) ? "short" : null);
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
      {/* The button, and an arrow beside it for the other way: ticking the
          orders on the board itself. */}
      <span className="flex shrink-0" data-create-awb-group>
        <button
          type="button"
          data-create-awb
          onClick={show}
          className="btn-secondary shrink-0 rounded-r-none whitespace-nowrap"
        >
          <Barcode className="size-4" /> Create AWB
        </button>
        <button
          ref={arrow}
          type="button"
          data-create-awb-more
          aria-label="More ways to create AWB"
          aria-haspopup="menu"
          aria-expanded={!!menu}
          onClick={() => {
            const at = arrow.current?.getBoundingClientRect();
            setMenu(menu || !at ? null : { top: at.bottom + 6, right: Math.max(window.innerWidth - at.right, 8) });
          }}
          className={
            "btn-secondary -ml-px shrink-0 rounded-l-none px-2 " + (selecting ? "bg-brand-50 text-brand" : "")
          }
        >
          <ChevronDown className="size-4" />
        </button>
      </span>
      {menu && (
        <div
          role="menu"
          data-create-awb-menu
          style={{ top: menu.top, right: menu.right }}
          className="card fixed z-40 w-72 max-w-[calc(100vw-1rem)] overflow-hidden shadow-lg"
        >
          <button
            type="button"
            role="menuitem"
            data-awb-select={selecting ? "on" : "off"}
            onClick={() => setAwbSelect(!selecting)}
            className="flex w-full cursor-pointer items-start gap-2.5 px-3 py-2.5 text-left text-sm hover:bg-brand-50"
          >
            <ListChecks className="mt-0.5 size-4 shrink-0 text-brand" />
            <span className="min-w-0 flex-1">
              <b className="block">{selecting ? "Stop selecting orders" : "Select Orders for AWB"}</b>
              <span className="block text-xs text-stone-600">
                {selecting
                  ? "The tick boxes turn back into the pictures."
                  : "The pictures on the board turn into tick boxes. Tick the orders, then print."}
              </span>
            </span>
            {selecting && <Check className="mt-0.5 size-4 shrink-0 text-emerald-600" />}
          </button>
        </div>
      )}
      {open && (
        <Modal
          title="Create AWB"
          subtitle="Our own airway bills: tick the orders, and their labels open ready to print"
          onClose={() => setOpen(false)}
          wide={state && groups.length < 2 ? true : "xl"}
        >
          <div className="space-y-3 p-4 text-sm" data-own-awb>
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
            {state && list.length > 0 && (
              <>
                <div className="flex flex-wrap items-center gap-2" data-own-awb-tools>
                  <label className="relative min-w-0 flex-1 basis-56">
                    <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-stone-400" />
                    <input
                      type="search"
                      aria-label="Find an order"
                      data-own-awb-find
                      value={find}
                      onChange={(event) => setFind(event.target.value)}
                      placeholder="Find by FO number, name, area or rider"
                      className="input pl-8"
                    />
                  </label>
                  {printed > 0 && (
                    <label className="flex cursor-pointer items-center gap-2 rounded-lg border border-stone-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-stone-700">
                      <input
                        type="checkbox"
                        data-own-awb-fresh
                        checked={fresh}
                        onChange={(event) => setFresh(event.target.checked)}
                        className="size-4 cursor-pointer accent-[#5b4fd9]"
                      />
                      Hide the {printed} already printed
                    </label>
                  )}
                </div>
                {/* On a phone: one list at a time. */}
                {groups.length > 1 && (
                  <div
                    data-own-awb-tabs
                    className="flex overflow-hidden rounded-lg border border-stone-200 text-xs font-semibold md:hidden"
                  >
                    {groups.map((group) => (
                      <button
                        key={group.key}
                        type="button"
                        aria-pressed={showing === group.key}
                        onClick={() => setTab(group.key)}
                        className={
                          "flex-1 cursor-pointer px-3 py-2 " +
                          (showing === group.key ? "bg-brand text-white" : "bg-white text-stone-700")
                        }
                      >
                        {group.title} ({group.orders.filter((order) => on.has(order.id)).length} of{" "}
                        {group.orders.length})
                      </button>
                    ))}
                  </div>
                )}
                <div className={"grid items-start gap-3 " + (groups.length > 1 ? "md:grid-cols-2" : "")}>
                  {groups.map((group) => {
                    const rows = group.orders.filter(shown);
                    const ids = rows.map((order) => order.id);
                    const count = group.orders.filter((order) => on.has(order.id)).length;
                    const here = ids.filter((id) => on.has(id)).length;
                    // The ones of this list that can be packed from the shelf.
                    const canPack = ids.filter((id) => ready.has(id));
                    const onlyThose =
                      canPack.length === here && canPack.every((id) => on.has(id));
                    return (
                      <div
                        key={group.key}
                        data-own-awb-group={group.key}
                        className={
                          "min-w-0 overflow-hidden rounded-xl border border-stone-200 " +
                          (groups.length > 1 && showing !== group.key ? "max-md:hidden" : "")
                        }
                      >
                        <div className={"flex flex-wrap items-center gap-x-2 gap-y-1 px-3 py-2 " + group.head}>
                          <group.icon className="size-[18px] shrink-0" strokeWidth={2} />
                          <b className="text-sm">{group.title}</b>
                          <span className="text-xs">
                            {count} of {group.orders.length} ticked
                          </span>
                          <span className="ml-auto flex shrink-0 flex-wrap items-center justify-end gap-x-3 gap-y-1 text-xs">
                            {canPack.length > 0 && !onlyThose && (
                              <button
                                type="button"
                                data-own-awb-tick-ready
                                title="Tick only the orders whose pieces are all on the shelf"
                                onClick={() => {
                                  tick(ids, false);
                                  tick(canPack, true);
                                }}
                                className="cursor-pointer font-semibold text-emerald-800 hover:underline"
                              >
                                Tick the {canPack.length} that can be packed
                              </button>
                            )}
                            {here < ids.length && (
                              <button
                                type="button"
                                onClick={() => tick(ids, true)}
                                className="cursor-pointer font-semibold text-brand hover:underline"
                              >
                                Tick all
                              </button>
                            )}
                            {here > 0 && (
                              <button
                                type="button"
                                onClick={() => tick(ids, false)}
                                className="cursor-pointer font-semibold text-brand hover:underline"
                              >
                                Untick all
                              </button>
                            )}
                          </span>
                        </div>
                        {rows.length === 0 ? (
                          <p className="px-3 py-8 text-center text-xs text-stone-500" data-own-awb-empty>
                            {words ? `No order here matches "${find.trim()}".` : "All of these are printed already."}
                          </p>
                        ) : (
                          // Each list scrolls by itself, so the search and the
                          // button stay where they are.
                          <ul className="max-h-[calc(100dvh-24rem)] min-h-32 divide-y divide-stone-100 overflow-y-auto max-md:max-h-[40dvh]">
                            {(group.key === "riders"
                              ? // Each rider's parcels together, under the rider's name.
                                [...new Set(rows.map((order) => order.rider))]
                              : [null]
                            ).map((rider) => {
                              const theirs = rows.filter((order) => order.rider === rider);
                              const theirIds = theirs.map((order) => order.id);
                              const some = theirIds.some((id) => on.has(id));
                              return (
                                <li key={rider ?? ""}>
                                  {rider && (
                                    <p className="flex items-center gap-2 bg-stone-50 px-3 py-1 text-[11px] text-stone-700">
                                      <b className="tracking-wide uppercase">{rider}</b>
                                      <span className="text-stone-500">
                                        {theirs.length} {theirs.length === 1 ? "order" : "orders"}
                                      </span>
                                      <button
                                        type="button"
                                        onClick={() => tick(theirIds, !some)}
                                        className="ml-auto cursor-pointer font-semibold text-brand hover:underline"
                                      >
                                        {some ? "Untick these" : "Tick these"}
                                      </button>
                                    </p>
                                  )}
                                  <ul className="divide-y divide-stone-100">
                                    {theirs.map((order) => (
                                      <Line
                                        key={order.id}
                                        order={order}
                                        pack={packOf(order)}
                                        ticked={on.has(order.id)}
                                        onTick={(add) => tick([order.id], add)}
                                        onDelete={() => forget(order)}
                                      />
                                    ))}
                                  </ul>
                                </li>
                              );
                            })}
                          </ul>
                        )}
                      </div>
                    );
                  })}
                </div>
              </>
            )}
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
            {groups.length > 1 && ticked.length > 0 && (
              <span className="ml-auto text-xs text-stone-600 max-md:hidden" data-own-awb-count>
                {groups
                  .map(
                    (group) =>
                      `${group.orders.filter((order) => on.has(order.id)).length} ${group.key === "new" ? "new" : "with our riders"}`,
                  )
                  .join(" · ")}
              </span>
            )}
            <button
              type="button"
              data-own-awb-create
              disabled={working || ticked.length === 0 || editing}
              onClick={create}
              className={"btn px-5 " + (groups.length > 1 && ticked.length > 0 ? "max-md:ml-auto" : "ml-auto")}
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
