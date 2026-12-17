"use client";

import {
  CalendarClock,
  Check,
  CircleHelp,
  ClipboardCheck,
  ClipboardList,
  ExternalLink,
  Hand,
  Hourglass,
  ImagePlus,
  LoaderCircle,
  LockKeyhole,
  type LucideIcon,
  MessageCircle,
  MessageSquareText,
  MessageSquareWarning,
  PackageX,
  Phone,
  Plus,
  RotateCcw,
  Search,
  StickyNote,
  Ticket,
  TriangleAlert,
  UserRound,
  X,
} from "lucide-react";
import { useEffect, useRef, useState, useTransition } from "react";
import { confirmBox } from "@/components/ask";
import { IntentLink as Link } from "@/components/intent-link";
import { storeFile } from "@/components/media-manager";
import { Modal } from "@/components/modal";
import { ageShort, formatDateTime } from "@/lib/format";
import { IMAGE_TYPES, MAX_IMAGE_BYTES, type MediaMode } from "@/lib/media-rules";
import {
  asksWay,
  awaitsAccept,
  DEFAULT_RESOLVE_DAYS,
  kindHint,
  kindLabel,
  needsOrder,
  reasonLabel,
  RESOLVE_DAYS,
  resolveLabel,
  statusLabel,
  type TicketCard,
  type TicketDetail,
  type TicketKind,
  ticketKinds,
  ticketName,
  type TicketOrder,
  type TicketPerson,
  type TicketReason,
  ticketReasons,
  type TicketStatus,
  ticketStatuses,
  type TicketWay,
  ticketWays,
  wayLabel,
} from "@/lib/ticket-words";
import {
  acceptTicket,
  addPrivateTicketNote,
  addTicketNote,
  addTicketPhotos,
  assignTicket,
  createTicket,
  findTicketOrders,
  moveTicket,
  removeTicketPhoto,
  reopenTicket,
  setTicketTime,
  solveTicket,
  ticketDetail,
} from "./actions";
import { ReportBox } from "./report-box";

// The Tickets board: three lists (Open, Waiting, Done), a row for each
// ticket. A row opens the ticket: what it is about, its order, its photos,
// what was written and done, and the buttons that move it on.

const kindLook: Record<TicketKind, { icon: LucideIcon; chip: string }> = {
  stock: { icon: PackageX, chip: "bg-amber-100 text-amber-900" },
  complaint: { icon: MessageSquareWarning, chip: "bg-rose-100 text-rose-800" },
  request: { icon: ClipboardCheck, chip: "bg-sky-100 text-sky-800" },
  query: { icon: CircleHelp, chip: "bg-violet-100 text-violet-800" },
};
const listLook: Record<TicketStatus, { icon: LucideIcon; head: string; hint: string }> = {
  open: { icon: Ticket, head: "bg-amber-50 text-amber-900", hint: "To do: nobody has sorted it out yet." },
  waiting: { icon: Hourglass, head: "bg-sky-50 text-sky-900", hint: "Asked, and waiting for the answer." },
  solved: { icon: Check, head: "bg-emerald-50 text-emerald-900", hint: "Sorted out." },
};
// What the box of a new ticket asks, by what the ticket is.
const asks: Record<TicketKind, string> = {
  stock: "What is missing, and what should the customer choose?",
  complaint: "What does the customer complain about?",
  request: "What has to be done?",
  query: "What do they ask?",
};
const MOST_PHOTOS = 12;
const failed = { error: "That did not go through. Check the connection and try again." };

const wayIcon: Record<TicketWay, LucideIcon> = {
  whatsapp: MessageCircle,
  sms: MessageSquareText,
  call: Phone,
  in_person: UserRound,
};

const HOUR = 3_600_000;
// "5 m ago", "just now".
const agoWords = (ms: number) => (ms < 60_000 ? "just now" : `${ageShort(ms)} ago`);
// How long is left to solve it: "Due in 3 d", "Due in 5 h", "1 d late".
function dueWords(dueAt: string, now: number) {
  const left = new Date(dueAt).getTime() - now;
  if (left < 0) return { late: true, soon: true, words: `${ageShort(-left)} late` };
  const hours = Math.max(1, Math.ceil(left / HOUR));
  return { late: false, soon: hours <= 24, words: hours <= 24 ? `Due in ${hours} h` : `Due in ${Math.round(hours / 24)} d` };
}

// What the ticket is; a complaint also says which ("Complaint · Defective item").
function KindChip({ kind, reason = null }: { kind: TicketKind; reason?: TicketReason | null }) {
  const look = kindLook[kind];
  return (
    <span
      data-ticket-kind={kind}
      className={"inline-flex min-w-0 items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-semibold " + look.chip}
    >
      <look.icon className="size-3 shrink-0" />
      <span className="truncate">
        {kindLabel[kind]}
        {reason ? ` · ${reasonLabel[reason]}` : ""}
      </span>
    </span>
  );
}

// A row of buttons of which one is chosen.
function Choice<T extends string>({
  name,
  options,
  label,
  icon,
  value,
  onChoose,
}: {
  name: string;
  options: readonly T[];
  label: Record<T, string>;
  icon?: Record<T, LucideIcon>;
  value: T | null;
  onChoose: (one: T) => void;
}) {
  return (
    <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-4" role="group">
      {options.map((one) => {
        const Icon: LucideIcon | undefined = icon?.[one];
        return (
          <button
            key={one}
            type="button"
            aria-pressed={value === one}
            {...{ [`data-ticket-${name}`]: one }}
            onClick={() => onChoose(one)}
            className={
              "flex cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 py-2 text-left text-xs font-semibold " +
              (value === one ? "border-brand bg-brand-50 text-brand" : "border-stone-300 bg-white hover:bg-stone-50")
            }
          >
            {Icon && <Icon className="size-4 shrink-0" />}
            {label[one]}
          </button>
        );
      })}
    </div>
  );
}

