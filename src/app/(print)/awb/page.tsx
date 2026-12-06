import Link from "next/link";
import { Logo } from "@/components/logo";
import { requireDesk } from "@/lib/auth";
import { code128Bars } from "@/lib/barcode";
import { isUuid } from "@/lib/format";
import { type OwnAwbLabel, ownAwbLabels, type Shipper, shipper } from "@/lib/own-awb";
import { getPrefs } from "@/lib/settings";
import { PrintButton } from "./print-button";

export const metadata = { title: "Airway bills" };

// Our own airway bills, ready to print: one A4 sheet for each order, with
// the label on it twice (one stays on the parcel, one is signed and comes
// back) and a line to cut along under each.
//
// The sheet copies the delivery company's own label point for point (their
// sizes are in points, 72 to the inch, and so are these), so a parcel of
// ours looks like every other parcel the customer has had.

// (The table's lines are one pixel, three quarters of a point: a browser
// draws nothing thinner, and the sizes below allow for it.)

// How far down the sheet the second copy starts, and where the two lines
// to cut along are.
const SECOND = 319.3;
const CUTS = [386.7, 719.6];

const css = `
@page { size: A4 portrait; margin: 0; }
.awb-room { min-height: 100dvh; background: #e7e5e4; }
.awb-sheets { overflow-x: auto; padding: 16px 16px 40px; }
.awb-sheet {
  position: relative; width: 210mm; height: 297mm; margin: 0 auto 16px; overflow: hidden;
  background: #fff; color: #000; box-shadow: 0 1px 3px rgb(0 0 0 / .2), 0 8px 24px rgb(0 0 0 / .12);
  font-family: Arial, "Liberation Sans", Helvetica, sans-serif; font-weight: 400; letter-spacing: 0;
  -webkit-print-color-adjust: exact; print-color-adjust: exact;
}
.awb-copy { position: absolute; left: 0; width: 100%; height: 0; }
.awb-copy > * { position: absolute; }
.awb-logo {
  left: 38.8pt; top: 78pt; width: 90pt; height: 70pt; color: #0e2e2b;
  display: flex; flex-direction: column; align-items: center; justify-content: center;
}
.awb-logo svg { height: 39pt; width: auto; display: block; }
.awb-brand { margin-top: 4.5pt; font-size: 8.4pt; line-height: 8.4pt; font-weight: 700; letter-spacing: 1.7pt; margin-right: -1.7pt; white-space: nowrap; }
.awb-brand2 { margin-top: 3pt; font-size: 4.8pt; line-height: 4.8pt; letter-spacing: 2.6pt; margin-right: -2.6pt; white-space: nowrap; }
.awb-bars { left: 200.9pt; top: 110pt; width: 182.8pt; height: 16.3pt; }
.awb-no { left: 170.1pt; width: 244.8pt; text-align: center; font-size: 11pt; line-height: 11pt; white-space: nowrap; }
.awb-ref, .awb-cod { top: 183.2pt; font-size: 11pt; line-height: 11pt; white-space: nowrap; }
.awb-ref { left: 40.8pt; }
.awb-cod { right: 41.1pt; }
.awb-table { left: 38.425pt; top: 195.925pt; width: 518.15pt; border: 1px solid #000; box-sizing: border-box; }
.awb-row { box-sizing: border-box; display: grid; }
.awb-row + .awb-row { border-top: 1px solid #000; }
.awb-row > div { box-sizing: border-box; min-width: 0; padding-left: 4.6pt; padding-right: 5pt; }
.awb-row > div + div { border-left: 1px solid #000; }
.awb-two { grid-template-columns: 257.95pt 1fr; min-height: 71.25pt; font-size: 9pt; line-height: 9pt; }
.awb-two > div { padding-top: 6.65pt; padding-bottom: 2pt; }
.awb-two p { margin: 0 0 4pt; }
.awb-two p:last-child, .awb-four p:last-child { margin-bottom: 0; }
.awb-one { min-height: 16pt; font-size: 9pt; line-height: 9pt; }
.awb-one > div { padding-top: 3.7pt; padding-bottom: 2.5pt; }
.awb-one p { margin: 0; }
.awb-four { grid-template-columns: 128.55pt 129.4pt 129.4pt 1fr; min-height: 36pt; font-size: 7pt; line-height: 7pt; }
.awb-four > div { padding-top: 3.5pt; }
.awb-four p { margin: 0 0 4pt; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.awb-line { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.awb-wrap { overflow-wrap: anywhere; display: -webkit-box; -webkit-box-orient: vertical; overflow: hidden; }
.awb-cut { position: absolute; left: 0; top: 0; width: 100%; height: 100%; pointer-events: none; }
@media print {
  html, body { height: auto !important; min-height: 0 !important; background: #fff !important; }
  .awb-room { min-height: 0; background: #fff; }
  .awb-bar { display: none !important; }
  .awb-sheets { padding: 0; overflow: visible; }
  .awb-sheet { margin: 0; box-shadow: none; break-after: page; page-break-after: always; }
  .awb-sheet:last-child { break-after: auto; page-break-after: auto; }
}
`;

