import { Gift } from "lucide-react";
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
// back). Each copy fills one half of the sheet and nothing of it crosses the
// middle, so the sheet folded in two (as it goes into the flyer's pocket)
// shows one whole label and nothing of the other.
//
// A copy reads from the top: whose parcel it is (the order's number, large)
// and its barcode; who gets it, beside what is inside; the instructions;
// then the small print. Sizes are in points, 72 to the inch.

// At most this many lines of what is inside; the rest is counted.
const MOST_LINES = 12;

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
.awb-copy {
  position: absolute; left: 0; width: 100%; height: 50%; box-sizing: border-box; overflow: hidden;
  padding: 24pt 28pt 20pt; display: flex; flex-direction: column; gap: 8pt;
}
.awb-copy p { margin: 0; }
.awb-head { flex: none; height: 76pt; display: grid; grid-template-columns: 96pt 1fr auto; align-items: center; column-gap: 14pt; }
.awb-logo { color: #0e2e2b; display: flex; flex-direction: column; align-items: center; justify-content: center; }
.awb-logo svg { height: 36pt; width: auto; display: block; }
.awb-brand { margin-top: 4.5pt; font-size: 8.4pt; line-height: 8.4pt; font-weight: 700; letter-spacing: 1.7pt; margin-right: -1.7pt; white-space: nowrap; }
.awb-brand2 { margin-top: 3pt; font-size: 4.8pt; line-height: 4.8pt; letter-spacing: 2.6pt; margin-right: -2.6pt; white-space: nowrap; }
.awb-code { display: flex; flex-direction: column; align-items: center; min-width: 0; }
.awb-bars { display: block; width: 224pt; height: 48pt; }
.awb-no { margin-top: 4pt; font-size: 10pt; line-height: 10pt; font-weight: 700; letter-spacing: 2pt; margin-right: -2pt; white-space: nowrap; }
.awb-id { text-align: right; max-width: 190pt; }
.awb-fo { font-size: 34pt; line-height: 34pt; font-weight: 800; letter-spacing: -0.5pt; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.awb-fo.awb-long { font-size: 22pt; line-height: 34pt; }
.awb-cod { display: inline-block; margin-top: 7pt; border: 1.5pt solid #000; padding: 3.5pt 7pt; font-size: 15pt; line-height: 15pt; font-weight: 700; white-space: nowrap; }
.awb-table { flex: 1 1 auto; min-height: 0; display: flex; flex-direction: column; border: 1pt solid #000; box-sizing: border-box; }
.awb-main { flex: 1 1 auto; min-height: 0; display: grid; grid-template-columns: 1fr 1fr; }
.awb-main > div { box-sizing: border-box; min-width: 0; min-height: 0; overflow: hidden; padding: 7pt 9pt; }
.awb-main > div + div { border-left: 1pt solid #000; }
.awb-tag { font-size: 7pt; line-height: 7pt; font-weight: 700; letter-spacing: 1.2pt; text-transform: uppercase; margin-bottom: 6pt !important; }
.awb-name { font-size: 16pt; line-height: 18pt; font-weight: 700; }
.awb-big { margin-top: 3pt !important; font-size: 12pt; line-height: 14.5pt; font-weight: 700; }
.awb-addr { margin-top: 4pt !important; font-size: 10.5pt; line-height: 12.5pt; }
.awb-items { margin: 0; padding: 0 0 0 13pt; list-style: disc outside; font-size: 11pt; line-height: 14pt; }
.awb-items.awb-many { font-size: 9.5pt; line-height: 12pt; }
.awb-items li { overflow-wrap: anywhere; }
.awb-items li.awb-gift, .awb-items li.awb-more { font-weight: 700; }
.awb-giftmark { float: right; margin: 3pt 4pt 4pt 10pt; display: flex; flex-direction: column; align-items: center; transform: rotate(-14deg); }
.awb-giftmark svg { display: block; width: 32pt; height: 32pt; }
.awb-giftmark b { margin-top: 1.5pt; font-size: 7.5pt; line-height: 7.5pt; letter-spacing: 1.4pt; margin-right: -1.4pt; }
.awb-instr { flex: none; box-sizing: border-box; min-height: 23pt; border-top: 1pt solid #000; padding: 5pt 9pt; font-size: 10.5pt; line-height: 12.5pt; }
.awb-foot { flex: none; display: grid; grid-template-columns: 1fr 1fr 1.25fr; border-top: 1pt solid #000; font-size: 8pt; line-height: 8pt; }
.awb-foot > div { box-sizing: border-box; min-width: 0; padding: 5.5pt 9pt 1.5pt; }
.awb-foot > div + div { border-left: 1pt solid #000; }
.awb-foot p { margin: 0 0 5pt; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.awb-from { flex: none; font-size: 7pt; line-height: 8pt; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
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

// The barcode of an airway bill number (Code 128): wide and tall enough for
// a hand scanner and for a phone's camera.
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

// One copy of the label: the top half of the sheet, or the bottom one.
function Copy({ label, from, half }: { label: OwnAwbLabel; from: Shipper; half: 0 | 1 }) {
  const cash = Number(label.cod) > 0;
  // What is inside, as a list: the first lines of it, then how many more.
  const lines = [...label.lines, ...(label.gift ? [`Gift: ${label.gift}`] : [])];
  // (The line of the delivery time takes the room of one line of the list.)
  const most = MOST_LINES - (label.deliveryTime ? 1 : 0);
  const shown = lines.length > most ? lines.slice(0, most - 1) : lines;
  const more = lines.length - shown.length;
  return (
    <div className="awb-copy" style={{ top: half ? "50%" : 0 }} data-awb-copy>
      <div className="awb-head">
        <div className="awb-logo">
          <Logo />
          <span className="awb-brand">{(from.name || "Fashinto").toUpperCase()}</span>
          <span className="awb-brand2">LOGISTICS</span>
        </div>
        <div className="awb-code">
          <Bars text={label.awb} />
          <span className="awb-no" data-awb-number>
            {label.awb}
          </span>
        </div>
        <div className="awb-id">
          <p className={"awb-fo" + (label.name.length > 8 ? " awb-long" : "")} data-awb-fo>
            {label.name}
          </p>
          <span className="awb-cod" data-awb-cod>
            {cash ? `COD: ${label.cod}` : "PAID · COD: 0.00"}
          </span>
        </div>
      </div>
      <div className="awb-table">
        <div className="awb-main">
          <div data-awb-receiver>
            <p className="awb-tag">Receiver</p>
            <p className="awb-name awb-wrap" style={{ WebkitLineClamp: 2 }}>
              {label.customer}
            </p>
            <p className="awb-big awb-line">Mobile: {label.mobile}</p>
            <p className="awb-big awb-wrap" style={{ WebkitLineClamp: 2 }}>
              Area: {[label.area, label.city].filter(Boolean).join(", ")}
            </p>
            <p className="awb-addr awb-wrap" style={{ WebkitLineClamp: 4 }}>
              Address: {label.address}
            </p>
          </div>
          <div data-awb-items>
            {label.gift && (
              // A gift goes with this order: its sign, at a tilt, so the packer can't miss it.
              <span className="awb-giftmark" data-awb-gift>
                <Gift strokeWidth={2} />
                <b>GIFT</b>
              </span>
            )}
            <p className="awb-tag">
              Description · {label.pieces} {label.pieces === 1 ? "pc" : "pcs"}
            </p>
            <ul className={"awb-items" + (lines.length > 5 ? " awb-many" : "")}>
              {shown.map((line, index) => (
                <li key={index} className={label.gift && index === lines.length - 1 ? "awb-gift" : undefined}>
                  {line}
                </li>
              ))}
              {more > 0 && (
                <li className="awb-more">
                  and {more} more {more === 1 ? "line" : "lines"}: see the order
                </li>
              )}
            </ul>
          </div>
        </div>
        <div className="awb-instr" data-awb-instruction>
          {label.deliveryTime && (
            <p className="awb-line" data-awb-delivery-time>
              <b>Delivery time: {label.deliveryTime}</b>
            </p>
          )}
          <p className="awb-wrap" style={{ WebkitLineClamp: 2 }}>
            <b>Instructions:</b> {label.instruction}
          </p>
        </div>
        <div className="awb-foot">
          <div>
            <p>Ship Date: {label.day}</p>
            <p>Service: {label.service}</p>
            <p>Payment: {label.payment}</p>
          </div>
          <div>
            <p>Rider: {label.rider}</p>
            <p>Number of Pcs: {label.pieces}</p>
            <p>COD: {label.cod}</p>
          </div>
          <div>
            <p>Received By (name):</p>
            <p>Signature:</p>
            <p>Date:</p>
          </div>
        </div>
      </div>
      <p className="awb-from" data-awb-from>
        Sent by {from.name}
        {from.phone ? ` · Tel ${from.phone}` : ""} · {from.address}
      </p>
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
              One A4 sheet for each order, with the label on it twice: one on each half, so the sheet folds in two
              along the dotted line. In the print window keep the paper on A4 and the scale on 100%.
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
              <Copy label={label} from={from} half={0} />
              <Copy label={label} from={from} half={1} />
              {/* The middle of the sheet: where it is folded, or cut. */}
              <svg className="awb-cut" viewBox="0 0 595.28 841.89" preserveAspectRatio="none" aria-hidden>
                <line x1={14} x2={581.28} y1={420.945} y2={420.945} stroke="#000" strokeWidth={0.5} strokeDasharray="3.9 2.9" />
              </svg>
            </section>
          ))}
        </div>
      )}
    </div>
  );
}
