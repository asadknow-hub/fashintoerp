import { IntentLink as Link } from "@/components/intent-link";

// Small building blocks the report tabs share.

// A share as a whole percent ("42%"), or a dash when there is nothing to
// take a share of.
export const pct = (part: number, whole: number) => (whole > 0 ? `${Math.round((part * 100) / whole)}%` : "—");
export const few = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

const tones = {
  brand: "bg-brand-50 border-brand-100",
  green: "bg-emerald-50 border-emerald-100",
  amber: "bg-amber-50 border-amber-100",
  rose: "bg-rose-50 border-rose-100",
  plain: "bg-white border-stone-200",
} as const;

// One figure with its name, and a line under it that says what it is.
export function Tile({
  label,
  value,
  note,
  tone = "plain",
  href,
  name,
}: {
  label: string;
  value: string;
  note?: string;
  tone?: keyof typeof tones;
  href?: string;
  // How a test (or a person reading the page's code) finds it.
  name?: string;
}) {
  const inside = (
    <>
      <span className="block truncate text-xs font-medium text-stone-600">{label}</span>
      <span className="block text-lg leading-tight font-extrabold tabular-nums">{value}</span>
      {note && <span className="block text-[11px] leading-snug text-stone-500">{note}</span>}
    </>
  );
  const look = "block rounded-xl border px-3.5 py-2.5 " + tones[tone];
  return href ? (
    <Link href={href} data-tile={name} className={look + " hover:shadow-sm"}>
      {inside}
    </Link>
  ) : (
    <div data-tile={name} className={look}>
      {inside}
    </div>
  );
}

export function Tiles({ children, name }: { children: React.ReactNode; name?: string }) {
  return (
    <div data-tiles={name} className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-6">
      {children}
    </div>
  );
}

// A row of a breakdown: a name, a bar as long as its share, and the number.
export function ShareRow({
  label,
  count,
  of,
  tone = "bg-brand",
  note,
  name,
}: {
  label: string;
  count: number;
  of: number;
  tone?: string;
  note?: string;
  name?: string;
}) {
  const share = of > 0 ? Math.min(100, (count * 100) / of) : 0;
  return (
    <li data-share={name} className="grid grid-cols-[minmax(0,11rem)_minmax(0,1fr)_5.5rem] items-center gap-2 text-sm">
      <span className="min-w-0">
        <span className="block leading-snug font-semibold">{label}</span>
        {note && <span className="block text-[11px] leading-snug text-stone-500">{note}</span>}
      </span>
      <span className="h-2.5 overflow-hidden rounded-full bg-stone-200/70">
        <span className={"block h-full rounded-full " + tone} style={{ width: `${share}%` }} />
      </span>
      <span className="text-right tabular-nums">
        <b>{count}</b>
        <span className="text-xs text-stone-500"> · {pct(count, of)}</span>
      </span>
    </li>
  );
}

// One line of a sum: a name and an amount, taken off (−) or added.
export function SumLine({
  label,
  value,
  sign,
  total,
  strong,
  name,
  sub,
}: {
  label: string;
  value: string;
  sign?: "−" | "+";
  total?: boolean;
  strong?: "good" | "bad";
  name?: string;
  sub?: string;
}) {
  return (
    <div
      data-sum={name}
      className={
        "flex items-baseline justify-between gap-3 px-3 py-1.5 text-sm " +
        (strong
          ? "rounded-lg font-bold text-white " + (strong === "bad" ? "bg-rose-600" : "bg-brand")
          : total
            ? "rounded-lg bg-brand-50 font-bold"
            : "")
      }
    >
      <dt className="min-w-0">
        {label}
        {sub && <span className={"block text-[11px] font-normal " + (strong ? "text-white/80" : "text-stone-500")}>{sub}</span>}
      </dt>
      <dd className={"shrink-0 tabular-nums " + (sign === "−" && !strong ? "text-rose-700" : "")}>
        {sign === "−" ? "− " : ""}
        {value}
      </dd>
    </div>
  );
}

// Two things counted side by side over time (orders taken and orders
// delivered, say), as pairs of bars.
export function PairBars({
  rows,
  first,
  second,
  name,
}: {
  rows: { label: string; a: number; b: number }[];
  first: string;
  second: string;
  name?: string;
}) {
  const top = Math.max(1, ...rows.map((row) => Math.max(row.a, row.b)));
  // A name under about six of the bars, evenly spread.
  const step = Math.max(1, Math.ceil(rows.length / 6));
  return (
    <div data-bars={name}>
      <div className="mb-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-stone-600">
        <span className="flex items-center gap-1.5">
          <span className="size-2.5 rounded-sm bg-brand" /> {first}
        </span>
        <span className="flex items-center gap-1.5">
          <span className="size-2.5 rounded-sm bg-emerald-500" /> {second}
        </span>
        <span className="ml-auto tabular-nums">most in one: {top}</span>
      </div>
      <div className="overflow-x-auto">
        <div className="flex h-36 min-w-full items-end gap-[3px]" style={{ minWidth: `${rows.length * 9}px` }}>
          {rows.map((row) => (
            <div
              key={row.label}
              title={`${row.label}: ${row.a} ${first.toLowerCase()}, ${row.b} ${second.toLowerCase()}`}
              className="flex h-full min-w-0 flex-1 items-end justify-center gap-px"
            >
              <span
                className="w-1/2 max-w-3 rounded-t-sm bg-brand"
                style={{ height: `${(row.a * 100) / top}%`, minHeight: row.a > 0 ? 2 : 0 }}
              />
              <span
                className="w-1/2 max-w-3 rounded-t-sm bg-emerald-500"
                style={{ height: `${(row.b * 100) / top}%`, minHeight: row.b > 0 ? 2 : 0 }}
              />
            </div>
          ))}
        </div>
        <div className="mt-1 flex gap-[3px] border-t border-stone-200 pt-1 text-[10px] text-stone-500" style={{ minWidth: `${rows.length * 9}px` }}>
          {rows.map((row, index) => (
            <span key={row.label} className="min-w-0 flex-1 text-center whitespace-nowrap">
              {index % step === 0 ? <span className="inline-block -translate-x-0">{row.label}</span> : ""}
            </span>
          ))}
        </div>
      </div>
    </div>
  );
}

// Said under a section, in small print: how its numbers are counted.
export function How({ children }: { children: React.ReactNode }) {
  return <p className="mt-2 text-[11px] leading-snug text-stone-500">{children}</p>;
}
