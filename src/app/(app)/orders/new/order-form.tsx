"use client";

import { askText, confirmBox } from "@/components/ask";
import { IDLE_AFTER, idleFor, onWake } from "@/components/idle";
import {
  ArrowUpRight,
  Building2,
  CalendarDays,
  Check,
  ChevronDown,
  Clock,
  Gift,
  Globe,
  Hash,
  MapPin,
  LoaderCircle,
  MapPinned,
  Minus,
  Package,
  Plus,
  Quote,
  Repeat,
  Search,
  Smartphone,
  Trash2,
  TriangleAlert,
  Undo2,
  User,
  UserRound,
  Users,
} from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { useRouter } from "next/navigation";
import {
  startTransition,
  useActionState,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  useTransition,
} from "react";
import type { ActionState } from "@/components/action-form";
import { cameFromInside } from "@/lib/came-from";
import { GIFT_SIZES } from "@/lib/gift";
import { colorDot } from "@/lib/colors";
import {
  cleanPhone,
  localPhone,
  formatMoney,
  keepPlainDigits,
  pieceWords,
  samePhone,
  variantLabel,
  zeroFirst,
} from "@/lib/format";
import { areaChoices, areaSearch } from "@/lib/area-names";
import { COUNTRIES, DEFAULT_COUNTRY, UAE_AREAS, UAE_CITIES } from "@/lib/locations";
import { type HeldPiece, piecesOf, piecesPicked } from "@/lib/held";
import { pieceCost } from "@/lib/offer";
import { pinHref, readPin } from "@/lib/pin";
import { PrintPicker, type PrintChoice } from "@/components/prints";
import { NO_PRINT } from "@/lib/prints-look";
import { PiecePicker } from "../order-actions";
import type { PinAddress } from "@/lib/pin-address";
import {
  createOrder,
  findPinAddress,
  sameOrderLately,
  lookupCustomer,
  lookupName,
  releaseShipperRef,
  watchShipperRef,
} from "../actions";

export type OrderVariant = {
  id: string;
  sku: string;
  size: string | null;
  color: string | null;
  price: number;
  stock: number;
};

export type OrderProduct = {
  id: string;
  name: string;
  category: string | null;
  photo: string | null;
  // What 2, 3 and 4 pieces of this product cost together (see lib/offer.ts).
  price2: number | null;
  price3: number | null;
  price4: number | null;
  // Orders for it stop at zero: no order for pieces that are not in stock.
  stop: boolean;
  // Printed after the order comes in: the customer chooses the print.
  printed: boolean;
  colors: (string | null)[];
  sizes: (string | null)[];
  variants: OrderVariant[];
};

// One line of the order. Color and size are "undefined" until chosen; null
// means the product simply has no color (or size) to choose.
type Row = {
  key: number;
  productId: string;
  color: string | null | undefined;
  size: string | null | undefined;
  // The print chosen, for a product that is printed to order.
  print?: string | null;
  quantity: string;
  // Only used once someone types their own price; until then the price
  // comes from the product and follows how many pieces are ordered.
  unitPrice: string;
  priceTyped?: boolean;
};

const blank = (key: number): Row => ({
  key,
  productId: "",
  color: undefined,
  size: undefined,
  quantity: "1",
  unitPrice: "",
});

type Customer = {
  name: string;
  phone: string;
  phone2: string;
  country: string;
  city: string;
  area: string;
  street: string;
};

const noCustomer = (name = "", phone = ""): Customer => ({
  name,
  phone,
  phone2: "",
  country: DEFAULT_COUNTRY,
  city: "",
  area: "",
  street: "",
});

// The place the customer sent on WhatsApp ("Location"), pasted as it came.
// It says at once whether the exact spot was found in it.
// What a pasted pin told about the address: still being asked, or found
// (and which of City, Area and Street it filled in).
type PinLook = { pin: string; found: PinAddress | null; filled: string[] } | { pin: string; asking: true };

function PinField({
  value,
  onChange,
  look,
  onUse,
  now,
}: {
  value: string;
  onChange: (pin: string) => void;
  look: PinLook | null;
  onUse: (found: PinAddress) => void;
  // The address as it is now: "Use it" is offered when the pin says otherwise.
  now: { city: string; area: string; street: string };
}) {
  const read = readPin(value);
  const href = "error" in read ? null : pinHref(read.pin, read.point);
  const shown = look && look.pin === value ? look : null;
  const found = shown && "found" in shown ? shown.found : null;
  const differs =
    !!found &&
    (found.city !== now.city ||
      (!!found.area && found.area !== now.area) ||
      (!!found.street && !now.street.toLowerCase().includes(found.street.toLowerCase())));
  return (
    <label className="mt-4 block max-sm:mt-2.5" data-order-pin-field>
      <Label>Pin location</Label>
      <IconBox icon={MapPinned}>
        <input
          name="pin"
          value={value}
          onChange={(event) => onChange(event.target.value)}
          maxLength={1000}
          autoComplete="off"
          placeholder="Paste the location the customer sent on WhatsApp (optional)"
          className={inside}
        />
      </IconBox>
      {value.trim() !== "" && (
        <span className="mt-1 flex flex-wrap items-center gap-2 text-xs" data-pin-check>
          {"error" in read ? (
            <span className="font-semibold text-red-700">{read.error}</span>
          ) : (
            <>
              <span className="font-semibold text-emerald-700">
                {read.point ? "✓ Exact place found." : "✓ Map link saved. The rider opens it to see the place."}
              </span>
              {href && (
                <a href={href} target="_blank" rel="noreferrer" className="font-bold text-brand underline">
                  Check it on the map
                </a>
              )}
            </>
          )}
        </span>
      )}
      {shown && (
        <span className="mt-1 flex flex-wrap items-center gap-2 text-xs text-stone-700" data-pin-address>
          {"asking" in shown ? (
            <span className="inline-flex items-center gap-1 text-stone-500">
              <LoaderCircle className="size-3.5 animate-spin" /> Finding the address…
            </span>
          ) : shown.found ? (
            <>
              <span data-pin-address-found>
                <b>Address from the pin:</b>{" "}
                {[shown.found.area, shown.found.city].filter(Boolean).join(", ")}
                {shown.found.street ? ` · ${shown.found.street}` : ""}
              </span>
              {shown.filled.length > 0 && (
                <span className="font-semibold text-emerald-700" data-pin-address-filled>
                  ✓ Filled in: {shown.filled.join(", ")}. Add the apartment or villa number.
                </span>
              )}
              {differs && (
                <button
                  type="button"
                  data-pin-address-use
                  onClick={(event) => {
                    event.preventDefault();
                    onUse(shown.found!);
                  }}
                  className="cursor-pointer font-bold text-brand underline"
                >
                  Use it
                </button>
              )}
            </>
          ) : (
            <span className="text-stone-500" data-pin-address-none>
              The address could not be read from this pin: please type it.
            </span>
          )}
        </span>
      )}
    </label>
  );
}

const left = (n: number) => (n > 0 ? `${n} left` : "out of stock");
const OTHER = "__other__";

/* ---------- Small pieces ---------- */

// A field with its icon in a box on the left, as in the design.
function IconBox({
  icon: Icon,
  children,
  className = "",
}: {
  icon: typeof User;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <span
      className={
        "flex h-10 overflow-hidden rounded-lg border border-stone-200 bg-white focus-within:border-brand focus-within:ring-1 focus-within:ring-brand max-md:h-9 " +
        className
      }
    >
      <span className="flex w-11 shrink-0 items-center justify-center border-r border-stone-200 text-stone-800 max-md:hidden">
        <Icon className="size-[18px]" strokeWidth={2} />
      </span>
      {children}
    </span>
  );
}

function Label({ children, required }: { children: React.ReactNode; required?: boolean }) {
  return (
    <span className="mb-1.5 block text-[13px] font-semibold text-stone-800">
      {children}
      {required && <span className="text-rose-600"> *</span>}
    </span>
  );
}

const inside = "min-w-0 flex-1 bg-transparent px-3 text-sm outline-none placeholder:text-stone-400";
const selectInside = inside + " cursor-pointer appearance-none pr-8 font-semibold";

// A dropdown inside an icon box, with its little arrow.
function Arrow() {
  return (
    <ChevronDown className="pointer-events-none absolute top-1/2 right-2.5 size-4 -translate-y-1/2 text-stone-700" />
  );
}

// City or area: a list to pick from where we have one, with "Other…" to type
// a place that is missing; a plain box to type in otherwise.
function PlaceField({
  label,
  value,
  options,
  placeholder,
  onChange,
}: {
  label: string;
  value: string;
  options: string[] | null;
  placeholder: string;
  onChange: (value: string) => void;
}) {
  if (!options) {
    return (
      <input
        aria-label={label}
        value={value}
        placeholder={label}
        onChange={(event) => onChange(event.target.value)}
        className={inside}
      />
    );
  }
  const list = value && !options.includes(value) ? [value, ...options] : options;
  return (
    <span className="relative flex min-w-0 flex-1">
      <select
        aria-label={label}
        value={value}
        onChange={async (event) => {
          if (event.target.value !== OTHER) return onChange(event.target.value);
          const typed = ((await askText(`Type the ${label.toLowerCase()}:`, { title: label })) ?? "").trim();
          if (typed) onChange(typed.slice(0, 60));
        }}
        className={selectInside + (value ? "" : " font-medium text-stone-900")}
      >
        <option value="">{placeholder}</option>
        {list.map((option) => (
          <option key={option} value={option}>
            {option}
          </option>
        ))}
        <option value={OTHER}>Other…</option>
      </select>
      <Arrow />
    </span>
  );
}

// All the areas of the UAE, city by city (the list the riders' map finds an
// order's place in). It is large, so it is fetched after the page is up;
// until then the best-known areas are offered.
let allAreas: Record<string, string[]> | null = null;
function useAreas(city: string): { areas: string[]; ready: boolean } {
  const [all, setAll] = useState(allAreas);
  useEffect(() => {
    if (allAreas) return;
    let gone = false;
    import("@/data/uae-areas.json").then((file) => {
      const byCity = (file.default ?? file) as unknown as Record<string, [string, number, number][]>;
      allAreas = Object.fromEntries(
        Object.entries(byCity).map(([name, rows]) => [name, areaChoices(UAE_AREAS[name] ?? [], rows.map((row) => row[0]))]),
      );
      if (!gone) setAll(allAreas);
    });
    return () => {
      gone = true;
    };
  }, []);
  return { areas: all?.[city] ?? UAE_AREAS[city] ?? [], ready: all !== null };
}

// No more than this many names are put in the list at once: the rest come
// by typing a few letters.
const SHOWN = 100;