// The barcode of an airway bill number, as wide and as tall as theirs.
function Bars({ text }: { text: string }) {
  const code = code128Bars(text);
  if (!code) return null;
  return (
    <svg
      className="awb-bars"
      viewBox={`0 0 ${code.width} 1`}
      preserveAspectRatio="none"
      shapeRendering="crispEdges"
      role="img"
      aria-label={`Barcode ${text}`}
      data-awb-bars={text}
    >
      {code.bars.map((bar) => (
        <rect key={bar.x} x={bar.x} y={0} width={bar.width} height={1} fill="#000" />
      ))}
    </svg>
  );
}

// One copy of the label, `down` points from the top of the sheet.
function Copy({ label, from, down }: { label: OwnAwbLabel; from: Shipper; down: number }) {
  return (
    <div className="awb-copy" style={{ top: `${down}pt` }} data-awb-copy>
      <div className="awb-logo">
        <Logo />
        <span className="awb-brand">{(from.name || "Fashinto").toUpperCase()}</span>
        <span className="awb-brand2">LOGISTICS</span>
      </div>
      <Bars text={label.awb} />
      <div className="awb-no" style={{ top: "133.6pt" }} data-awb-number>
        {label.awb}
      </div>
      <div className="awb-no" style={{ top: "148.6pt" }}>
        {label.name}
      </div>
      <div className="awb-ref">Shipper Ref: {label.name}</div>
      <div className="awb-cod" data-awb-cod>
        COD: {label.cod}
      </div>
      <div className="awb-table">
        <div className="awb-row awb-two">
          <div data-awb-shipper>
            <p className="awb-line">Shipper: {from.name}</p>
            <p className="awb-line">Tel: {from.phone}</p>
            <p className="awb-wrap" style={{ WebkitLineClamp: 3 }}>
              Address: {from.address}
            </p>
          </div>
          <div data-awb-receiver>
            <p className="awb-line">Receiver: {label.customer}</p>
            <p className="awb-line">Mobile: {label.mobile}</p>
            <p className="awb-line">Area: {label.area}</p>
            <p className="awb-wrap" style={{ WebkitLineClamp: 3 }}>
              Address: {label.address}
            </p>
          </div>
        </div>
        <div className="awb-row awb-one">
          <div data-awb-items>
            <p className="awb-wrap" style={{ WebkitLineClamp: 3 }}>
              Description: {label.items}
            </p>
          </div>
        </div>
        <div className="awb-row awb-one">
          <div data-awb-instruction>
            <p className="awb-wrap" style={{ WebkitLineClamp: 2 }}>
              Instructions: {label.instruction}
            </p>
          </div>
        </div>
        <div className="awb-row awb-four">
          <div>
            <p>Ship Date: {label.day}</p>
            <p>Service: {label.service}</p>
            <p>COD: {label.cod}</p>
          </div>
          <div>
            <p>Rider: {label.rider}</p>
            <p>Payment: {label.payment}</p>
            <p>Number of Pcs: {label.pieces}</p>
          </div>
          <div>
            <p>Received By:</p>
            <p>Name:</p>
            <p>Date:</p>
          </div>
          <div>
            <p>Receiver Name:</p>
            <p>Date:</p>
          </div>
        </div>
      </div>
    </div>
  );
}

export default async function AwbPage({ searchParams }: PageProps<"/awb">) {
  await requireDesk();
  const params = await searchParams;
  const typed = typeof params.ids === "string" ? params.ids : "";
  const ids = typed.split(",").filter(isUuid);
  const [{ timezone }, from] = await Promise.all([getPrefs(), shipper()]);
  const labels = await ownAwbLabels(ids, timezone);

  return (
    <div className="awb-room">
      <style>{css}</style>
      <header className="awb-bar sticky top-0 z-10 flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-stone-300 bg-white px-4 py-2.5 shadow-sm">
        <div className="min-w-0 flex-1">
          <h1 className="text-base font-extrabold tracking-tight" data-awb-count={labels.length}>
            {labels.length === 1 ? "1 airway bill" : `${labels.length} airway bills`}
          </h1>
          {labels.length > 0 && (
            <p className="text-xs text-stone-600">
              One A4 sheet for each order, with the label on it twice. In the print window keep the paper on A4 and
              the scale on 100%.
            </p>
          )}
        </div>
        <Link href="/orders?view=board" className="btn-secondary shrink-0 whitespace-nowrap">
          Back to the Order Board
        </Link>
        {labels.length > 0 && <PrintButton count={labels.length} />}
      </header>
      {labels.length === 0 ? (
        <p className="mx-auto max-w-md px-4 py-16 text-center text-sm text-stone-600" data-awb-empty>
          There are no labels to show. Go to the Order Board, press <b>Create AWB</b> and tick the orders.
        </p>
      ) : (
        <div className="awb-sheets">
          {labels.map((label) => (
            <section key={label.id} className="awb-sheet" data-awb-sheet={label.name}>
              <Copy label={label} from={from} down={0} />
              <Copy label={label} from={from} down={SECOND} />
              <svg className="awb-cut" viewBox="0 0 595.28 841.89" preserveAspectRatio="none" aria-hidden>
                {CUTS.map((y) => (
                  <line key={y} x1={43.8} x2={549.1} y1={y} y2={y} stroke="#000" strokeWidth={0.5} strokeDasharray="3.9 1.95" />
                ))}
              </svg>
            </section>
          ))}
        </div>
      )}
    </div>
  );
}
