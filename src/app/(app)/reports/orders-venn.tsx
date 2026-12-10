// Where every order of the period went, drawn as sets inside one another:
// the whole is every order; inside it, the orders that reached the customer
// (kept, exchanged, returned, and where those two overlap: exchanged and
// then returned), the cancelled ones, and the ones still on their way or
// not sent out yet. Each order is in one place only, so the numbers in the
// picture add up to the total.

export const vennParts = [
  { key: "delivered", label: "Successful", color: "#10b981" },
  { key: "exchanged", label: "Exchanged", color: "#fbbf24" },
  { key: "both", label: "Exchanged, then returned", color: "#c084fc" },
  { key: "returned", label: "Returned", color: "#8b5cf6" },
  { key: "cancelled", label: "Cancelled", color: "#f43f5e" },
  { key: "out", label: "Being delivered", color: "#0ea5e9" },
  { key: "waiting", label: "Not sent out yet", color: "#a8a29e" },
] as const;
export type VennPart = (typeof vennParts)[number]["key"];

type Circle = { x: number; y: number; r: number };
type Layout = {
  width: number;
  height: number;
  // The orders that reached the customer, and the two that overlap inside it.
  reached: Circle;
  exchanged: Circle;
  returned: Circle;
  cancelled: Circle;
  out: Circle;
  waiting: Circle;
  // Where the number of the orders kept goes.
  kept: { x: number; y: number };
};

// Side by side on a laptop, one under the other on a phone.
const wide: Layout = {
  width: 760,
  height: 340,
  reached: { x: 205, y: 178, r: 150 },
  exchanged: { x: 157, y: 222, r: 68 },
  returned: { x: 253, y: 222, r: 68 },
  kept: { x: 205, y: 106 },
  cancelled: { x: 470, y: 178, r: 92 },
  out: { x: 652, y: 108, r: 70 },
  waiting: { x: 652, y: 258, r: 62 },
};
const tall: Layout = {
  width: 380,
  height: 590,
  reached: { x: 190, y: 190, r: 160 },
  exchanged: { x: 138, y: 238, r: 72 },
  returned: { x: 242, y: 238, r: 72 },
  kept: { x: 190, y: 114 },
  cancelled: { x: 108, y: 462, r: 92 },
  out: { x: 292, y: 420, r: 68 },
  waiting: { x: 286, y: 530, r: 50 },
};

function Drawing({ layout, parts, total, name }: { layout: Layout; parts: Record<VennPart, number>; total: number; name: string }) {
  const show = (n: number) => n.toLocaleString("en");
  const reached = parts.delivered + parts.exchanged + parts.both + parts.returned;
  // A number with its name under it, in the middle of a place.
  const said = (key: VennPart, x: number, y: number, label: string, tone: string, big = 26) => (
    <g data-venn={key}>
      <text x={x} y={y} textAnchor="middle" fontSize={big} fontWeight={800} fill={tone} data-venn-n>
        {show(parts[key])}
      </text>
      {label.split("\n").map((line, index) => (
        <text key={line} x={x} y={y + 17 + index * 13} textAnchor="middle" fontSize={11.5} fontWeight={600} fill="#44403c">
          {line}
        </text>
      ))}
    </g>
  );
  const { exchanged, returned, cancelled, out, waiting } = layout;
  // The middle of the overlap, and of each circle's own part.
  const lens = (exchanged.x + returned.x) / 2;
  const own = (returned.x - exchanged.x) / 2;
  return (
    <svg
      viewBox={`0 0 ${layout.width} ${layout.height}`}
      className={"mx-auto h-auto w-full " + (name === "wide" ? "max-w-4xl max-sm:hidden" : "max-w-sm sm:hidden")}
      role="img"
      aria-label={`Where the ${show(total)} orders went`}
      data-venn-drawing={name}
    >
      {/* The whole: every order. */}
      <rect x={2} y={2} width={layout.width - 4} height={layout.height - 4} rx={28} fill="#f7f6fd" stroke="#c7c2f0" strokeWidth={2} />
      <g data-venn="total">
        <text x={22} y={30} fontSize={13} fontWeight={800} fill="#5b4fd9">
          Total Orders{" "}
          <tspan fontSize={17} data-venn-n>
            {show(total)}
          </tspan>
        </text>
      </g>

      {/* Reached the customer. */}
      <circle cx={layout.reached.x} cy={layout.reached.y} r={layout.reached.r} fill="#d1fae5" stroke="#10b981" strokeWidth={2} />
      <text x={layout.reached.x} y={layout.reached.y - layout.reached.r + 38} textAnchor="middle" fontSize={11.5} fontWeight={700} fill="#047857" data-venn-reached>
        Reached the customer · {show(reached)}
      </text>
      {said("delivered", layout.kept.x, layout.kept.y, "Successful\n(kept, nothing came back)", "#047857", 30)}

      {/* Exchanged and returned, and where they overlap. */}
      <circle cx={exchanged.x} cy={exchanged.y} r={exchanged.r} fill="#fde68a" fillOpacity={0.75} stroke="#f59e0b" strokeWidth={2} />
      <circle cx={returned.x} cy={returned.y} r={returned.r} fill="#c4b5fd" fillOpacity={0.7} stroke="#8b5cf6" strokeWidth={2} />
      {said("exchanged", exchanged.x - exchanged.r + own + 4, exchanged.y - 2, "Exchanged", "#b45309", 24)}
      {said("returned", returned.x + returned.r - own - 4, returned.y - 2, "Returned", "#6d28d9", 24)}
      {said("both", lens, exchanged.y - 2, "both", "#7c2d92", 20)}

      {/* Never reached the customer, or not yet. */}
      <circle cx={cancelled.x} cy={cancelled.y} r={cancelled.r} fill="#ffe4e6" stroke="#f43f5e" strokeWidth={2} />
      {said("cancelled", cancelled.x, cancelled.y, "Cancelled", "#be123c", 30)}
      <circle cx={out.x} cy={out.y} r={out.r} fill="#e0f2fe" stroke="#0ea5e9" strokeWidth={2} />
      {said("out", out.x, out.y - 2, "Being delivered\nright now", "#0369a1")}
      <circle cx={waiting.x} cy={waiting.y} r={waiting.r} fill="#f5f5f4" stroke="#a8a29e" strokeWidth={2} />
      {said("waiting", waiting.x, waiting.y - 2, "Not sent\nout yet", "#57534e", 24)}
    </svg>
  );
}

export function OrdersVenn({ parts, total }: { parts: Record<VennPart, number>; total: number }) {
  return (
    <div data-venn-box>
      <Drawing layout={wide} parts={parts} total={total} name="wide" />
      <Drawing layout={tall} parts={parts} total={total} name="tall" />
    </div>
  );
}