// A dropdown with a search box inside it: click it, type a few letters, pick.
// With `anyName`, a name that is not in the list can be used as typed;
// without it only the names of the list can be picked.
function SearchSelect({
  icon,
  label,
  value,
  options,
  placeholder,
  emptyText,
  anyName = false,
  onChange,
}: {
  icon: typeof User;
  label: string;
  value: string;
  options: string[];
  placeholder: string;
  emptyText: string;
  anyName?: boolean;
  onChange: (value: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  const words = query.trim().toLowerCase();
  const typed = query.trim().slice(0, 60);
  const fitting = useMemo(() => areaSearch(options, words), [options, words]);
  const matches = fitting.slice(0, words ? SHOWN / 2 : SHOWN);
  // Typed something that is not in the list: offer to use it as it is.
  const custom =
    anyName && typed && !options.some((option) => option.toLowerCase() === words) ? typed : null;
  const choices = custom ? [...matches, custom] : matches;

  useEffect(() => {
    if (!open) return;
    const outside = (event: MouseEvent) => {
      if (!box.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", outside);
    return () => document.removeEventListener("mousedown", outside);
  }, [open]);

  const pick = (choice: string | undefined) => {
    if (!choice) return;
    onChange(choice);
    setOpen(false);
  };

  return (
    <div ref={box} className="relative">
      <IconBox icon={icon} className={open ? "border-brand ring-1 ring-brand" : ""}>
        <span className="relative flex min-w-0 flex-1">
          <button
            type="button"
            aria-label={label}
            aria-haspopup="listbox"
            aria-expanded={open}
            onClick={() => {
              setQuery("");
              setActive(0);
              setOpen((was) => !was);
            }}
            className={
              "w-full truncate text-left " +
              selectInside +
              (value ? "" : " font-medium text-stone-900")
            }
          >
            {value || placeholder}
          </button>
          <Arrow />
        </span>
      </IconBox>
      {open && (
        <div
          data-search-select
          className="absolute inset-x-0 top-full z-30 mt-1 min-w-56 overflow-hidden rounded-lg border border-stone-200 bg-white shadow-lg"
        >
          <div className="flex items-center gap-2 border-b border-stone-200 px-2.5">
            <Search className="size-4 shrink-0 text-stone-400" />
            <input
              autoFocus
              aria-label={`Search ${label.toLowerCase()}`}
              autoComplete="off"
              value={query}
              placeholder={`Search ${label.toLowerCase()}…`}
              onChange={(event) => {
                setQuery(event.target.value);
                setActive(0);
              }}
              onKeyDown={(event) => {
                if (event.key === "ArrowDown") {
                  event.preventDefault();
                  setActive((index) => Math.min(index + 1, choices.length - 1));
                } else if (event.key === "ArrowUp") {
                  event.preventDefault();
                  setActive((index) => Math.max(index - 1, 0));
                } else if (event.key === "Enter") {
                  // Enter picks; it must not send the whole order.
                  event.preventDefault();
                  pick(choices[active]);
                } else if (event.key === "Escape") {
                  setOpen(false);
                }
              }}
              className="h-9 min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-stone-400"
            />
          </div>
          <ul role="listbox" className="max-h-60 overflow-y-auto py-1">
            {choices.length === 0 && (
              <li data-search-none className="px-3 py-2 text-sm text-stone-500">
                {emptyText}
              </li>
            )}
            {choices.map((choice, index) => (
              <li
                key={choice === custom ? "\u0000custom" : choice}
                role="option"
                aria-selected={index === active}
                onMouseEnter={() => setActive(index)}
                onMouseDown={(event) => {
                  event.preventDefault();
                  pick(choice);
                }}
                className={
                  "flex cursor-pointer items-center gap-2 px-3 py-1.5 text-sm " +
                  (index === active ? "bg-brand-50" : "") +
                  (choice === value ? " font-bold text-brand" : "")
                }
              >
                {choice === custom ? (
                  <>
                    <Plus className="size-3.5 text-brand" /> Use “{choice}”
                  </>
                ) : (
                  choice
                )}
              </li>
            ))}
            {fitting.length > matches.length && (
              <li data-search-more className="px-3 py-1.5 text-xs text-stone-500">
                {fitting.length - matches.length} more: type a few letters of the name to find it.
              </li>
            )}
          </ul>
        </div>
      )}
    </div>
  );
}

// A box to type in that also offers saved lines to pick from.
function SuggestInput({
  icon,
  name,
  label,
  value,
  options,
  placeholder,
  onChange,
}: {
  icon: typeof User;
  name: string;
  label: string;
  value: string;
  options: string[];
  placeholder: string;
  onChange: (value: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const input = useRef<HTMLInputElement>(null);
  const words = value.trim().toLowerCase();
  // Everything while the box is empty or already holds a saved line;
  // otherwise only the saved lines that match what is typed.
  const exact = options.some((option) => option.toLowerCase() === words);
  const matches =
    words && !exact ? options.filter((option) => option.toLowerCase().includes(words)) : options;
  const shown = open && matches.length > 0;

  const pick = (choice: string) => {
    onChange(choice);
    setOpen(false);
  };

  return (
    <div className="relative">
      <IconBox icon={icon}>
        <span className="relative flex min-w-0 flex-1">
          <input
            ref={input}
            name={name}
            role="combobox"
            aria-label={label}
            aria-expanded={shown}
            aria-controls={`${name}-options`}
            autoComplete="off"
            value={value}
            placeholder={placeholder}
            onFocus={() => {
              setActive(-1);
              setOpen(true);
            }}
            onBlur={() => setOpen(false)}
            onChange={(event) => {
              onChange(event.target.value);
              setActive(-1);
              setOpen(true);
            }}
            onKeyDown={(event) => {
              if (event.key === "ArrowDown") {
                event.preventDefault();
                setOpen(true);
                setActive((index) => Math.min(index + 1, matches.length - 1));
              } else if (event.key === "ArrowUp") {
                event.preventDefault();
                setActive((index) => Math.max(index - 1, -1));
              } else if (event.key === "Enter" && shown && active >= 0) {
                event.preventDefault();
                pick(matches[active]);
              } else if (event.key === "Escape") {
                setOpen(false);
              }
            }}
            className={inside + " pr-9"}
          />
          <button
            type="button"
            tabIndex={-1}
            aria-label={`Saved ${label.toLowerCase()}s`}
            // Keeps the box focused so the list can open under it.
            onMouseDown={(event) => {
              event.preventDefault();
              input.current?.focus();
              setActive(-1);
              setOpen(!shown);
            }}
            className="absolute inset-y-0 right-0 flex w-9 cursor-pointer items-center justify-center text-stone-700"
          >
            <ChevronDown className="size-4" />
          </button>
        </span>
      </IconBox>
      {shown && (
        <ul
          id={`${name}-options`}
          role="listbox"
          className="absolute inset-x-0 top-full z-30 mt-1 max-h-60 overflow-y-auto rounded-lg border border-stone-200 bg-white py-1 shadow-lg"
        >
          {matches.map((option, index) => (
            <li
              key={option}
              role="option"
              aria-selected={index === active}
              onMouseEnter={() => setActive(index)}
              onMouseDown={(event) => {
                event.preventDefault();
                pick(option);
              }}
              className={
                "cursor-pointer px-3 py-1.5 text-sm " + (index === active ? "bg-brand-50" : "")
              }
            >
              {option}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/* ---------- Product search box ---------- */

function ProductPicker({
  products,
  value,
  onPick,
}: {
  products: OrderProduct[];
  value: string;
  onPick: (product: OrderProduct) => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const selected = products.find((product) => product.id === value);
  const words = query.trim().toLowerCase();
  const matches = products
    .filter((product) =>
      `${product.name} ${product.category ?? ""} ${product.variants.map((v) => v.sku).join(" ")}`
        .toLowerCase()
        .includes(words),
    )
    .slice(0, 40);

  const pick = (product: OrderProduct | undefined) => {
    if (!product) return;
    onPick(product);
    setOpen(false);
  };

  return (
    <div className="relative min-w-0 flex-1">
      <input
        role="combobox"
        aria-label="Product"
        aria-expanded={open}
        aria-controls="product-options"
        autoComplete="off"
        placeholder="Choose product…"
        value={open ? query : (selected?.name ?? "")}
        onFocus={() => {
          setQuery("");
          setActive(0);
          setOpen(true);
        }}
        onBlur={() => setOpen(false)}
        onChange={(event) => {
          setQuery(event.target.value);
          setActive(0);
          setOpen(true);
        }}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown") {
            event.preventDefault();
            setActive((index) => Math.min(index + 1, matches.length - 1));
          } else if (event.key === "ArrowUp") {
            event.preventDefault();
            setActive((index) => Math.max(index - 1, 0));
          } else if (event.key === "Enter") {
            event.preventDefault();
            if (open) pick(matches[active]);
          } else if (event.key === "Escape") {
            setOpen(false);
          }
        }}
        className="h-10 w-full rounded-lg max-md:h-9 border border-stone-200 bg-white pr-8 pl-3 text-sm font-semibold outline-none placeholder:font-medium placeholder:text-stone-400 focus:border-brand focus:ring-1 focus:ring-brand"
      />
      <Arrow />
      {open && (
        <ul
          id="product-options"
          role="listbox"
          className="absolute z-30 mt-1 max-h-72 w-full min-w-72 overflow-y-auto rounded-lg border border-stone-200 bg-white shadow-lg"
        >
          {matches.length === 0 && (
            <li className="px-3 py-2 text-sm text-stone-500">No product matches.</li>
          )}
          {matches.map((product, index) => {
            const stock = product.variants.reduce((sum, v) => sum + Math.max(0, v.stock), 0);
            return (
              <li
                key={product.id}
                role="option"
                aria-selected={index === active}
                // Keeps the box focused so the click lands before it closes.
                onMouseDown={(event) => {
                  event.preventDefault();
                  pick(product);
                }}
                onMouseEnter={() => setActive(index)}
                className={
                  "flex cursor-pointer items-center gap-2.5 px-2.5 py-1.5 text-sm " +
                  (index === active ? "bg-brand-50" : "")
                }
              >
                <span className="size-8 shrink-0 overflow-hidden rounded-md border border-stone-200 bg-stone-100">
                  {product.photo && (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={product.photo} alt="" className="size-full object-cover" />
                  )}
                </span>
                <span className="min-w-0 flex-1 truncate">
                  <span className="font-semibold">{product.name}</span>
                  {product.category && (
                    <span className="text-stone-500"> · {product.category}</span>
                  )}
                </span>
                <span
                  className={
                    "shrink-0 text-xs tabular-nums " +
                    (stock > 0 ? "text-stone-500" : "font-semibold text-rose-700")
                  }
                >
                  {stock > 0 ? `${stock} in stock` : "Out of stock"}
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

/* ---------- Draft: a half-typed order survives a refresh ---------- */

const DRAFT_KEY = "fashinto:new-order:3";
const UNSET = "\u0000unset";

type Draft = {
  rows: Row[];
  customer: Customer;
  shipperRef: string;
  shippingFee: string;
  // Empty while the COD simply follows the order total.
  cod: string;
  instruction: string;
  // When the customer wants the parcel ("After 6 PM").
  deliveryTime?: string;
  // The place the customer sent on WhatsApp, as pasted.
  pin?: string;
  // "Add a gift": ticked, what it is, and its size.
  gift?: boolean;
  giftNote?: string;
  giftSize?: string;
  notes: string;
  // True while the description is the one written out from the items.
  notesAuto?: boolean;
  // Only kept when a day other than today was picked.
  orderDate?: string;
  // True while the FO number is still the one the system filled in.
  refAuto?: boolean;
};

// A draft belongs to the person who typed it: on a shared computer the next
// person to sign in must not be handed someone else's half-typed order.
const draftKeyFor = (userId: string) => `${DRAFT_KEY}:${userId}`;

function readDraft(key: string): Draft | null {
  try {
    const saved = JSON.parse(window.localStorage.getItem(key) ?? "null") as Draft | null;
    if (!saved || !Array.isArray(saved.rows) || saved.rows.length === 0 || !saved.customer) {
      return null;
    }
    // "Not chosen yet" can't be stored as-is, so it is stored as a marker.
    const rows = saved.rows.map((row) => ({
      ...row,
      color: (row.color as unknown) === UNSET ? undefined : row.color,
      size: (row.size as unknown) === UNSET ? undefined : row.size,
    }));
    return { ...saved, customer: { ...noCustomer(), ...saved.customer }, rows };
  } catch {
    return null;
  }
}

function writeDraft(key: string, draft: Draft | null) {
  try {
    if (!draft) return window.localStorage.removeItem(key);
    const rows = draft.rows.map((row) => ({
      ...row,
      color: row.color === undefined ? UNSET : row.color,
      size: row.size === undefined ? UNSET : row.size,
    }));
    window.localStorage.setItem(key, JSON.stringify({ ...draft, rows }));
  } catch {
    // Storage can be blocked (private windows); the form still works without it.
  }
}

const never = () => () => {};

type Props = {
  // Who is signed in: their unfinished order is kept under their own name.
  userId: string;
  products: OrderProduct[];
  // The prints offered on the products that are printed to order.
  prints: PrintChoice[];
  currency: string;
  timezone: string;
  // Lines offered under "Instruction". The box itself starts empty.
  instructions: string[];
  // The next FO number, which the form starts with.
  nextRef: string;
  // The title of the screen; the order date sits beside it.
  header: React.ReactNode;
  defaults: {
    name: string;
    phone: string;
    phone2: string;
    country: string;
    city: string;
    area: string;
    street: string;
    conversationId: string;
    source: string;
    // The COD to start with (an exchange starts with the delivery charge).
    cod: string;
    // The order this one replaces, when it is an exchange.
    // `pieces`: what the customer holds from it, to pick what comes back.
    exchange: { id: string; label: string; courier: string | null; pieces: HeldPiece[] } | null;
  };
};

const REF_PREFIX = "FO";

// Today's date where the business is, as 2026-11-27.
const todayIn = (timezone: string) =>
  new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());

type RefNote = NonNullable<Awaited<ReturnType<typeof watchShipperRef>>>;
// The customer a mobile number already belongs to, with their latest orders.
type Existing = NonNullable<Awaited<ReturnType<typeof lookupCustomer>>>;
// Customers who already carry the name that was typed.
type Namesake = Awaited<ReturnType<typeof lookupName>>[number];

/* ---------- The form ---------- */

// The draft lives in the browser, so the form is only drawn there.
export function OrderForm(props: Props) {
  const inBrowser = useSyncExternalStore(
    never,
    () => true,
    () => false,
  );
  return inBrowser ? (
    <Editor {...props} />
  ) : (
    <div className="space-y-4">
      {props.header}
      <div className="card h-96 animate-pulse" />
    </div>
  );
}

function Editor({
  userId,
  products,
  prints,
  currency,
  timezone,
  instructions,
  nextRef,
  header,
  defaults,
}: Props) {
  const router = useRouter();
  // An order started from a chat begins with that customer, not an old draft.
  const fromChat = !!(
    defaults.conversationId ||
    defaults.name ||
    defaults.phone ||
    defaults.exchange
  );
  const draftKey = draftKeyFor(userId);
  const [draft] = useState(() => (fromChat ? null : readDraft(draftKey)));
  const [restored, setRestored] = useState(draft !== null);
  const [rows, setRows] = useState<Row[]>(() => {
    // A product taken off sale since the draft was typed can't be ordered:
    // its line is left out rather than saved as an empty one.
    const kept = (draft?.rows ?? []).filter(
      (row) => !row.productId || products.some((product) => product.id === row.productId),
    );
    return kept.length ? kept : [blank(0)];
  });
  // The customer the screen starts with: the one it was opened for (an
  // exchange, a link from a customer), or nobody.
  const startCustomer = (): Customer => ({
    ...noCustomer(defaults.name, defaults.phone),
    phone2: defaults.phone2,
    country: defaults.country || DEFAULT_COUNTRY,
    city: defaults.city,
    area: defaults.area,
    street: defaults.street,
  });
  const [customer, setCustomer] = useState<Customer>(draft?.customer ?? startCustomer());
  // What the last mobile-number lookup filled in, so a corrected number can
  // replace it instead of leaving the first customer's details behind.
  const [lookedUp, setLookedUp] = useState<Partial<Customer>>({});
  // Only the number is typed; "FO" always goes in front of it.
  // The box starts with the next FO number; it can be changed. A number that
  // was only ever the system's suggestion is refreshed when a draft comes
  // back, since someone may have used it meanwhile.
  const [refAuto, setRefAuto] = useState(draft ? draft.refAuto === true : true);
  const [shipperRef, setShipperRef] = useState(
    (draft && draft.refAuto !== true ? draft.shipperRef : nextRef).replace(/\D/g, ""),
  );
  const fullRef = shipperRef ? REF_PREFIX + shipperRef : "";
  const [refNote, setRefNote] = useState<RefNote | null>(null);
  // "Today" moves on when the screen is left open overnight.
  const [today, setToday] = useState(() => todayIn(timezone));
  useEffect(() => {
    const check = () => setToday(todayIn(timezone));
    window.addEventListener("focus", check);
    document.addEventListener("visibilitychange", check);
    return () => {
      window.removeEventListener("focus", check);
      document.removeEventListener("visibilitychange", check);
    };
  }, [timezone]);
  // Empty means today.
  // On an exchange: which pieces of the earlier order come back (a single
  // piece needs no choosing).
  const heldPieces = defaults.exchange?.pieces ?? [];
  const startPicks = (): Record<string, number> =>
    piecesOf(heldPieces) === 1 ? { [heldPieces[0].id]: 1 } : {};
  const [allPicks, setBackPicks] = useState<Record<string, number>>(startPicks);
  // (Only picks of pieces that are still there count: the order's items may
  // have been changed by someone else while this screen was open.)
  const backPicks = Object.fromEntries(
    Object.entries(allPicks).filter(([id, count]) =>
      heldPieces.some((piece) => piece.id === id && count <= piece.quantity),
    ),
  );
  const backCount = piecesPicked(new Map(Object.entries(backPicks)));
  const [orderDate, setOrderDate] = useState(draft?.orderDate ?? "");
  const [shippingFee, setShippingFee] = useState(draft?.shippingFee ?? "");
  const [cod, setCod] = useState(draft?.cod ?? defaults.cod);
  // Empty to begin with: a saved line can be picked, or anything typed.
  const [instruction, setInstruction] = useState(draft?.instruction ?? "");
  // When the customer wants the parcel, as they said it.
  const [deliveryTime, setDeliveryTime] = useState(draft?.deliveryTime ?? "");
  const [pin, setPin] = useState(draft?.pin ?? "");
  const [pinLook, setPinLook] = useState<PinLook | null>(null);
  const pinAsk = useRef(0);
  // (The customer as typed now, for what a pin found a moment later.)
  const customerNow = useRef(customer);
  useEffect(() => {
    customerNow.current = customer;
  });
  // "Add a gift": something that goes into the parcel for free.
  const [gift, setGift] = useState(draft?.gift === true);
  const [giftNote, setGiftNote] = useState(draft?.giftNote ?? "");
  const [giftSize, setGiftSize] = useState(draft?.giftSize ?? "");
  // The description writes itself from the items until someone types their own.
  const [notes, setNotes] = useState(draft?.notes ?? "");
  const [notesAuto, setNotesAuto] = useState(draft ? draft.notesAuto !== false : true);
  // The customer the typed mobile number already belongs to, if any.
  const [existing, setExisting] = useState<Existing | null>(null);
  // Customers who already have the typed name (a softer hint).
  const [namesakes, setNamesakes] = useState<Namesake[]>([]);
  const [, startLookup] = useTransition();
  const [state, run, pending] = useActionState(createOrder, null);
  // While it is being asked whether this order was already entered.
  const [asking, setAsking] = useState(false);

  const touched =
    rows.some((row) => row.productId) ||
    !!(
      customer.name ||
      customer.phone ||
      customer.street ||
      (shipperRef && !refAuto) ||
      (notes && !notesAuto) ||
      instruction ||
      deliveryTime ||
      pin ||
      gift
    );

  // Keep a copy of everything typed, so a refresh doesn't lose it.
  useEffect(() => {
    if (fromChat) return;
    writeDraft(
      draftKey,
      touched
        ? {
            rows,
            customer,
            shipperRef,
            shippingFee,
            cod,
            instruction,
            deliveryTime,
            pin,
            gift,
            giftNote,
            giftSize,
            notes,
            notesAuto,
            orderDate,
            refAuto,
          }
        : null,
    );
  }, [
    fromChat,
    draftKey,
    touched,
    rows,
    customer,
    shipperRef,
    shippingFee,
    cod,
    instruction,
    deliveryTime,
    pin,
    gift,
    giftNote,
    giftSize,
    notes,
    notesAuto,
    orderDate,
    refAuto,
  ]);

  // Who the order is for, as typed so far.
  const forPhone = customer.phone.trim();
  const forName = customer.name.trim().replace(/\s+/g, " ");

  // While a shipper ref is in the box, keep asking the system about it: is
  // it already on an order, and is someone else typing the same one? Asking
  // also tells the system that this person is working on it.
  useEffect(() => {
    if (!fullRef) return;
    let stopped = false;
    const ask = async () => {
      try {
        const note = await watchShipperRef(fullRef, { phone: forPhone, name: forName });
        if (stopped) return;
        // A number the system suggested that got used meanwhile: move on to
        // the next free one. A typed number is left for the person to change.
        if (refAuto && note?.usedBy && note.next) setShipperRef(note.next);
        else setRefNote(note);
      } catch {
        // Offline for a moment; the next round will catch up.
      }
    };
    const first = setTimeout(ask, 400);
    // (Not while the form is left alone: it asks again once it is touched.)
    const again = setInterval(() => {
      if (document.visibilityState === "visible" && idleFor() < IDLE_AFTER) ask();
    }, 15000);
    const awake = onWake(ask);
    return () => {
      stopped = true;
      awake();
      clearTimeout(first);
      clearInterval(again);
    };
  }, [fullRef, refAuto, forPhone, forName]);
  const refNow = refNote && refNote.ref === fullRef ? refNote : null;

  // Does a customer with the typed name exist already? Asked a moment after
  // the typing stops.
  useEffect(() => {
    let stopped = false;
    const timer = setTimeout(async () => {
      try {
        const found =
          forName.length >= 3 || forPhone.replace(/\D/g, "").length >= 8
            ? await lookupName(forName, forPhone)
            : [];
        if (!stopped) setNamesakes(found);
      } catch {
        // Only a hint: nothing is lost without it.
      }
    }, 500);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [forName, forPhone]);

  const startOver = () => {
    if (fullRef) void releaseShipperRef().catch(() => {});
    setRows([blank(0)]);
    setBackPicks(startPicks());
    // An exchange (or an order opened for a customer) goes back to how it
    // started: still that customer, still the delivery charge as its COD.
    setCustomer(startCustomer());
    setLookedUp({});
    setShipperRef(nextRef);
    setRefAuto(true);
    setRefNote(null);
    setOrderDate("");
    setShippingFee("");
    setCod(defaults.cod);
    setInstruction("");
    setDeliveryTime("");
    setPin("");
    setGift(false);
    setGiftNote("");
    setGiftSize("");
    setNotes("");
    setNotesAuto(true);
    setExisting(null);
    setNamesakes([]);
    setRestored(false);
    // Such an order never used the saved draft, so it must not clear one.
    if (!fromChat) writeDraft(draftKey, null);
  };

  // Once saved: clear this screen, then open the new order. Remembering which
  // save was followed stops the Back button from jumping forward again.
  const followed = useRef<ActionState>(null);
  const clear = useRef(startOver);
  useEffect(() => {
    clear.current = startOver;
  });
  // "Creating…" stays on the button until the new order's page is showing.
  // Coming back to this screen later (the Back button), it is ready again.
  const [leaving, startLeaving] = useTransition();
  useEffect(() => {
    if (state?.go && followed.current !== state) {
      followed.current = state;
      clear.current();
      const go = state.go;
      startLeaving(() => router.push(go));
    }
  }, [state, router]);

  const productOf = (row: Row) => products.find((product) => product.id === row.productId);
  const variantOf = (row: Row, color = row.color, size = row.size) =>
    color === undefined || size === undefined
      ? undefined
      : productOf(row)?.variants.find((v) => v.color === color && v.size === size);
  const quantityOf = (row: Row) => {
    const n = Number(row.quantity.trim());
    return Number.isInteger(n) && n >= 1 ? n : null;
  };

  // Stock still free for this line: what's on the shelf minus what other
  // lines of this same order already take.
  const freeFor = (variant: OrderVariant, self: Row) =>
    variant.stock -
    rows
      .filter((other) => other.key !== self.key && variantOf(other)?.id === variant.id)
      .reduce((sum, other) => sum + (quantityOf(other) ?? 0), 0);
  // The same for a line's own item, counting only the lines above it: when
  // two lines want the same last pieces, it is the lower one that is short
  // (and the pieces that are missing are counted once).
  const freeBefore = (variant: OrderVariant, self: Row) => {
    let free = variant.stock;
    for (const other of rows) {
      if (other.key === self.key) break;
      if (variantOf(other)?.id === variant.id) free -= quantityOf(other) ?? 0;
    }
    return free;
  };

  const update = (key: number, change: Partial<Row>) =>
    setRows((current) =>
      current.map((row) => {
        if (row.key !== key) return row;
        const next = { ...row, ...change };
        // A newly chosen item brings its own price.
        if (variantOf(next)?.id !== variantOf(row)?.id) {
          next.unitPrice = "";
          next.priceTyped = false;
        }
        return next;
      }),
    );

  // Multi-piece prices ("2 pieces = 99"). For each product, the pieces on
  // lines that use the product's own price are counted in order, across all
  // its colors and sizes: the first piece costs the full price and each one
  // after it adds what the product's price table says. A line with a price
  // typed by hand is left out of this.
  const offers = new Map<number, { net: number; product: string }>();
  const counted = new Map<string, { pieces: number; one: number }>();
  for (const row of rows) {
    const product = productOf(row);
    const variant = variantOf(row);
    const quantity = quantityOf(row);
    // (A price typed back to the product's own price is the product's price.)
    if (!product || !variant || quantity === null) continue;
    if (row.priceTyped && Number(row.unitPrice) !== variant.price) continue;
    const tally = counted.get(product.id) ?? { pieces: 0, one: variant.price };
    let net = 0;
    for (let piece = 0; piece < quantity; piece++) {
      tally.pieces++;
      net += Math.round(Math.min(variant.price, pieceCost(tally.one, product, tally.pieces)) * 100);
    }
    counted.set(product.id, tally);
    offers.set(row.key, { net: net / 100, product: product.id });
  }

  const lines = rows.map((row) => {
    const product = productOf(row);
    const variant = variantOf(row);
    const quantity = quantityOf(row);
    const free = variant ? freeBefore(variant, row) : 0;
    const usual = variant ? variant.price : null;
    const priceText = row.priceTyped ? row.unitPrice : usual !== null ? usual.toFixed(2) : "";
    const price = Number(priceText);
    // (A print kept in an unfinished order may not be offered any more.)
    const print =
      product?.printed && row.print && (prints.some((one) => one.name === row.print) || (defaults.exchange && row.print === NO_PRINT))
        ? row.print
        : null;
    const problem = !product
      ? null
      : !variant
        ? "choose"
        : quantity === null
          ? "quantity"
          : !priceText.trim() || !Number.isFinite(price) || price < 0
            ? "price"
            : product.printed && !print
              ? "print"
              : null;
    // How many of this line's pieces are not in stock. The order can still
    // be taken: it is only said, clearly, here and on the order afterwards.
    const lack =
      variant && quantity !== null ? Math.max(0, quantity - Math.max(0, free)) : 0;
    // Other sizes and colors of the same product that can be sold right now.
    const others =
      product && variant && lack > 0
        ? product.variants
            .filter((v) => v.id !== variant.id && freeFor(v, row) > 0)
            .sort(
              (a, b) =>
                Number(b.color === variant.color) - Number(a.color === variant.color) ||
                Number(b.size === variant.size) - Number(a.size === variant.size),
            )
            .slice(0, 6)
        : [];
    // What a multi-piece price takes off this line, and what the line comes to.
    const offer = offers.get(row.key);
    const full = (quantity ?? 0) * (Number.isFinite(price) ? price : 0);
    const discount =
      offer && !problem ? Math.max(0, Math.round((full - offer.net) * 100) / 100) : 0;
    return {
      row,
      product,
      variant,
      quantity,
      free,
      price,
      priceText,
      usual,
      print,
      problem,
      lack,
      others,
      discount,
      lineTotal: Math.round((full - discount) * 100) / 100,
      offerPieces: offer ? (counted.get(offer.product)?.pieces ?? 0) : 0,
    };
  });

  const ready = lines.filter((line) => line.variant && !line.problem);
  // Pieces on this order that are not in stock.
  const lacking = ready.reduce((sum, line) => sum + line.lack, 0);
  // Some of them are of a product whose orders stop at zero: the order
  // can't be taken as it is.
  const stopped = ready.filter((line) => line.lack > 0 && line.product?.stop);

  // What is in the order, written out: "Linen Shirt - 1 XL Black, 2 M White".
  // Products in the order they were added; the same piece on two lines is
  // counted together.
  const contents = new Map<string, Map<string, { label: string; quantity: number }>>();
  for (const line of lines) {
    if (!line.product || !line.variant || line.quantity === null) continue;
    const pieces = contents.get(line.product.name) ?? new Map();
    const key = `${line.variant.id} ${line.print ?? ""}`;
    const piece = pieces.get(key) ?? { label: pieceWords({ ...line.variant, print: line.print }), quantity: 0 };
    piece.quantity += line.quantity;
    pieces.set(key, piece);
    contents.set(line.product.name, pieces);
  }
  const written = [...contents]
    .map(
      ([product, pieces]) =>
        `${product} - ${[...pieces.values()].map((piece) => [piece.quantity, piece.label].filter(Boolean).join(" ")).join(", ")}`,
    )
    .join("; ");
  const description = notesAuto ? written : notes;
  const blocked = lines.some((line) => line.problem);
  const subtotal = ready.reduce((sum, line) => sum + line.lineTotal, 0);
  // (A new order has no delivery fee of its own: there is no box for one.)
  const delivery = 0;
  const total = subtotal + delivery;
  // The COD follows the total until someone types a different amount.
  const codAmount = cod.trim() === "" ? total : Number(cod);
  const codWrong = !Number.isFinite(codAmount) || codAmount < 0;

  const hold = blocked
    ? "Fix the item marked in red before creating the order."
    : defaults.exchange && heldPieces.length > 0 && backCount === 0
      ? "Tick the items the customer is sending back."
    : ready.length === 0
      ? "Add at least one product."
      : !shipperRef
        ? "Enter the FO number."
        : !customer.name.trim()
        ? "Enter the receiver's name."
        : !customer.phone.trim()
          ? "Enter mobile 1."
          : !customer.country || !customer.city || !customer.area
            ? "Choose the country, city and area."
            : codWrong
              ? "Enter the COD amount as a number."
              : // An exchange is never charged the price of its pieces: its
                // COD is the delivery charge, and has to be said.
                defaults.exchange && cod.trim() === ""
                ? "Type the COD for this exchange: the delivery charge the customer pays (0 if none)."
                : refNow?.usedBy
                ? `${fullRef} is already used on another order.`
                : orderDate > today
                  ? "The order date can't be in the future."
                  : null;

  // `phone` is given when the number is put in by a button rather than typed.
  const findCustomer = (phone = customer.phone) =>
    startLookup(async () => {
      const found = await lookupCustomer(phone);
      // A box is filled in when it is empty, or still holds what the last
      // lookup put there (the number was corrected): what a person typed
      // themselves is never replaced.
      const fields = ["name", "phone2", "city", "area", "street"] as const;
      setCustomer((current) => {
        const next = { ...current };
        for (const field of fields) {
          const untouched = !current[field].trim() || current[field] === lookedUp[field];
          if (untouched) next[field] = found?.[field] ?? "";
        }
        if (found?.country) next.country = found.country;
        return next;
      });
      setLookedUp(
        found
          ? {
              name: found.name,
              phone2: found.phone2,
              city: found.city,
              area: found.area,
              street: found.street,
            }
          : {},
      );
      setExisting(found);
    });

  // Other staff entering an order for the same customer right now.
  const alike = refNow?.alike ?? [];
  // A matching mobile only counts while that number is still in the box.
  // (Also when it is written another way: without its 0, or with the code.)
  const stillTheirs = existing && samePhone(forPhone, existing.phone);
  const writtenDifferently = !!stillTheirs && cleanPhone(forPhone) !== cleanPhone(existing.phone);
  const differentName =
    !!stillTheirs && forName !== "" && forName.toLowerCase() !== existing.name.trim().toLowerCase();
  // People with the typed name, other than the one the mobile already found.
  const otherNamesakes = namesakes.filter(
    (person) => !(stillTheirs && samePhone(person.phone, existing.phone)),
  );

  // What still stops the order from being created, and where on the screen
  // that is: the text under the Create Order button is a button that goes there.
  const holdAt = blocked
    ? "line"
    : defaults.exchange && heldPieces.length > 0 && backCount === 0
      ? "back"
    : ready.length === 0
      ? "product"
      : !shipperRef
        ? "ref"
        : !customer.name.trim()
          ? "name"
          : !customer.phone.trim()
            ? "phone"
            : !customer.country || !customer.city || !customer.area
              ? "place"
              : codWrong || (defaults.exchange && cod.trim() === "")
                ? "cod"
                : refNow?.usedBy
                  ? "ref"
                  : "date";
  const goToHold = (form: HTMLFormElement | null) => {
    if (!form) return;
    const find = (selector: string) => form.querySelector<HTMLElement>(selector);
    let target: HTMLElement | null = null;
    if (holdAt === "line") {
      const line = find("[data-line][data-problem]");
      const problem = line?.dataset.problem;
      target =
        problem === "choose"
          ? ([...(line?.querySelectorAll<HTMLSelectElement>("select") ?? [])].find(
              (select) => !select.disabled && select.value === "",
            ) ?? null)
          : problem === "print"
            ? (line?.querySelector<HTMLElement>("[data-prints] button") ?? null)
          : problem === "price"
            ? (line?.querySelector<HTMLElement>('input[aria-label="Unit Price"]') ?? null)
            : (line?.querySelector<HTMLElement>('input[aria-label="Quantity"]') ?? null);
      target ??= line;
    } else {
      target = find(
        {
          back: "[data-exchange-back] input[type=checkbox]",
          product: '[data-line] input[aria-label="Product"]',
          ref: 'input[aria-label="Shipper Ref"]',
          name: "input[name=name]",
          phone: "input[name=phone]",
          place: !customer.country
            ? 'select[aria-label="Country"]'
            : !customer.city
              ? '[aria-label="City"]'
              : '[aria-label="Area"]',
          cod: 'input[aria-label="COD"]',
          date: 'input[aria-label="Order Date"]',
        }[holdAt],
      );
    }
    if (!target) return;
    target.scrollIntoView({ behavior: "smooth", block: "center" });
    target.focus({ preventScroll: true });
    // A red pulse around it, so the eye lands on the right box.
    (target.closest("[data-pulse]") ?? target).animate(
      [
        { boxShadow: "0 0 0 4px rgba(225, 29, 72, 0.55)" },
        { boxShadow: "0 0 0 0 rgba(225, 29, 72, 0)" },
      ],
      { duration: 1500 },
    );
  };

  const inUae = customer.country === DEFAULT_COUNTRY;
  const { areas, ready: areasReady } = useAreas(customer.city);
  // A city of the UAE has its list of areas (every area the riders' map
  // knows): the area is picked from it, never typed, so each order has a
  // place on the map. Only a city typed under "Other…" has no list.
  const listedCity = UAE_CITIES.includes(customer.city);
  const set = (change: Partial<Customer>) => setCustomer((current) => ({ ...current, ...change }));
  // A pin pasted: the address it is at fills in City, Area and Street where
  // they are still empty (in the UAE). What is typed is never written over.
  const pinChanged = (value: string) => {
    setPin(value);
    const ask = ++pinAsk.current;
    const read = readPin(value);
    if ("error" in read || !read.pin || !inUae) return setPinLook(null);
    setPinLook({ pin: value, asking: true });
    window.setTimeout(async () => {
      if (ask !== pinAsk.current) return;
      const found = await findPinAddress(value).catch(() => null);
      if (ask !== pinAsk.current) return;
      const change: Partial<Customer> = {};
      const current = customerNow.current;
      if (found) {
        if (!current.city.trim()) change.city = found.city;
        const city = change.city ?? current.city;
        if (!current.area.trim() && found.area && city === found.city) change.area = found.area;
        if (!current.street.trim() && found.street) change.street = found.street;
        set(change);
      }
      const filled = [change.city && "City", change.area && "Area", change.street && "Street"].filter((one): one is string => !!one);
      setPinLook({ pin: value, found, filled });
    }, 350);
  };
  // "Use it": the pin's address over what was there (what was typed in the
  // street stays, after it: the apartment, the floor).
  const applyPinAddress = (found: PinAddress) => {
    setCustomer((current) => {
      const typed = current.street.trim();
      const street = !found.street || typed.toLowerCase().includes(found.street.toLowerCase()) ? typed : [found.street, typed].filter(Boolean).join(", ");
      return { ...current, city: found.city, area: found.area ?? "", street };
    });
  };
  const sectionHead = "flex items-center gap-2.5 rounded-t-xl bg-brand-50 px-4 py-3";
  const th = "px-2 py-2.5 text-left text-[13px] font-semibold text-stone-800";
  const columns =
    "grid items-center gap-x-3 gap-y-2 max-md:grid-cols-12 max-md:gap-x-2 md:grid-cols-[1.75rem_minmax(11rem,2fr)_minmax(10.5rem,1.4fr)_minmax(7rem,0.9fr)_8rem_minmax(7rem,1fr)_minmax(7rem,1fr)_2.5rem]";

  return (
    <form
      className="space-y-4"
      onInputCapture={keepPlainDigits}
      // Enter in a box must never create the order by accident: only the
      // Create Order button does.
      onKeyDown={(event) => {
        if (event.key === "Enter" && event.target instanceof HTMLInputElement) {
          event.preventDefault();
        }
      }}
      onSubmit={async (event) => {
        event.preventDefault();
        if (hold || pending || leaving || asking) return;
        const data = new FormData(event.currentTarget);
        // The same customer, the same pieces, in the last three days: most
        // likely this very order, entered a second time. (An exchange is a
        // new parcel by design.)
        if (!defaults.exchange) {
          setAsking(true);
          try {
            const same = await sameOrderLately(String(data.get("phone") ?? ""), String(data.get("items") ?? ""));
            if (
              same &&
              !(await confirmBox(
                `This looks like Order ${same.name}, taken ${same.when}${same.by ? ` by ${same.by}` : ""}: the same customer and exactly the same items. If both are sent, the delivery company delivers and charges for both.`,
                { title: "Is this the same order twice?", yes: "No, it is a new order: create it", no: "Go back" },
              ))
            ) {
              return;
            }
          } catch {
            // The check could not be made: the order is still created.
          } finally {
            setAsking(false);
          }
        }
        startTransition(() => run(data));
      }}
    >
      <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
        {header}
        <div className="flex w-full items-end gap-2 sm:w-auto">
        <label className="block min-w-0 flex-1 sm:w-52 sm:flex-none" data-order-date>
          <Label>Order Date</Label>
          <IconBox icon={CalendarDays} className={orderDate > today ? "border-rose-500" : ""}>
            <input
              type="date"
              aria-label="Order Date"
              value={orderDate || today}
              max={today}
              onChange={(event) =>
                setOrderDate(event.target.value === today ? "" : event.target.value)
              }
              className={inside + " font-semibold"}
            />
          </IconBox>
        </label>
        <button
          type="button"
          data-discard
          onClick={async () => {
            if (
              await confirmBox(
                defaults.exchange
                  ? "Discard this exchange? Nothing is saved, and you go back to the order."
                  : "Discard this order? Everything typed here is cleared, and you go back to where you were.",
                { title: "Discard order", yes: "Yes, discard it", no: "Keep typing", danger: true },
              )
            ) {
              const backTo = defaults.exchange?.id;
              startOver();
              // Back to the screen this one was opened from (the order, for
              // an exchange); the orders list when there is no such screen.
              if (backTo) router.push(`/orders/${backTo}`);
              else if (cameFromInside()) router.back();
              else router.push("/orders");
            }
          }}
          className="btn-secondary h-10 shrink-0 px-3 text-rose-700"
        >
          <Trash2 className="size-4" /> Discard
        </button>
        </div>
      </div>

      {defaults.exchange && (
        <p
          data-exchange
          className="card flex flex-wrap items-center gap-2 border-violet-200 bg-violet-50 px-3 py-2 text-sm text-violet-900"
        >
          <Repeat className="size-4 shrink-0" />
          <span>
            <b>Exchange</b> for{" "}
            <Link href={`/orders/${defaults.exchange.id}`} className="font-semibold underline">
              {defaults.exchange.label}
            </Link>
            . Pick what the customer gets instead. The COD is the delivery charge the customer
            pays{defaults.exchange.courier ? ` ${defaults.exchange.courier}` : ""}: it stays with
            the delivery company, and anything less than their charge comes off your payout.
          </span>
        </p>
      )}

      {defaults.exchange && heldPieces.length > 0 && (
        <section className="card" data-exchange-back>
          <header className={sectionHead}>
            <Undo2 className="size-5 text-brand" strokeWidth={2} />
            <div className="min-w-0 flex-1">
              <h2 className="text-base font-bold">
                1. Items from {defaults.exchange.label}: what is the customer sending back?
              </h2>
              <p className="text-xs text-stone-600">
                Tick the items being exchanged. What is not ticked stays with the customer.
              </p>
            </div>
            <span
              data-back-count
              className={
                "rounded-full px-2.5 py-1 text-xs font-bold " +
                (backCount ? "bg-emerald-100 text-emerald-700" : "bg-amber-100 text-amber-800")
              }
            >
              {backCount
                ? `${backCount} of ${piecesOf(heldPieces)} coming back`
                : "Nothing ticked yet"}
            </span>
          </header>
          <div className="text-sm">
            <PiecePicker pieces={heldPieces} picks={backPicks} onPick={setBackPicks} />
          </div>
          <p className="border-t border-stone-200 px-4 py-2 text-xs text-stone-600">
            2. Then choose what the customer gets instead, under Order Items below.
          </p>
        </section>
      )}

      {restored && (
        <p className="card flex flex-wrap items-center gap-2 border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900">
          You have an unfinished order from before. It&apos;s all still here.
          <button type="button" onClick={startOver} className="cursor-pointer font-semibold underline">
            Start over instead
          </button>
        </p>
      )}

      <input type="hidden" name="conversationId" value={defaults.conversationId} />
      <input type="hidden" name="source" value={defaults.source} />
      <input type="hidden" name="country" value={customer.country} />
      <input type="hidden" name="city" value={customer.city} />
      <input type="hidden" name="area" value={customer.area} />
      <input type="hidden" name="cod" value={codWrong ? "" : codAmount.toFixed(2)} />
      <input type="hidden" name="shipperRef" value={fullRef} />
      <input type="hidden" name="exchangeOf" value={defaults.exchange?.id ?? ""} />
      {defaults.exchange && heldPieces.length > 0 && (
        <input
          type="hidden"
          name="exchangeBack"
          value={JSON.stringify(
            Object.entries(backPicks).map(([id, quantity]) => ({ id, quantity })),
          )}
        />
      )}
      <input type="hidden" name="orderDate" value={orderDate} />
      <input
        type="hidden"
        name="items"
        value={JSON.stringify(
          ready.map((line) => ({
            variantId: line.variant!.id,
            quantity: line.quantity,
            unitPrice: line.price,
            discount: line.discount,
            print: line.print,
          })),
        )}
      />

      {/* ---------- Customer & shipping ---------- */}
      <section className="card" data-customer>
        <header className={sectionHead}>
          <UserRound className="size-5 text-brand" strokeWidth={2} />
          <h2 className="text-base font-bold">Customer &amp; Shipping Details</h2>
        </header>
        <div className="space-y-4 p-4 max-sm:space-y-2.5 max-sm:p-3">
          <div className="grid gap-4 max-sm:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] max-sm:gap-x-2.5 max-sm:gap-y-2.5 sm:grid-cols-2 lg:grid-cols-4">
            <label className="block">
              <Label required>Shipper Ref</Label>
              <IconBox
                icon={Hash}
                className={refNow?.usedBy ? "border-rose-500" : ""}
              >
                <span className="flex items-center border-r border-stone-200 bg-stone-100 px-2.5 text-sm font-bold text-stone-700">
                  {REF_PREFIX}
                </span>
                <input
                  aria-label="Shipper Ref"
                  inputMode="numeric"
                  autoComplete="off"
                  value={shipperRef}
                  onChange={(event) => {
                    setRefAuto(false);
                    setShipperRef(event.target.value.replace(/\D/g, "").slice(0, 12));
                  }}
                  placeholder={nextRef}
                  className={inside + " font-semibold"}
                />
              </IconBox>
              {refNow?.usedBy && (
                <span data-ref-used className="mt-1 block text-xs font-semibold text-rose-700">
                  {fullRef} is already used on another order.{" "}
                  <Link href={`/orders/${refNow.usedBy.id}`} className="underline">
                    Open it
                  </Link>
                </span>
              )}
              {refNow && !refNow.usedBy && refNow.others.length > 0 && (
                <span
                  data-ref-others
                  role="alert"
                  className="mt-1 block rounded-md border border-amber-300 bg-amber-50 px-2 py-1 text-xs font-semibold text-amber-900"
                >
                  {refNow.others.join(" and ")} {refNow.others.length === 1 ? "is" : "are"} also
                  filling an order with {fullRef} right now. Check with{" "}
                  {refNow.others.length === 1 ? "them" : "each other"} who is doing it.
                </span>
              )}
            </label>
            <label className="block">
              <Label required>Receiver Name</Label>
              <IconBox icon={User}>
                <input
                  name="name"
                  value={customer.name}
                  onChange={(event) => set({ name: event.target.value })}
                  placeholder="Receiver Name"
                  className={inside}
                />
              </IconBox>
            </label>
            <label className="block">
              <Label required>Mobile 1</Label>
              <IconBox icon={Smartphone}>
                <input
                  name="phone"
                  inputMode="tel"
                  value={customer.phone}
                  onChange={(event) => set({ phone: zeroFirst(event.target.value) })}
                  onBlur={() => {
                    // Written the local way ("+971 55…" becomes "055…").
                    const phone = localPhone(customer.phone);
                    if (phone !== customer.phone) set({ phone });
                    findCustomer(phone);
                  }}
                  placeholder="Mobile Number"
                  className={inside}
                />
              </IconBox>
            </label>
            <label className="block">
              <Label>Mobile 2 (Optional)</Label>
              <IconBox icon={Smartphone}>
                <input
                  name="phone2"
                  inputMode="tel"
                  value={customer.phone2}
                  onChange={(event) => set({ phone2: event.target.value })}
                  placeholder="Enter number they ordered from if differs"
                  className={inside}
                />
              </IconBox>
            </label>
          </div>

          {/* ---------- Is this customer, or this very order, already known? ---------- */}
          {(alike.length > 0 || stillTheirs || otherNamesakes.length > 0) && (
            <div className="space-y-2" data-customer-notices>
              {/* Another member of staff is entering it right now. */}
              {alike.map((other) => (
                <p
                  key={other.who + other.same}
                  data-alike={other.same}
                  className={
                    "flex items-start gap-2.5 rounded-lg border px-3 py-2 text-sm " +
                    (other.same === "mobile"
                      ? "border-rose-300 bg-rose-50 font-semibold text-rose-800"
                      : "border-amber-300 bg-amber-50 text-amber-900")
                  }
                >
                  <Users className="mt-0.5 size-4 shrink-0" />
                  <span>
                    {other.same === "mobile"
                      ? `${other.who} is entering an order for this same mobile number right now. Check with them before you go on: it may be the same order.`
                      : `${other.who} is entering an order for a customer with the same name right now. It may be the same order: check with them.`}
                  </span>
                </p>
              ))}

              {/* The mobile number belongs to a customer already: a strong sign. */}
              {stillTheirs && (
                <div
                  data-existing-customer
                  className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2.5 text-sm text-amber-950"
                >
                  <p className="flex items-start gap-2.5 font-semibold">
                    <TriangleAlert className="mt-0.5 size-4 shrink-0 text-amber-600" />
                    <span>
                      This mobile number already belongs to a customer: {existing.name} ·{" "}
                      {existing.orders === 0
                        ? "no orders yet"
                        : `${existing.orders} earlier ${existing.orders === 1 ? "order" : "orders"}`}
                      . Are you sure it is the same person?
                    </span>
                  </p>
                  {writtenDifferently && (
                    <p className="mt-1.5 pl-6.5" data-number-differs>
                      It is saved as <b>{existing.phone}</b>: the same number, written another way.{" "}
                      <button
                        type="button"
                        onClick={() => set({ phone: existing.phone })}
                        className="cursor-pointer font-semibold text-brand underline"
                      >
                        Use the saved number
                      </button>
                    </p>
                  )}
                  {differentName && (
                    <p className="mt-1.5 pl-6.5" data-name-differs>
                      You typed <b>“{forName}”</b>, but this number is saved as{" "}
                      <b>“{existing.name}”</b>. If it is the same person, saving will rename them. If
                      it is someone else, check the number.{" "}
                      <button
                        type="button"
                        onClick={() => set({ name: existing.name })}
                        className="cursor-pointer font-semibold text-brand underline"
                      >
                        Use the saved name
                      </button>
                    </p>
                  )}
                  {existing.recent.some((order) => order.today) && (
                    <p
                      data-ordered-today
                      className="mt-1.5 rounded-md bg-rose-100 px-2.5 py-1.5 font-semibold text-rose-800"
                    >
                      An order for this number was already made today. Make sure you are not
                      entering the same order twice.
                    </p>
                  )}
                  {existing.recent.length > 0 && (
                    <ul className="mt-1.5 space-y-0.5 pl-6.5 text-xs" data-recent-orders>
                      {existing.recent.map((order) => (
                        <li key={order.id}>
                          <Link
                            href={`/orders/${order.id}`}
                            target="_blank"
                            className="font-bold text-brand underline"
                          >
                            {order.name}
                          </Link>{" "}
                          · {order.when} · {order.status}
                          {order.by ? ` · by ${order.by}` : ""}
                          {order.today && <b className="text-rose-700"> · today</b>}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}

              {/* Only the name is the same: a soft hint, names repeat. */}
              {otherNamesakes.length > 0 && (
                <div
                  data-namesakes
                  className="rounded-lg border border-stone-200 bg-stone-50 px-3 py-2 text-sm text-stone-700"
                >
                  <p className="flex items-start gap-2.5">
                    <User className="mt-0.5 size-4 shrink-0 text-stone-500" />
                    <span>
                      {otherNamesakes.every((person) => person.why === "name")
                        ? otherNamesakes.length === 1
                          ? "A customer with this name already exists. Same person?"
                          : `${otherNamesakes.length} customers with this name already exist. One of them?`
                        : otherNamesakes.length === 1
                          ? "A customer who looks like this one already exists. Same person?"
                          : `${otherNamesakes.length} customers who look like this one already exist. One of them?`}
                    </span>
                  </p>
                  <ul className="mt-1 space-y-0.5 pl-6.5 text-xs">
                    {otherNamesakes.map((person) => (
                      <li key={person.id} className="flex flex-wrap items-center gap-x-2">
                        <span>
                          <b>{person.name}</b>
                          {person.phone ? ` · ${person.phone}` : ""}
                          {person.place ? ` · ${person.place}` : ""} · {person.orders}{" "}
                          {person.orders === 1 ? "order" : "orders"}
                          {person.why === "number"
                            ? " · almost the same number"
                            : person.why === "spelling"
                              ? " · a similar name"
                              : ""}
                        </span>
                        {person.phone && (
                          <button
                            type="button"
                            onClick={() => {
                              set({ phone: person.phone });
                              findCustomer(person.phone);
                            }}
                            className="cursor-pointer font-semibold text-brand underline"
                          >
                            Yes, use their details
                          </button>
                        )}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}

          <div className="grid gap-4 max-sm:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] max-sm:gap-x-2.5 max-sm:gap-y-2.5 sm:grid-cols-2 lg:grid-cols-[1fr_1.3fr_1fr]">
            <label className="block">
              <Label required>COD</Label>
              <IconBox icon={Hash} className={codWrong ? "border-rose-500" : ""}>
                <input
                  aria-label="COD"
                  inputMode="decimal"
                  value={cod}
                  onChange={(event) => setCod(event.target.value)}
                  placeholder={total > 0 ? total.toFixed(2) : "COD Amount (AED)"}
                  className={inside}
                />
              </IconBox>
              <span
                className={
                  "mt-1 block text-xs " +
                  (codWrong ? "font-semibold text-rose-700" : "text-stone-500")
                }
              >
                {cod.trim() === ""
                  ? "Follows the order total. Type 0 if it is already paid."
                  : codWrong
                    ? "Enter a number."
                    : defaults.exchange
                      ? codAmount > 0
                        ? `${formatMoney(codAmount, currency)} needs to be COD to cover the delivery charges by the customer.`
                        : "COD is 0: the customer pays nothing for this exchange, so you cover the delivery charges."
                      : codAmount > 0
                        ? `The customer pays ${formatMoney(codAmount, currency)} in cash to the driver on delivery.`
                        : "COD is 0: the order is already paid, so the driver collects nothing."}
              </span>
            </label>
            <div>
              <Label>Instruction</Label>
              <SuggestInput
                icon={Quote}
                name="instruction"
                label="Instruction"
                value={instruction}
                options={instructions}
                placeholder="Instruction for the delivery (optional)"
                onChange={setInstruction}
              />
            </div>
            <label className="block max-lg:col-span-2" data-order-delivery-time-field>
              <Label>Customer&apos;s delivery time</Label>
              <IconBox icon={Clock}>
                <input
                  name="deliveryTime"
                  value={deliveryTime}
                  onChange={(event) => setDeliveryTime(event.target.value)}
                  maxLength={80}
                  autoComplete="off"
                  placeholder="For example: After 6 PM (optional)"
                  className={inside}
                />
              </IconBox>
            </label>
          </div>

          <div className="grid gap-4 max-sm:grid-cols-2 max-sm:gap-x-2.5 max-sm:gap-y-2.5 sm:grid-cols-2 lg:grid-cols-[1fr_1fr_1fr_1.4fr]">
            <label className="block">
              <Label required>Country</Label>
              <IconBox icon={Globe}>
                <span className="relative flex min-w-0 flex-1">
                  <select
                    aria-label="Country"
                    value={customer.country}
                    onChange={(event) => set({ country: event.target.value, city: "", area: "" })}
                    className={selectInside}
                  >
                    {COUNTRIES.map((country) => (
                      <option key={country} value={country}>
                        {country}
                      </option>
                    ))}
                  </select>
                  <Arrow />
                </span>
              </IconBox>
            </label>
            <label className="block">
              <Label required>City</Label>
              <IconBox icon={MapPin}>
                <PlaceField
                  label="City"
                  placeholder="Choose City"
                  value={customer.city}
                  options={inUae ? UAE_CITIES : null}
                  onChange={(city) => set({ city, area: "" })}
                />
              </IconBox>
            </label>
            <div>
              <Label required>Area</Label>
              {inUae ? (
                <SearchSelect
                  icon={MapPin}
                  label="Area"
                  placeholder="Choose Area"
                  value={customer.area}
                  options={areas}
                  anyName={!!customer.city && !listedCity}
                  emptyText={
                    !customer.city
                      ? "Choose the city first."
                      : !listedCity
                        ? "Type the area's name."
                        : areasReady
                          ? `No area of ${customer.city} has that name. Pick the nearest area, and write the exact place in the address.`
                          : "The list of areas is loading…"
                  }
                  onChange={(area) => set({ area })}
                />
              ) : (
                <IconBox icon={MapPin}>
                  <PlaceField
                    label="Area"
                    placeholder="Choose Area"
                    value={customer.area}
                    options={null}
                    onChange={(area) => set({ area })}
                  />
                </IconBox>
              )}
            </div>
            <label className="block">
              <Label>Street Address</Label>
              <IconBox icon={Building2}>
                <input
                  name="street"
                  value={customer.street}
                  onChange={(event) => set({ street: event.target.value })}
                  placeholder="Street Address, Building, Apartment, etc."
                  className={inside}
                />
              </IconBox>
            </label>
          </div>
          <PinField value={pin} onChange={pinChanged} look={pinLook} onUse={applyPinAddress} now={customer} />
        </div>
      </section>

      {/* ---------- Order items ---------- */}
      <section className="card" data-items>
        <header className={sectionHead + " rounded-t-xl"}>
          <span className="flex items-center gap-2.5">
            <Package className="size-5 text-brand" strokeWidth={2} />
            <h2 className="text-base font-bold">Order Items</h2>
          </span>
        </header>

        {products.length === 0 ? (
          <p className="p-4 text-sm text-stone-600">
            You have no products yet. Add products first, then take the order.
          </p>
        ) : (
          <div className="px-4 pt-1 pb-4">
            <div className={columns + " border-b border-stone-100 max-md:hidden"}>
              <span className={th + " text-center"}>#</span>
              <span className={th}>
                Product <span className="text-rose-600">*</span>
              </span>
              <span className={th}>
                Color <span className="text-rose-600">*</span>
              </span>
              <span className={th}>
                Size <span className="text-rose-600">*</span>
              </span>
              <span className={th + " text-center"}>
                Quantity <span className="text-rose-600">*</span>
              </span>
              <span className={th + " text-center"}>Unit Price ({currency})</span>
              <span className={th + " text-center"}>Total ({currency})</span>
              <span />
            </div>

            <div className="mt-2 space-y-2">
              {lines.map((line, index) => {
                const { row, product, variant, quantity, free, price, priceText, usual } = line;
                const { print, problem, lack, others, discount, lineTotal, offerPieces } = line;
                // Not (all) in stock: said in amber, and the order can go ahead.
                const warn = lack > 0;
                return (
                  <div
                    key={row.key}
                    data-line
                    data-problem={problem ?? undefined}
                    data-lack={warn ? lack : undefined}
                    className={"rounded-lg " + (warn ? "bg-amber-50 p-2 ring-1 ring-amber-300" : "")}
                  >
                    <div className={columns}>
                      <span className="text-center text-sm font-semibold max-md:hidden">
                        {index + 1}
                      </span>

                      <div className="flex min-w-0 items-center gap-2 max-md:order-1 max-md:col-span-10">
                        <span className="size-10 shrink-0 overflow-hidden rounded-lg border border-stone-200 bg-stone-100 max-md:size-9">
                          {product?.photo && (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img src={product.photo} alt="" className="size-full object-cover" />
                          )}
                        </span>
                        <ProductPicker
                          products={products}
                          value={row.productId}
                          onPick={(picked) =>
                            update(row.key, {
                              productId: picked.id,
                              // One color (or size) only: nothing to choose.
                              color: picked.colors.length === 1 ? picked.colors[0] : undefined,
                              size: picked.sizes.length === 1 ? picked.sizes[0] : undefined,
                              print: null,
                            })
                          }
                        />
                      </div>

                      {(["color", "size"] as const).map((part) => {
                        const options = product ? (part === "color" ? product.colors : product.sizes) : [];
                        const chosen = row[part];
                        const single = options.length === 1;
                        const isColor = part === "color";
                        return (
                          <span
                            key={part}
                            data-pulse
                            className={
                              "relative flex h-10 items-center rounded-lg border focus-within:border-brand focus-within:ring-1 focus-within:ring-brand max-md:order-3 max-md:h-9 " +
                              "max-md:col-span-6 " +
                              // Still to be chosen: this is the box "marked in red".
                              (product && chosen === undefined
                                ? "border-rose-500 ring-1 ring-rose-200 "
                                : "border-stone-200 ") +
                              (!product || single ? "bg-stone-100" : "bg-white")
                            }
                          >
                            {isColor && (
                              <span
                                className="ml-3 size-4 shrink-0 rounded-full border border-stone-300"
                                style={{
                                  backgroundColor:
                                    typeof chosen === "string" ? colorDot(chosen) : "transparent",
                                }}
                              />
                            )}
                            <select
                              aria-label={isColor ? "Color" : "Size"}
                              disabled={!product || single}
                              value={chosen === undefined ? "" : String(options.indexOf(chosen))}
                              onChange={(event) =>
                                update(row.key, {
                                  [part]:
                                    event.target.value === ""
                                      ? undefined
                                      : options[Number(event.target.value)],
                                })
                              }
                              className={
                                "h-full min-w-0 flex-1 cursor-pointer appearance-none bg-transparent pr-8 text-sm font-semibold outline-none disabled:cursor-default " +
                                (isColor ? "pl-2.5" : "pl-3")
                              }
                            >
                              {!single && <option value="">{isColor ? "Color" : "Size"}</option>}
                              {options.map((option, optionIndex) => {
                                // Show how many are left for each choice.
                                const matching = product!.variants.filter((v) =>
                                  isColor
                                    ? v.color === option && (row.size === undefined || v.size === row.size)
                                    : v.size === option && (row.color === undefined || v.color === row.color),
                                );
                                const count = matching.reduce(
                                  (sum, v) => sum + Math.max(0, freeFor(v, row)),
                                  0,
                                );
                                return (
                                  <option key={String(option)} value={optionIndex}>
                                    {option === null
                                      ? isColor
                                        ? "One color"
                                        : "One size"
                                      : `${option} — ${matching.length ? left(count) : "not made"}`}
                                  </option>
                                );
                              })}
                            </select>
                            <Arrow />
                          </span>
                        );
                      })}

                      <div className="flex h-10 overflow-hidden rounded-lg border border-stone-200 bg-white max-md:order-4 max-md:col-span-4 max-md:h-9">
                        <button
                          type="button"
                          aria-label="One less"
                          onClick={() =>
                            update(row.key, { quantity: String(Math.max(1, (quantity ?? 1) - 1)) })
                          }
                          className="flex w-9 cursor-pointer items-center justify-center text-stone-700 hover:bg-stone-100 max-md:w-8"
                        >
                          <Minus className="size-4" />
                        </button>
                        <input
                          aria-label="Quantity"
                          inputMode="numeric"
                          value={row.quantity}
                          onChange={(event) => update(row.key, { quantity: event.target.value })}
                          className="w-full min-w-0 border-x border-stone-200 text-center text-sm font-semibold tabular-nums outline-none focus:bg-brand-50"
                        />
                        <button
                          type="button"
                          aria-label="One more"
                          onClick={() => update(row.key, { quantity: String((quantity ?? 0) + 1) })}
                          className="flex w-9 cursor-pointer items-center justify-center text-stone-700 hover:bg-stone-100 max-md:w-8"
                        >
                          <Plus className="size-4" />
                        </button>
                      </div>

                      <span className="flex h-10 items-center gap-1 rounded-lg border border-stone-200 bg-stone-100 px-3 text-sm font-semibold tabular-nums focus-within:border-brand focus-within:bg-white max-md:order-5 max-md:col-span-4 max-md:h-9 max-md:min-w-0 max-md:px-2">
                        <span className="ml-auto">{currency}</span>
                        <input
                          aria-label="Unit Price"
                          inputMode="decimal"
                          value={priceText}
                          placeholder="0.00"
                          onChange={(event) =>
                            update(row.key, { unitPrice: event.target.value, priceTyped: true })
                          }
                          style={{ width: `${Math.max(4, priceText.length || 4)}ch` }}
                          className="min-w-0 bg-transparent text-right font-semibold outline-none"
                        />
                      </span>

                      <span
                        data-line-total
                        className="text-center text-base font-extrabold text-brand tabular-nums max-md:order-6 max-md:col-span-4 max-md:text-right max-md:text-sm"
                      >
                        {variant && !problem ? formatMoney(lineTotal, currency) : "—"}
                      </span>

                      <button
                        type="button"
                        aria-label="Remove item"
                        title="Remove this product"
                        onClick={() =>
                          setRows((current) =>
                            current.length === 1
                              ? [blank(row.key + 1)]
                              : current.filter((r) => r.key !== row.key),
                          )
                        }
                        className="flex size-9 cursor-pointer items-center justify-center rounded-lg border border-rose-200 bg-white text-rose-600 hover:bg-rose-50 max-md:order-2 max-md:col-span-2 max-md:justify-self-end"
                      >
                        <Trash2 className="size-4" />
                      </button>
                    </div>

                    {/* Printed to order: which print goes on it. */}
                    {product?.printed && (
                      <div className="mt-2 md:pl-10">
                        <PrintPicker
                          prints={prints}
                          // (What is exchanged may have been sold plain.)
                          plain={Boolean(defaults.exchange)}
                          value={print}
                          color={row.color}
                          onChange={(chosen) => update(row.key, { print: chosen })}
                        />
                      </div>
                    )}

                    {/* What the stock says about this line. */}
                    {problem === "choose" && (
                      <p className="mt-1.5 text-xs text-stone-500 md:pl-10">
                        Choose the color and size.
                      </p>
                    )}
                    {variant && warn && free <= 0 && (
                      <p
                        role="alert"
                        data-no-stock-line
                        className="mt-2 flex items-start gap-1.5 text-sm font-semibold text-amber-900 md:pl-10"
                      >
                        <TriangleAlert className="mt-0.5 size-4 shrink-0" />
                        <span>
                          Not in stock.
                          <span className="font-normal">
                            {" "}
                            {product!.name} · {variantLabel(variant)} has none left. You can still
                            create the order: it will show as waiting for stock.
                          </span>
                        </span>
                      </p>
                    )}
                    {variant && warn && free > 0 && (
                      <p
                        role="alert"
                        data-no-stock-line
                        className="mt-2 flex items-start gap-1.5 text-sm font-semibold text-amber-900 md:pl-10"
                      >
                        <TriangleAlert className="mt-0.5 size-4 shrink-0" />
                        <span>
                          Only {free} in stock: {lack} of these {quantity}{" "}
                          {lack === 1 ? "is" : "are"} not there.
                          <span className="font-normal">
                            {" "}
                            You can still create the order, or{" "}
                          </span>
                          <button
                            type="button"
                            onClick={() => update(row.key, { quantity: String(free) })}
                            className="cursor-pointer font-semibold underline"
                          >
                            order {free} instead
                          </button>
                          .
                        </span>
                      </p>
                    )}
                    {warn && (
                      <div className="mt-1.5 flex flex-wrap items-center gap-1 text-xs text-stone-700 md:pl-10">
                        {others.length ? (
                          <>
                            In stock instead:
                            {others.map((other) => (
                              <button
                                key={other.id}
                                type="button"
                                onClick={() =>
                                  update(row.key, { color: other.color, size: other.size })
                                }
                                className="cursor-pointer rounded-md border border-stone-300 bg-white px-1.5 py-0.5 font-semibold hover:bg-stone-100"
                              >
                                {variantLabel(other)} · {freeFor(other, row)} left
                              </button>
                            ))}
                          </>
                        ) : (
                          free <= 0 && "Nothing else of this product is in stock either."
                        )}
                      </div>
                    )}
                    {problem === "quantity" && (
                      <p className="mt-1.5 text-xs text-rose-700 md:pl-10">
                        Quantity must be a whole number, 1 or more.
                      </p>
                    )}
                    {problem === "price" && (
                      <p className="mt-1.5 text-xs text-rose-700 md:pl-10">Enter a price.</p>
                    )}
                    {variant && !problem && (
                      <p
                        className={
                          "mt-1 text-xs md:pl-10 " + (warn ? "text-amber-800" : "text-emerald-700")
                        }
                      >
                        {warn
                          ? `In stock: ${Math.max(0, free)} · ${lack} short after this order`
                          : `In stock: ${free} · ${free - quantity!} left after this order`}
                        <span className="text-stone-400"> · {variant.sku}</span>
                        {discount > 0 && (
                          <span data-tier className="font-semibold text-brand">
                            {" "}
                            · {offerPieces}-piece price: {formatMoney(discount, currency)} off
                          </span>
                        )}
                      </p>
                    )}
                    {variant && usual !== null && row.priceTyped && price !== usual && (
                      <p className="mt-1 text-xs text-stone-500 md:pl-10">
                        Your own price.{" "}
                        <button
                          type="button"
                          onClick={() => update(row.key, { unitPrice: "", priceTyped: false })}
                          className="cursor-pointer font-semibold text-brand underline"
                        >
                          Use the usual {formatMoney(usual, currency)}
                        </button>
                      </p>
                    )}
                  </div>
                );
              })}
            </div>
            {/* One more item, starting from the product of the line above. */}
            <button
              type="button"
              data-add-item
              aria-label="Add another item"
              title="Add another item"
              onClick={() =>
                setRows((current) => {
                  const above = products.find(
                    (product) => product.id === current[current.length - 1]?.productId,
                  );
                  return [
                    ...current,
                    {
                      ...blank(Math.max(...current.map((row) => row.key)) + 1),
                      productId: above?.id ?? "",
                      // One color (or size) only: nothing to choose.
                      color: above?.colors.length === 1 ? above.colors[0] : undefined,
                      size: above?.sizes.length === 1 ? above.sizes[0] : undefined,
                    },
                  ];
                })
              }
              className="mt-3 inline-flex size-9 cursor-pointer items-center justify-center rounded-lg border border-brand bg-white text-brand hover:bg-brand-50"
            >
              <Plus className="size-5" strokeWidth={2.4} />
            </button>
          </div>
        )}
      </section>

      {/* ---------- Summary and buttons ---------- */}
      <div className="flex flex-wrap items-start gap-4">
        <div className="min-w-64 flex-1 space-y-3">
          <label className="block" data-description>
            <Label>Description</Label>
            <textarea
              name="notes"
              aria-label="Description"
              rows={2}
              value={description}
              onChange={(event) => {
                setNotes(event.target.value);
                setNotesAuto(false);
              }}
              placeholder="Fills in by itself once the items are chosen"
              className="input min-h-16 w-full resize-y py-2 leading-snug"
            />
            {/* Left as written from the items, nothing extra is saved: the
                order's description then always follows its items. */}
            <input type="hidden" name="notesAuto" value={notesAuto ? "1" : ""} />
            <span className="mt-1 block text-xs text-stone-500">
              {notesAuto ? (
                "Written from the items. Type here to use your own words."
              ) : (
                <>
                  Your own words.{" "}
                  <button
                    type="button"
                    onClick={() => {
                      setNotes("");
                      setNotesAuto(true);
                    }}
                    className="cursor-pointer font-semibold text-brand underline"
                  >
                    Write it from the items again
                  </button>
                </>
              )}
            </span>
          </label>

          {/* A gift in the parcel: what it is, and its size if it has one. */}
          <div
            data-gift
            className={
              "rounded-xl border px-3 py-2.5 " + (gift ? "border-pink-200 bg-pink-50" : "border-stone-200 bg-white")
            }
          >
            <label className="flex cursor-pointer items-center gap-2.5 text-sm font-bold">
              <input
                type="checkbox"
                name="gift"
                value="1"
                checked={gift}
                onChange={(event) => setGift(event.target.checked)}
                className="size-4 accent-pink-600"
              />
              <Gift className={"size-[18px] " + (gift ? "text-pink-600" : "text-stone-500")} />
              Add a gift
            </label>
            {gift && (
              <div className="mt-2.5 grid gap-2.5 sm:grid-cols-[1fr_9rem]">
                <label className="block">
                  <Label required>Gift</Label>
                  <input
                    name="giftNote"
                    aria-label="Gift"
                    value={giftNote}
                    onChange={(event) => setGiftNote(event.target.value)}
                    maxLength={120}
                    placeholder="What goes in the parcel as a gift"
                    className="input w-full"
                  />
                </label>
                <label className="block">
                  <Label>Size</Label>
                  <select
                    name="giftSize"
                    aria-label="Gift size"
                    value={giftSize}
                    onChange={(event) => setGiftSize(event.target.value)}
                    className="input w-full"
                  >
                    <option value="">No size</option>
                    {GIFT_SIZES.map((size) => (
                      <option key={size} value={size}>
                        {size}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
            )}
          </div>
        </div>

        <div className="card ml-auto w-full max-w-md p-3 text-sm" data-summary>
          <dl className="tabular-nums">
            <div className="flex items-center justify-between border-b border-stone-100 px-3 py-2">
              <dt className="font-semibold">Items</dt>
              <dd data-summary-items className="font-semibold">
                {ready.length}
              </dd>
            </div>
            <div className="flex items-center justify-between border-b border-stone-100 px-3 py-2">
              <dt className="font-semibold">Subtotal</dt>
              <dd data-summary-subtotal>{formatMoney(subtotal, currency)}</dd>
            </div>
            <div className="mt-1 flex items-center justify-between rounded-lg bg-brand-100 px-3 py-2.5 text-lg font-extrabold text-brand-700">
              <dt>Total (COD)</dt>
              <dd data-order-total>{formatMoney(codWrong ? total : codAmount, currency)}</dd>
            </div>
          </dl>
        </div>

        <div className="w-full sm:w-auto">
          <button
            type="submit"
            disabled={pending || leaving || hold !== null}
            className="inline-flex h-14 w-full cursor-pointer items-center justify-center gap-2.5 rounded-xl bg-brand px-8 text-lg font-bold text-white shadow-sm transition hover:bg-brand-700 disabled:cursor-not-allowed disabled:opacity-50 sm:w-auto"
          >
            <Check className="size-5" strokeWidth={2.6} />
            {pending || leaving ? "Creating…" : "Create Order"}
          </button>
          {state?.error && (
            <p role="alert" className="mt-2 max-w-64 text-sm font-semibold text-rose-700">
              {state.error}
            </p>
          )}
          {stopped.length > 0 && (
            <p
              data-stock-stop
              role="alert"
              className="mt-2 flex max-w-64 items-start gap-1.5 rounded-lg border border-rose-300 bg-rose-50 px-2.5 py-1.5 text-xs font-semibold text-rose-800"
            >
              <TriangleAlert className="mt-px size-3.5 shrink-0" />
              <span>
                Out of stock: {[...new Set(stopped.map((line) => line.product!.name))].join(", ")}. Orders
                for {stopped.length === 1 ? "it" : "these"} stop at zero, so this order can&apos;t be
                created. Lower the quantity or pick another size or color.
              </span>
            </p>
          )}
          {lacking > 0 && stopped.length === 0 && (
            <p
              data-no-stock
              className="mt-2 flex max-w-64 items-start gap-1.5 rounded-lg border border-amber-300 bg-amber-50 px-2.5 py-1.5 text-xs font-semibold text-amber-900"
            >
              <TriangleAlert className="mt-px size-3.5 shrink-0" />
              <span>
                {lacking} {lacking === 1 ? "piece is" : "pieces are"} not in stock. The order will
                still be created and will show as waiting for stock.
              </span>
            </p>
          )}
          {hold && (
            <button
              type="button"
              data-hold
              title="Take me there"
              onClick={(event) => goToHold(event.currentTarget.form)}
              className={
                "mt-2 flex max-w-64 cursor-pointer items-start gap-1.5 rounded-lg border px-2.5 py-1.5 text-left text-xs font-semibold transition " +
                (blocked
                  ? "border-rose-300 bg-rose-50 text-rose-700 hover:bg-rose-100"
                  : "border-stone-200 bg-white text-stone-700 hover:border-brand hover:text-brand")
              }
            >
              <span>{hold}</span>
              <ArrowUpRight className="mt-px size-3.5 shrink-0" />
            </button>
          )}
        </div>
      </div>
    </form>
  );
}