// The tickets an order already has that are not done: a new one might be
// the same thing written down twice.
function Duplicate({ order, onOpen }: { order: TicketOrder; onOpen: (id: string) => void }) {
  if (order.active.length === 0) return null;
  return (
    <div
      role="alert"
      data-ticket-duplicate
      className="flex items-start gap-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900"
    >
      <TriangleAlert className="mt-0.5 size-4 shrink-0" />
      <div className="min-w-0 flex-1">
        <b>This might be a duplicate.</b> {order.name} already has{" "}
        {order.active.length === 1 ? "a ticket that is" : `${order.active.length} tickets that are`} not done:
        <ul className="mt-1 space-y-0.5">
          {order.active.map((one) => (
            <li key={one.id}>
              <button
                type="button"
                data-ticket-duplicate-open={ticketName(one.number)}
                onClick={() => onOpen(one.id)}
                className="cursor-pointer font-semibold underline hover:text-amber-950"
              >
                {ticketName(one.number)}
              </button>{" "}
              · {kindLabel[one.kind]} · {statusLabel[one.status]}
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

// An order as a ticket shows it: who, where, what is in it.
function OrderFacts({ order, link = false }: { order: TicketOrder; link?: boolean }) {
  return (
    <div data-ticket-order={order.name} className="rounded-lg border border-stone-200 bg-stone-50 px-3 py-2 text-xs">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
        <b className="text-sm tabular-nums">{order.name}</b>
        <span className="rounded bg-stone-200 px-1.5 py-0.5 font-semibold text-stone-700">{order.status}</span>
        {order.onHold && (
          <span data-ticket-order-hold className="rounded bg-rose-100 px-1.5 py-0.5 font-semibold text-rose-800">
            On hold for packing
          </span>
        )}
        {link && (
          <Link
            href={`/orders/${order.id}`}
            data-ticket-order-link
            className="ml-auto inline-flex items-center gap-1 font-semibold text-brand hover:underline"
          >
            Open the order <ExternalLink className="size-3" />
          </Link>
        )}
      </div>
      <p className="mt-1 text-stone-700">
        {order.customer}
        {order.phone ? ` · ${order.phone}` : ""}
        {order.phone2 ? ` · ${order.phone2}` : ""}
        {order.place ? ` · ${order.place}` : ""}
      </p>
      <ul className="mt-1 space-y-0.5 text-stone-600">
        {order.items.map((item) => (
          <li key={item.label}>
            {item.quantity} × {item.label}
          </li>
        ))}
      </ul>
    </div>
  );
}

/* ---------- Photos ---------- */

// Sends the photos chosen to the storage, one after the other; gives back
// their addresses, or says what is wrong with one.
async function sendPhotos(media: MediaMode, files: File[], room: number) {
  if (media === "off") return { error: "Photos can't be added: file storage is not connected yet." };
  if (files.length > room) return { error: `A ticket takes up to ${MOST_PHOTOS} photos.` };
  for (const file of files) {
    if (!IMAGE_TYPES.includes(file.type)) return { error: `${file.name}: only photos (JPG, PNG, WebP) work here.` };
    if (file.size > MAX_IMAGE_BYTES) return { error: `${file.name} is too big: a photo can be up to 10 MB.` };
  }
  const urls: string[] = [];
  try {
    for (const file of files) urls.push(await storeFile(media, "tickets", file, () => {}));
  } catch (error) {
    return { error: error instanceof Error ? error.message : "The photo could not be added. Try again." };
  }
  return { urls };
}

function AddPhotos({ busy, onFiles }: { busy: boolean; onFiles: (files: File[]) => void }) {
  return (
    <label
      className={
        "flex size-16 shrink-0 cursor-pointer flex-col items-center justify-center gap-0.5 rounded-lg border border-dashed border-stone-300 text-[10px] font-semibold text-stone-600 hover:bg-stone-50 " +
        (busy ? "pointer-events-none opacity-60" : "")
      }
    >
      {busy ? <LoaderCircle className="size-4 animate-spin" /> : <ImagePlus className="size-4" />}
      {busy ? "Adding…" : "Add photo"}
      <input
        type="file"
        accept={IMAGE_TYPES.join(",")}
        multiple
        data-ticket-photo-input
        className="sr-only"
        disabled={busy}
        onChange={(event) => {
          const files = [...(event.target.files ?? [])];
          event.target.value = "";
          if (files.length > 0) onFiles(files);
        }}
      />
    </label>
  );
}

function Photo({ url, onRemove }: { url: string; onRemove?: () => void }) {
  return (
    <span data-ticket-photo className="relative block size-16 shrink-0">
      <a href={url} target="_blank" rel="noreferrer" title="Open the photo" className="block size-full">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={url} alt="Photo of the ticket" className="size-full rounded-lg border border-stone-200 object-cover" />
      </a>
      {onRemove && (
        <button
          type="button"
          aria-label="Remove the photo"
          data-ticket-photo-remove
          onClick={onRemove}
          className="absolute -top-1.5 -right-1.5 flex size-5 cursor-pointer items-center justify-center rounded-full bg-stone-800 text-white hover:bg-rose-700"
        >
          <X className="size-3" />
        </button>
      )}
    </span>
  );
}

/* ---------- A new ticket ---------- */

export type TicketStart = { order: TicketOrder; kind: TicketKind };

function NewTicket({
  people,
  media,
  start,
  onOpen,
  onClose,
}: {
  people: TicketPerson[];
  media: MediaMode;
  // The order it is started from, if it was started from one.
  start: TicketStart | null;
  onOpen: (id: string) => void;
  onClose: () => void;
}) {
  const [kind, setKind] = useState<TicketKind>(start?.kind ?? "stock");
  const [order, setOrder] = useState<TicketOrder | null>(start?.order ?? null);
  const [typed, setTyped] = useState("");
  const [found, setFound] = useState<{ q: string; orders: TicketOrder[] } | null>(null);
  const [contactName, setContactName] = useState("");
  const [contactPhone, setContactPhone] = useState("");
  const [reason, setReason] = useState<TicketReason | null>(null);
  const [way, setWay] = useState<TicketWay | null>(null);
  const [problem, setProblem] = useState("");
  const [person, setPerson] = useState("");
  const [resolveDays, setResolveDays] = useState<number>(DEFAULT_RESOLVE_DAYS);
  const [photos, setPhotos] = useState<string[]>([]);
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [working, work] = useTransition();
  const q = typed.trim();

  // The orders that match what is typed, a moment after the typing stops.
  useEffect(() => {
    if (q.length < 2) return;
    let on = true;
    const timer = window.setTimeout(() => {
      findTicketOrders(q)
        .then((orders) => on && setFound({ q, orders }))
        .catch(() => on && setFound({ q, orders: [] }));
    }, 250);
    return () => {
      on = false;
      window.clearTimeout(timer);
    };
  }, [q]);
  const results = q.length >= 2 && found?.q === q ? found.orders : null;

  const addFiles = async (files: File[]) => {
    setError(null);
    setAdding(true);
    const sent = await sendPhotos(media, files, MOST_PHOTOS - photos.length);
    setAdding(false);
    if ("error" in sent) return setError(sent.error ?? null);
    setPhotos((now) => [...now, ...sent.urls]);
  };
  const save = () => {
    if (needsOrder(kind) && !order) return setError("Choose the order the ticket is about.");
    if (kind === "complaint" && !reason) return setError("Choose what the complaint is.");
    if (asksWay(kind) && !way) return setError("Choose how it started.");
    if (problem.trim().length < 3) return setError("Write a few words about it first.");
    setError(null);
    work(async () => {
      const outcome = await createTicket({
        kind,
        orderId: order?.id ?? null,
        contactName,
        contactPhone,
        reason: kind === "complaint" ? reason : null,
        startedVia: asksWay(kind) ? way : null,
        problem,
        assignedToId: person || null,
        photos,
        resolveDays,
      }).catch(() => failed);
      if (outcome.error) setError(outcome.error);
      else onClose();
    });
  };

  return (
    <Modal title="New ticket" subtitle="So it is not lost: who does it, and whether it is done." onClose={onClose} wide>
      <form
        data-ticket-form
        className="space-y-3.5 p-4 text-sm"
        onSubmit={(event) => {
          event.preventDefault();
          if (!working && !adding) save();
        }}
      >
        <div>
          <span className="label">What is it?</span>
          <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-4" data-ticket-kinds>
            {ticketKinds.map((one) => {
              const look = kindLook[one];
              return (
                <button
                  key={one}
                  type="button"
                  aria-pressed={kind === one}
                  data-ticket-kind-choice={one}
                  title={kindHint[one]}
                  onClick={() => {
                    setKind(one);
                    setError(null);
                  }}
                  className={
                    "flex cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 py-2 text-left text-xs font-semibold " +
                    (kind === one ? "border-brand bg-brand-50 text-brand" : "border-stone-300 bg-white hover:bg-stone-50")
                  }
                >
                  <look.icon className="size-4 shrink-0" />
                  {kindLabel[one]}
                </button>
              );
            })}
          </div>
          <p className="mt-1 text-xs text-stone-600" data-ticket-kind-hint>
            {kindHint[kind]}
          </p>
        </div>

        <div>
          <span className="label">{needsOrder(kind) ? "Order" : "Order (if it is about one)"}</span>
          {order ? (
            <div className="space-y-2">
              <div className="flex items-start gap-2">
                <div className="min-w-0 flex-1">
                  <OrderFacts order={order} />
                </div>
                <button
                  type="button"
                  data-ticket-order-change
                  onClick={() => setOrder(null)}
                  className="btn-secondary shrink-0 text-xs"
                >
                  {needsOrder(kind) ? "Change" : "Remove"}
                </button>
              </div>
              <Duplicate order={order} onOpen={onOpen} />
            </div>
          ) : (
            <>
              <div className="relative">
                <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-stone-400" />
                <input
                  type="search"
                  data-ticket-order-search
                  {...(needsOrder(kind) ? { "data-autofocus": true } : {})}
                  aria-label="Find the order"
                  placeholder="Order number, customer name or mobile"
                  value={typed}
                  onChange={(event) => setTyped(event.target.value)}
                  className="input pl-9"
                />
              </div>
              {results && (
                <ul className="mt-1.5 max-h-56 divide-y divide-stone-100 overflow-y-auto rounded-lg border border-stone-200" data-ticket-order-results>
                  {results.length === 0 && <li className="px-3 py-3 text-xs text-stone-500">No order found.</li>}
                  {results.map((one) => (
                    <li key={one.id}>
                      <button
                        type="button"
                        data-ticket-order-pick={one.name}
                        onClick={() => {
                          setOrder(one);
                          setTyped("");
                          setError(null);
                        }}
                        className="flex w-full cursor-pointer items-center gap-2 px-3 py-2 text-left text-xs hover:bg-stone-50"
                      >
                        <b className="tabular-nums">{one.name}</b>
                        <span className="min-w-0 flex-1 truncate text-stone-600">
                          {one.customer} · {one.status}
                        </span>
                        {one.active.length > 0 && (
                          <span className="shrink-0 rounded bg-amber-100 px-1.5 py-0.5 font-semibold text-amber-900">
                            Has a ticket
                          </span>
                        )}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </>
          )}
        </div>

        {kind === "query" && !order && (
          <div className="grid grid-cols-2 gap-2">
            <label className="block">
              <span className="label">Who asks</span>
              <input
                data-ticket-contact-name
                value={contactName}
                maxLength={80}
                onChange={(event) => setContactName(event.target.value)}
                placeholder="Name"
                className="input"
              />
            </label>
            <label className="block">
              <span className="label">Their number</span>
              <input
                data-ticket-contact-phone
                value={contactPhone}
                maxLength={30}
                inputMode="tel"
                onChange={(event) => setContactPhone(event.target.value)}
                placeholder="05…"
                className="input"
              />
            </label>
          </div>
        )}

        {kind === "complaint" && (
          <div data-ticket-reasons>
            <span className="label">What is the complaint?</span>
            <Choice
              name="reason"
              options={ticketReasons}
              label={reasonLabel}
              value={reason}
              onChoose={(one) => {
                setReason(one);
                setError(null);
              }}
            />
          </div>
        )}
        {asksWay(kind) && (
          <div data-ticket-ways>
            <span className="label">How did it start?</span>
            <Choice
              name="way"
              options={ticketWays}
              label={wayLabel}
              icon={wayIcon}
              value={way}
              onChoose={(one) => {
                setWay(one);
                setError(null);
              }}
            />
          </div>
        )}

        <label className="block">
          <span className="label">{asks[kind]}</span>
          <textarea
            data-ticket-problem
            {...(needsOrder(kind) ? {} : { "data-autofocus": true })}
            value={problem}
            maxLength={2000}
            rows={3}
            onChange={(event) => {
              setProblem(event.target.value);
              setError(null);
            }}
            className="input"
          />
        </label>

        <div className="grid gap-2 sm:grid-cols-2">
          <label className="block">
            <span className="label">Who does it</span>
            <select data-ticket-person value={person} onChange={(event) => setPerson(event.target.value)} className="input">
              <option value="">Nobody yet</option>
              {people.map((one) => (
                <option key={one.id} value={one.id}>
                  {one.name} · {one.called}
                </option>
              ))}
            </select>
          </label>
          <label className="block">
            <span className="label">Resolution</span>
            <select
              data-ticket-resolve
              value={resolveDays}
              onChange={(event) => setResolveDays(Number(event.target.value))}
              className="input"
            >
              {RESOLVE_DAYS.map((days) => (
                <option key={days} value={days}>
                  {resolveLabel(days)}
                </option>
              ))}
            </select>
          </label>
        </div>

        <div>
          <span className="label">Photos</span>
          <div className="flex flex-wrap gap-2" data-ticket-photos>
            {photos.map((url) => (
              <Photo key={url} url={url} onRemove={() => setPhotos((now) => now.filter((one) => one !== url))} />
            ))}
            {photos.length < MOST_PHOTOS && <AddPhotos busy={adding} onFiles={addFiles} />}
          </div>
        </div>

        {error && (
          <p role="alert" className="font-semibold text-rose-700" data-ticket-error>
            {error}
          </p>
        )}
        <div className="flex items-center justify-end gap-2 pt-1">
          <button type="button" onClick={onClose} className="btn-secondary">
            Cancel
          </button>
          <button type="submit" disabled={working || adding} className="btn px-5" data-ticket-save>
            {working && <LoaderCircle className="size-4 animate-spin" />}
            Make the ticket
          </button>
        </div>
      </form>
    </Modal>
  );
}

/* ---------- One ticket ---------- */

function TicketBox({
  id,
  me,
  people,
  timezone,
  media,
  ordersOpen,
  onClose,
}: {
  id: string;
  // Who is looking: the person a ticket is given to is the one who accepts it.
  me: string;
  people: TicketPerson[];
  timezone: string;
  media: MediaMode;
  ordersOpen: boolean;
  onClose: () => void;
}) {
  // (null: still being read; false: it is no longer there.)
  const [ticket, setTicket] = useState<TicketDetail | null | false>(null);
  const [note, setNote] = useState("");
  const [closing, setClosing] = useState(false);
  const [outcome, setOutcome] = useState("");
  const [offHold, setOffHold] = useState(true);
  const [reporting, setReporting] = useState(false);
  // Asking for more time: in how many days, and why.
  const [timing, setTiming] = useState(false);
  const [timeDays, setTimeDays] = useState<number>(DEFAULT_RESOLVE_DAYS);
  const [timeWhy, setTimeWhy] = useState("");
  const [secret, setSecret] = useState("");
  const [now] = useState(() => Date.now());
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [working, work] = useTransition();
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    ticketDetail(id)
      .then((found) => alive.current && setTicket(found ?? false))
      .catch(() => alive.current && setTicket(false));
    return () => {
      alive.current = false;
    };
  }, [id]);
  // Does something, then shows the ticket as it is after it.
  const run = (doing: () => Promise<{ error?: string }>, then?: () => void) =>
    work(async () => {
      setError(null);
      const done = await doing().catch(() => failed);
      if (done.error) return setError(done.error);
      then?.();
      const fresh = await ticketDetail(id).catch(() => null);
      if (alive.current && fresh) setTicket(fresh);
    });

  if (ticket === null || ticket === false) {
    return (
      <Modal title="Ticket" onClose={onClose}>
        <p className="p-6 text-center text-sm text-stone-600" data-ticket-loading>
          {ticket === null ? "Opening…" : "This ticket is no longer there."}
        </p>
      </Modal>
    );
  }
  const done = ticket.status === "solved";
  // Given to someone who has not said "I take it" yet: it waits for that.
  const waits = awaitsAccept(ticket);
  const order = ticket.order;
  const canRelease = ticket.kind === "stock" && !!order?.onHold;
  const mustSay = ticket.kind === "stock" || ticket.kind === "complaint";
  const due = ticket.dueAt && !done ? dueWords(ticket.dueAt, now) : null;
  const late = !!due?.late;
  const reports = ticket.lines.filter((line) => line.kind === "report");
  const story = ticket.lines.filter((line) => line.kind !== "report");
  const reload = async () => {
    const fresh = await ticketDetail(id).catch(() => null);
    if (alive.current && fresh) setTicket(fresh);
  };
  const addFiles = async (files: File[]) => {
    setError(null);
    setAdding(true);
    const sent = await sendPhotos(media, files, MOST_PHOTOS - ticket.pictures.length);
    setAdding(false);
    if ("error" in sent) return setError(sent.error ?? null);
    run(() => addTicketPhotos(id, sent.urls));
  };

  return (
    <>
    <Modal
      title={`Ticket ${ticketName(ticket.number)}`}
      subtitle={`${kindLabel[ticket.kind]} · ${statusLabel[ticket.status]} · made by ${ticket.createdByName}, ${formatDateTime(new Date(ticket.createdAt), timezone)}`}
      onClose={onClose}
      wide
    >
      <div className="grid gap-4 p-4 text-sm md:grid-cols-2" data-ticket-box={ticketName(ticket.number)} data-ticket-status={ticket.status}>
        <div className="min-w-0 space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <KindChip kind={ticket.kind} reason={ticket.reason} />
            <span
              data-ticket-status-chip
              className={"rounded px-1.5 py-0.5 text-[11px] font-semibold " + listLook[ticket.status].head}
            >
              {statusLabel[ticket.status]}
            </span>
            {ticket.startedVia &&
              (() => {
                const Way = wayIcon[ticket.startedVia];
                return (
                  <span
                    data-ticket-way-said={ticket.startedVia}
                    className="inline-flex items-center gap-1 rounded bg-stone-100 px-1.5 py-0.5 text-[11px] font-semibold text-stone-700"
                  >
                    <Way className="size-3" /> Started by {wayLabel[ticket.startedVia]}
                  </span>
                );
              })()}
          </div>
          <p className="whitespace-pre-wrap break-words" data-ticket-problem-said>
            {ticket.problem}
          </p>
          {done && (
            <p className="rounded-lg bg-emerald-50 px-3 py-2 text-xs text-emerald-900" data-ticket-outcome-said>
              <b>Done</b>
              {ticket.solvedAt ? ` ${formatDateTime(new Date(ticket.solvedAt), timezone)}` : ""}
              {ticket.outcome ? `: ${ticket.outcome}` : "."}
            </p>
          )}
          {order && <OrderFacts order={order} link={ordersOpen} />}
          {!order && (ticket.customer || ticket.contactPhone) && (
            <p className="rounded-lg border border-stone-200 bg-stone-50 px-3 py-2 text-xs" data-ticket-contact>
              <b>{ticket.customer ?? "Someone"}</b>
              {ticket.contactPhone ? ` · ${ticket.contactPhone}` : ""}
            </p>
          )}
          {order && ordersOpen && ticket.kind === "complaint" && !done && (
            <p className="text-xs text-stone-600">
              To take the piece back or send another one, open the order: Return and Exchange are there.
            </p>
          )}

          <label className="block">
            <span className="label">Who does it</span>
            <select
              data-ticket-assign
              value={ticket.assignedToId ?? ""}
              disabled={working}
              onChange={(event) => {
                const to = event.target.value || null;
                run(() => assignTicket(id, to));
              }}
              className="input"
            >
              <option value="">Nobody yet</option>
              {/* (Someone whose account is closed keeps the ticket until it is given on.) */}
              {ticket.assignedToId && !people.some((one) => one.id === ticket.assignedToId) && (
                <option value={ticket.assignedToId}>{ticket.assignedToName}</option>
              )}
              {people.map((one) => (
                <option key={one.id} value={one.id}>
                  {one.name} · {one.called}
                </option>
              ))}
            </select>
            {ticket.assignedToId && !done && (
              <span
                data-ticket-accepted={waits ? "no" : "yes"}
                className={"mt-1 block text-xs font-semibold " + (waits ? "text-amber-700" : "text-emerald-700")}
              >
                {waits
                  ? "Not accepted yet"
                  : `Accepted${ticket.acceptedAt ? ` ${formatDateTime(new Date(ticket.acceptedAt), timezone)}` : ""}`}
              </span>
            )}
          </label>

          {ticket.dueAt && !done && due && (
            <div data-ticket-resolution>
              <span className="label">Resolution</span>
              <div
                className={
                  "flex flex-wrap items-center gap-2 rounded-lg border px-3 py-2 text-xs " +
                  (late ? "border-rose-300 bg-rose-50 text-rose-900" : due.soon ? "border-amber-300 bg-amber-50 text-amber-900" : "border-stone-200 bg-stone-50 text-stone-700")
                }
              >
                <CalendarClock className="size-4 shrink-0" />
                <span className="min-w-0 flex-1" data-ticket-due-said>
                  <b>{due.words}</b> · by {formatDateTime(new Date(ticket.dueAt), timezone)}
                </span>
                {!timing && (
                  <button
                    type="button"
                    data-ticket-more-time
                    onClick={() => {
                      setError(null);
                      setTiming(true);
                    }}
                    className="cursor-pointer font-semibold underline"
                  >
                    {late ? "Ask for more time" : "Change"}
                  </button>
                )}
              </div>
              {timing && (
                <form
                  data-ticket-time-form
                  className="mt-2 space-y-2 rounded-lg border border-stone-200 p-3"
                  onSubmit={(event) => {
                    event.preventDefault();
                    if (working) return;
                    if (late && timeWhy.trim().length < 3) return setError("Its time is over: write why it needs more time.");
                    run(
                      () => setTicketTime(id, timeDays, timeWhy),
                      () => {
                        setTiming(false);
                        setTimeWhy("");
                      },
                    );
                  }}
                >
                  <select
                    data-ticket-time-days
                    value={timeDays}
                    onChange={(event) => setTimeDays(Number(event.target.value))}
                    className="input"
                  >
                    {RESOLVE_DAYS.map((days) => (
                      <option key={days} value={days}>
                        {resolveLabel(days)}
                      </option>
                    ))}
                  </select>
                  <textarea
                    data-ticket-time-why
                    value={timeWhy}
                    rows={2}
                    maxLength={500}
                    placeholder={late ? "Why does it need more time? (a must)" : "Why? (if there is something to say)"}
                    onChange={(event) => setTimeWhy(event.target.value)}
                    className="input"
                  />
                  <div className="flex justify-end gap-2">
                    <button type="button" onClick={() => setTiming(false)} className="btn-secondary">
                      Cancel
                    </button>
                    <button type="submit" disabled={working} className="btn" data-ticket-time-save>
                      {working && <LoaderCircle className="size-4 animate-spin" />}
                      Save
                    </button>
                  </div>
                </form>
              )}
            </div>
          )}

          <div>
            <span className="label">Photos</span>
            <div className="flex flex-wrap gap-2" data-ticket-photos>
              {ticket.pictures.map((picture) => (
                <Photo
                  key={picture.id}
                  url={picture.url}
                  onRemove={async () => {
                    if (!(await confirmBox("Remove this photo from the ticket?", { yes: "Remove", danger: true }))) return;
                    run(() => removeTicketPhoto(picture.id));
                  }}
                />
              ))}
              {ticket.pictures.length < MOST_PHOTOS && <AddPhotos busy={adding || working} onFiles={addFiles} />}
              {media === "off" && ticket.pictures.length === 0 && (
                <span className="self-center text-xs text-stone-500">File storage is not connected yet.</span>
              )}
            </div>
          </div>

          <div data-ticket-secret className="rounded-lg border border-dashed border-stone-300 bg-stone-50/60 p-3">
            <span className="flex items-center gap-1.5 text-xs font-bold text-stone-800">
              <LockKeyhole className="size-3.5" /> My private notes
            </span>
            <span className="mb-2 block text-[11px] text-stone-500">Cannot be seen by anyone else.</span>
            {ticket.secret.length > 0 && (
              <ul className="mb-2 space-y-1.5">
                {ticket.secret.map((line) => (
                  <li key={line.id} data-ticket-secret-note className="rounded-md bg-white px-2.5 py-1.5 text-xs shadow-sm">
                    <span className="block whitespace-pre-wrap break-words text-stone-900">{line.body}</span>
                    <span className="text-[11px] text-stone-500">{formatDateTime(new Date(line.at), timezone)}</span>
                  </li>
                ))}
              </ul>
            )}
            <form
              className="flex items-end gap-2"
              onSubmit={(event) => {
                event.preventDefault();
                if (working || !secret.trim()) return;
                run(
                  () => addPrivateTicketNote(id, secret),
                  () => setSecret(""),
                );
              }}
            >
              <textarea
                data-ticket-secret-text
                aria-label="A private note"
                placeholder="Only for you…"
                value={secret}
                rows={1}
                maxLength={2000}
                onChange={(event) => setSecret(event.target.value)}
                className="input min-w-0 flex-1"
              />
              <button type="submit" disabled={working || !secret.trim()} className="btn-secondary" data-ticket-secret-save>
                Save
              </button>
            </form>
          </div>
        </div>

        <div className="flex min-w-0 flex-col gap-3">
          {(!done || reports.length > 0) && (
            <div data-ticket-reports>
              <div className="mb-1 flex items-center gap-2">
                <span className="label mb-0 flex-1">Daily reports</span>
                {!done && (
                  <button type="button" data-ticket-report-open onClick={() => setReporting(true)} className="btn-secondary px-2.5 py-1 text-xs">
                    <ClipboardList className="size-3.5" /> Write today&apos;s report
                  </button>
                )}
              </div>
              {ticket.reportDue && !done && (
                <p data-ticket-report-due className="mb-1.5 rounded-md bg-amber-50 px-2.5 py-1.5 text-xs font-semibold text-amber-900">
                  {ticket.assignedToId === me ? "Your report for today is due." : `${ticket.assignedToName ?? "Their"} report for today is due.`}
                </p>
              )}
              <ul className="max-h-48 space-y-1.5 overflow-y-auto">
                {reports.length === 0 && <li className="text-xs text-stone-500">No report yet. One a day while it is open.</li>}
                {[...reports].reverse().map((line) => (
                  <li key={line.id} data-ticket-line="report" className="rounded-lg border-l-4 border-sky-400 bg-sky-50 px-3 py-2 text-xs">
                    <span className="block whitespace-pre-wrap break-words text-sm text-stone-900">{line.body}</span>
                    <span className="text-stone-500">
                      {line.by} · {formatDateTime(new Date(line.at), timezone)}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}
          <div>
            <span className="label">What was done</span>
            <ul className="max-h-64 space-y-1.5 overflow-y-auto" data-ticket-lines>
              {story.length === 0 && <li className="text-xs text-stone-500">Nothing yet. Write a note after every call.</li>}
              {story.map((line) => (
                <li
                  key={line.id}
                  data-ticket-line={line.kind}
                  className={
                    line.kind === "note"
                      ? "rounded-lg bg-stone-100 px-3 py-2 text-xs"
                      : "px-1 text-[11px] text-stone-500"
                  }
                >
                  {line.kind === "note" ? (
                    <>
                      <span className="block whitespace-pre-wrap break-words text-sm text-stone-900">{line.body}</span>
                      <span className="text-stone-500">
                        {line.by} · {formatDateTime(new Date(line.at), timezone)}
                      </span>
                    </>
                  ) : (
                    `${line.body} · ${line.by} · ${formatDateTime(new Date(line.at), timezone)}`
                  )}
                </li>
              ))}
            </ul>
          </div>
          <form
            className="flex items-end gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              if (working || !note.trim()) return;
              run(
                () => addTicketNote(id, note),
                () => setNote(""),
              );
            }}
          >
            <textarea
              data-ticket-note
              aria-label="Add a note"
              placeholder="Add a note: what the customer said, what was agreed…"
              value={note}
              rows={2}
              maxLength={2000}
              onChange={(event) => setNote(event.target.value)}
              className="input min-w-0 flex-1"
            />
            <button type="submit" disabled={working || !note.trim()} className="btn-secondary" data-ticket-note-add>
              <StickyNote className="size-4" /> Add
            </button>
          </form>

          {error && (
            <p role="alert" className="font-semibold text-rose-700" data-ticket-error>
              {error}
            </p>
          )}

          {late && !waits && !closing && !timing && (
            <p data-ticket-late role="alert" className="flex items-start gap-2 rounded-lg border border-rose-300 bg-rose-50 px-3 py-2 text-xs text-rose-900">
              <TriangleAlert className="mt-0.5 size-4 shrink-0" />
              <span>
                <b>Its time is over.</b> Mark it as done, or ask for more time and say why.
              </span>
            </p>
          )}
          {waits ? (
            // Nothing moves before the person it is given to takes it.
            <div
              data-ticket-waits
              className="mt-auto flex flex-wrap items-center gap-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2.5 text-xs text-amber-900"
            >
              <Hand className="size-4 shrink-0" />
              {ticket.assignedToId === me ? (
                <>
                  <span className="min-w-0 flex-1">
                    <b>This ticket is given to you.</b> Accept it to start working on it.
                  </span>
                  <button type="button" disabled={working} onClick={() => run(() => acceptTicket(id))} className="btn" data-ticket-accept>
                    {working && <LoaderCircle className="size-4 animate-spin" />}
                    <Check className="size-4" /> Accept
                  </button>
                </>
              ) : (
                <span className="min-w-0 flex-1">
                  <b>Waiting for {ticket.assignedToName ?? "them"} to accept it.</b> Until then it can&apos;t be moved on.
                </span>
              )}
            </div>
          ) : closing && !done ? (
            <form
              data-ticket-done-form
              className="space-y-2 rounded-lg border border-emerald-200 bg-emerald-50 p-3"
              onSubmit={(event) => {
                event.preventDefault();
                if (working) return;
                if (mustSay && outcome.trim().length < 2) return setError("Write how it was solved.");
                run(
                  () => solveTicket(id, outcome, canRelease && offHold),
                  () => setClosing(false),
                );
              }}
            >
              <label className="block">
                <span className="label">{mustSay ? "How was it solved?" : "How did it end? (if there is something to say)"}</span>
                <textarea
                  data-ticket-outcome
                  data-autofocus
                  value={outcome}
                  rows={2}
                  maxLength={1000}
                  placeholder={ticket.kind === "stock" ? "Changed to L, Black" : ""}
                  onChange={(event) => setOutcome(event.target.value)}
                  className="input"
                />
              </label>
              {canRelease && (
                <label className="flex cursor-pointer items-center gap-2 text-xs font-semibold text-emerald-900">
                  <input
                    type="checkbox"
                    data-ticket-offhold
                    checked={offHold}
                    onChange={(event) => setOffHold(event.target.checked)}
                    className="size-4 accent-emerald-700"
                  />
                  Take {order?.name} off hold for packing, so it can be packed
                </label>
              )}
              <div className="flex justify-end gap-2">
                <button type="button" onClick={() => setClosing(false)} className="btn-secondary">
                  Not yet
                </button>
                <button type="submit" disabled={working} className="btn" data-ticket-done>
                  {working && <LoaderCircle className="size-4 animate-spin" />}
                  <Check className="size-4" /> Done
                </button>
              </div>
            </form>
          ) : (
            <div className="mt-auto flex flex-wrap items-center justify-end gap-2" data-ticket-steps>
              {done ? (
                <button type="button" disabled={working} onClick={() => run(() => reopenTicket(id))} className="btn-secondary" data-ticket-reopen>
                  <RotateCcw className="size-4" /> Open it again
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    disabled={working}
                    data-ticket-move={ticket.status === "open" ? "waiting" : "open"}
                    title={ticket.status === "open" ? "Asked, and waiting for the answer" : "Back to the list of what is to do"}
                    onClick={() => run(() => moveTicket(id, ticket.status === "open" ? "waiting" : "open"))}
                    className="btn-secondary"
                  >
                    {ticket.status === "open" ? (
                      <>
                        <Hourglass className="size-4" /> Waiting for an answer
                      </>
                    ) : (
                      <>
                        <RotateCcw className="size-4" /> Back to Open
                      </>
                    )}
                  </button>
                  <button
                    type="button"
                    disabled={working}
                    data-ticket-close
                    onClick={() => {
                      setError(null);
                      setClosing(true);
                    }}
                    className="btn"
                  >
                    <Check className="size-4" /> Mark as done
                  </button>
                </>
              )}
            </div>
          )}
        </div>
      </div>
    </Modal>
    {reporting && (
      <ReportBox
        ticketId={id}
        name={ticketName(ticket.number)}
        about={[ticket.customer, ticket.orderName].filter(Boolean).join(" · ") || null}
        onClose={() => setReporting(false)}
        onSaved={reload}
      />
    )}
    </>
  );
}

/* ---------- The board ---------- */

export function TicketsBoard({
  cards,
  people,
  me,
  timezone,
  media,
  ordersOpen,
  doneDays,
  start,
  opened,
}: {
  cards: TicketCard[];
  people: TicketPerson[];
  me: string;
  timezone: string;
  media: MediaMode;
  // The page of an order can be opened (not by the Logistics Manager).
  ordersOpen: boolean;
  // How long a ticket that is done stays on the board.
  doneDays: number;
  // Come from an order ("Make a ticket"): the pop-up opens about it.
  start: TicketStart | null;
  // Come from a link to one ticket: it opens.
  opened: string | null;
}) {
  const [kind, setKind] = useState<TicketKind | "">("");
  const [mine, setMine] = useState(false);
  const [making, setMaking] = useState<{ start: TicketStart | null } | null>(start ? { start } : null);
  const [open, setOpen] = useState<string | null>(opened);
  // The time, for the age on each row: it moves on every minute.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);
  // (A link that started or opened something has done its work.)
  const settle = () => {
    if (start || opened) window.history.replaceState(null, "", "/tickets");
  };

  const active = cards.filter((card) => card.status !== "solved");
  const shown = cards.filter((card) => (!kind || card.kind === kind) && (!mine || card.assignedToId === me));
  const chip = (on: boolean) =>
    "cursor-pointer rounded-full border px-3 py-1 text-xs font-semibold " +
    (on ? "border-brand bg-brand text-white" : "border-stone-300 bg-white text-stone-700 hover:bg-stone-100");

  return (
    <div data-tickets>
      <div className="mb-3 flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-xl leading-tight font-bold tracking-tight">Tickets</h1>
          <p className="mt-0.5 text-xs text-stone-500">
            Stock problems, complaints, requests and queries: who does each, and whether it is done.
          </p>
        </div>
        <button type="button" data-ticket-new onClick={() => setMaking({ start: null })} className="btn">
          <Plus className="size-4" /> New ticket
        </button>
      </div>

      <div className="mb-3 flex flex-wrap items-center gap-1.5" data-ticket-filters>
        <button type="button" aria-pressed={kind === ""} data-ticket-filter="all" onClick={() => setKind("")} className={chip(kind === "")}>
          All · {active.length}
        </button>
        {ticketKinds.map((one) => (
          <button
            key={one}
            type="button"
            aria-pressed={kind === one}
            data-ticket-filter={one}
            onClick={() => setKind(kind === one ? "" : one)}
            className={chip(kind === one)}
          >
            {kindLabel[one]} · {active.filter((card) => card.kind === one).length}
          </button>
        ))}
        <div className="ml-auto inline-flex rounded-full border border-stone-300 bg-white p-0.5" role="group" data-ticket-scope>
          <button
            type="button"
            aria-pressed={!mine}
            data-ticket-all
            onClick={() => setMine(false)}
            className={
              "cursor-pointer rounded-full px-3 py-1 text-xs font-semibold " +
              (!mine ? "bg-stone-800 text-white" : "text-stone-600 hover:bg-stone-100")
            }
          >
            See all
          </button>
          <button
            type="button"
            aria-pressed={mine}
            data-ticket-mine
            onClick={() => setMine(true)}
            className={
              "cursor-pointer rounded-full px-3 py-1 text-xs font-semibold " +
              (mine ? "bg-stone-800 text-white" : "text-stone-600 hover:bg-stone-100")
            }
          >
            <UserRound className="mr-1 inline size-3.5 align-[-2px]" />
            Show mine · {active.filter((card) => card.assignedToId === me).length}
          </button>
        </div>
      </div>

      <div className="grid items-start gap-3 md:grid-cols-3" data-ticket-board>
        {ticketStatuses.map((status) => {
          const look = listLook[status];
          const rows = shown
            .filter((card) => card.status === status)
            // (The oldest first while it is to do; the newest done first.)
            .sort((a, b) =>
              status === "solved"
                ? (b.solvedAt ?? "").localeCompare(a.solvedAt ?? "")
                : a.createdAt.localeCompare(b.createdAt),
            );
          return (
            <section key={status} data-ticket-list={status} className="min-w-0 overflow-hidden rounded-xl border border-stone-200 bg-white">
              <header title={look.hint} className={"flex min-h-11 items-center gap-2 px-3 py-2 " + look.head}>
                <look.icon className="size-[18px] shrink-0" strokeWidth={2} />
                <h2 className="min-w-0 flex-1 text-sm font-bold">
                  {statusLabel[status]}{" "}
                  {status === "solved" && <span className="ml-1 text-[11px] font-semibold opacity-70">last {doneDays} days</span>}
                </h2>
                <span data-ticket-list-count className="rounded-full bg-white px-2.5 py-0.5 text-xs font-bold tabular-nums shadow-sm">
                  {rows.length}
                </span>
              </header>
              {rows.length === 0 ? (
                <p className="px-3 py-8 text-center text-xs text-stone-500">Nothing here</p>
              ) : (
                <ul className="max-h-[calc(100dvh-15rem)] min-h-24 divide-y divide-stone-100 overflow-y-auto">
                  {rows.map((card) => {
                    const since = now - new Date(card.updatedAt).getTime();
                    const due = status !== "solved" && card.dueAt ? dueWords(card.dueAt, now) : null;
                    const waiting = awaitsAccept(card);
                    return (
                      <li key={card.id}>
                        <button
                          type="button"
                          data-ticket={ticketName(card.number)}
                          aria-label={`Open ticket ${ticketName(card.number)}`}
                          onClick={() => setOpen(card.id)}
                          className={
                            "block w-full cursor-pointer border-l-4 px-3 py-2.5 text-left hover:bg-black/5 " +
                            (due?.late ? "border-rose-400" : card.reportDue && status !== "solved" ? "border-amber-400" : "border-transparent")
                          }
                        >
                          <span className="flex items-center gap-1.5">
                            <b data-ticket-number className="text-sm tabular-nums">
                              {ticketName(card.number)}
                            </b>
                            <KindChip kind={card.kind} reason={card.reason} />
                            <span
                              suppressHydrationWarning
                              data-ticket-updated={`Updated ${agoWords(since)}`}
                              title={`Last update ${formatDateTime(new Date(card.updatedAt), timezone)}`}
                              className="ml-auto shrink-0 text-[11px] text-stone-500 tabular-nums after:content-[attr(data-ticket-updated)]"
                            />
                          </span>
                          {(card.customer || card.orderName) && (
                            <span className="mt-1 flex min-w-0 items-baseline gap-1.5 text-sm" data-ticket-about>
                              {card.customer && <b className="truncate text-stone-900">{card.customer}</b>}
                              {card.orderName && (
                                <span className="shrink-0 rounded bg-stone-100 px-1.5 text-xs font-semibold text-stone-700 tabular-nums">
                                  {card.orderName}
                                </span>
                              )}
                            </span>
                          )}
                          <span className="mt-0.5 line-clamp-2 text-xs break-words text-stone-700" data-ticket-said>
                            {card.problem}
                          </span>
                          {status === "solved" && card.outcome && (
                            <span className="mt-0.5 block truncate text-xs text-emerald-800" data-ticket-ended>
                              {card.outcome}
                            </span>
                          )}
                          <span className="mt-1.5 grid grid-cols-2 gap-x-2 text-[11px] text-stone-500">
                            <span className="truncate" data-ticket-made-by>
                              Made by <b className="font-semibold text-stone-700">{card.createdByName}</b>
                            </span>
                            <span
                              data-ticket-person-said
                              className={
                                "inline-flex min-w-0 items-center gap-1 " +
                                (card.assignedToName ? "text-stone-700" : status === "solved" ? "" : "text-amber-700")
                              }
                            >
                              <UserRound className="size-3 shrink-0" />
                              <span className="truncate font-semibold">{card.assignedToName ?? "Nobody yet"}</span>
                            </span>
                          </span>
                          {(waiting || due || (card.reportDue && status !== "solved") || card.notes > 0 || card.reports > 0 || card.photos > 0) && (
                            <span className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[11px] text-stone-500">
                              {waiting && (
                                <span data-ticket-unaccepted className="rounded bg-amber-100 px-1.5 py-0.5 font-semibold text-amber-900">
                                  Not accepted
                                </span>
                              )}
                              {due && (
                                <span
                                  suppressHydrationWarning
                                  data-ticket-due={due.words}
                                  className={
                                    "rounded px-1.5 py-0.5 font-semibold after:content-[attr(data-ticket-due)] " +
                                    (due.late ? "bg-rose-100 text-rose-800" : due.soon ? "bg-amber-50 text-amber-800" : "bg-stone-100 text-stone-600")
                                  }
                                />
                              )}
                              {card.reportDue && status !== "solved" && (
                                <span data-ticket-report-due-chip className="rounded bg-sky-100 px-1.5 py-0.5 font-semibold text-sky-900">
                                  Report due
                                </span>
                              )}
                              {card.reports > 0 && (
                                <span className="inline-flex items-center gap-0.5" title={`${card.reports} daily reports`}>
                                  <ClipboardList className="size-3" /> {card.reports}
                                </span>
                              )}
                              {card.notes > 0 && (
                                <span className="inline-flex items-center gap-0.5" title={`${card.notes} notes`}>
                                  <StickyNote className="size-3" /> {card.notes}
                                </span>
                              )}
                              {card.photos > 0 && (
                                <span className="inline-flex items-center gap-0.5" title={`${card.photos} photos`}>
                                  <ImagePlus className="size-3" /> {card.photos}
                                </span>
                              )}
                            </span>
                          )}
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>
          );
        })}
      </div>

      {making && (
        <NewTicket
          people={people}
          media={media}
          start={making.start}
          onOpen={(id) => {
            setMaking(null);
            setOpen(id);
            settle();
          }}
          onClose={() => {
            setMaking(null);
            settle();
          }}
        />
      )}
      {open && !making && (
        <TicketBox
          key={open}
          id={open}
          me={me}
          people={people}
          timezone={timezone}
          media={media}
          ordersOpen={ordersOpen}
          onClose={() => {
            setOpen(null);
            settle();
          }}
        />
      )}
    </div>
  );
}
