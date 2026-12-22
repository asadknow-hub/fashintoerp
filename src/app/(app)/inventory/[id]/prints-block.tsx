"use client";

import { ArrowUp, Check, Copy, Plus, Shirt, Trash2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";
import type { ActionState } from "@/components/action-form";
import { confirmBox } from "@/components/ask";
import { storeFile } from "@/components/media-manager";
import { Modal } from "@/components/modal";
import { PrintMark } from "@/components/prints";
import { Block } from "@/components/ui";
import type { MediaMode } from "@/lib/media-rules";
import { discardUpload } from "../actions";
import { addPrint, movePrintUp, removePrint, sendPrintsToShop, setPrinted, setPrintOffered } from "./prints-actions";

export type PrintRow = { id: string; name: string; url: string; active: boolean; used: boolean };

const LOST = { error: "The connection was lost. Try again." };

// "Prints" on a product's page: whether its customers choose one, the prints
// there are, and giving them to the online store.
export function PrintsBlock({
  productId,
  printed,
  prints,
  shop,
  note,
  mode,
}: {
  productId: string;
  printed: boolean;
  prints: PrintRow[];
  // What the online store has: null for a product that is not in it.
  shop: "same" | "old" | "never" | null;
  note: string | null;
  mode: MediaMode;
}) {
  const [said, setSaid] = useState<ActionState>(null);
  const [list, setList] = useState(false);
  const [page, setPage] = useState(false);
  const [busy, start] = useTransition();
  const [sending, startSend] = useTransition();
  const run = (what: () => Promise<ActionState>) => start(async () => setSaid(await what().catch(() => LOST)));

  const offered = prints.filter((one) => one.active);
  const flip = async () => {
    const sure = printed
      ? await confirmBox("Its customers no longer choose a print. Orders that have one keep it.", { title: "Sell it without prints?", yes: "Without prints" })
      : await confirmBox("Every order of it then has to say its print before it can be packed. Stock stays one number for each size and color.", {
          title: "Customers choose a print?",
          yes: "Yes, they choose",
        });
    if (sure) run(() => setPrinted(productId, !printed));
  };

  return (
    <Block
      title="Prints"
      icon={<Shirt />}
      subtitle={printed ? "Its customers choose one of these. Stock counts the plain pieces." : "For a product that is printed after the order comes in."}
      aside={
        <button
          type="button"
          data-printed={printed ? "yes" : "no"}
          disabled={busy}
          onClick={flip}
          className={"btn-secondary btn-sm " + (printed ? "border-emerald-300 bg-emerald-50 text-emerald-800" : "")}
        >
          {busy ? "Working…" : printed ? "Customers choose: Yes" : "Customers choose: No"}
        </button>
      }
    >
      <div className="space-y-3 text-sm" data-prints-block>
        {printed && (
          <>
            <ul className="flex flex-wrap gap-2" data-prints-offered>
              {offered.map((one) => (
                <li key={one.id} className="text-center text-[10px] leading-tight font-bold">
                  <PrintMark url={one.url} color="Black" className="h-12 w-10" />
                  {one.name}
                </li>
              ))}
              {offered.length === 0 && <li className="font-semibold text-rose-700">No print is offered: add one.</li>}
            </ul>
            <div className="flex flex-wrap gap-2">
              <button type="button" data-prints-edit onClick={() => setList(true)} className="btn-secondary btn-sm">
                Change the prints
              </button>
              <button type="button" data-prints-page onClick={() => setPage(true)} className="btn-secondary btn-sm">
                The shop&apos;s page
              </button>
            </div>
          </>
        )}
        {shop !== null && (printed || shop === "old") && (
          <div
            data-prints-shop={shop}
            className={
              "flex flex-wrap items-center gap-2 rounded-lg p-2.5 text-xs font-semibold " +
              (shop === "same" ? "bg-emerald-50 text-emerald-800" : "bg-amber-50 text-amber-900")
            }
          >
            <span className="min-w-0 flex-1">
              {shop === "same"
                ? "The shop has these prints."
                : !printed
                  ? "The shop still offers prints on it."
                  : shop === "never"
                    ? "The shop does not have the prints yet."
                    : "The shop does not have the last changes yet."}
            </span>
            <button
              type="button"
              data-prints-send
              disabled={sending || busy}
              onClick={() => startSend(async () => setSaid(await sendPrintsToShop(productId).catch(() => LOST)))}
              className={shop === "same" ? "btn-secondary btn-sm" : "btn btn-sm"}
            >
              {sending ? "Sending…" : shop === "same" ? "Send again" : "Send to the shop"}
            </button>
          </div>
        )}
        {printed && shop === null && (
          <p className="text-xs text-stone-500">When you create it in Shopify, the prints go with it.</p>
        )}
        {note && !said?.error && <p className="rounded-lg bg-rose-50 p-2.5 text-xs font-semibold text-rose-700" data-prints-note>{note}</p>}
        {said && (
          <p
            role={said.error ? "alert" : "status"}
            data-prints-said
            className={"rounded-lg p-2.5 text-xs font-semibold " + (said.error ? "bg-rose-50 text-rose-700" : "bg-stone-100 text-stone-700")}
          >
            {said.error ?? said.ok}
          </p>
        )}
      </div>
      {list && <PrintList prints={prints} mode={mode} onClose={() => setList(false)} />}
      {page && <ShopPage onClose={() => setPage(false)} />}
    </Block>
  );
}

// A picture made ready for a print: what is around it cut off, no larger than
// the shop needs. Only its shape is used (it is shown in the ink that fits
// the color), so it needs a see-through background.
const LARGEST = 1200;
async function shapeOf(file: File): Promise<File> {
  const picture = await createImageBitmap(file).catch(() => null);
  if (!picture) throw new Error("This file is not a picture that can be read. Use a PNG.");
  const small = Math.min(1, 1600 / Math.max(picture.width, picture.height));
  const width = Math.max(1, Math.round(picture.width * small)), height = Math.max(1, Math.round(picture.height * small));
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const pen = canvas.getContext("2d", { willReadFrequently: true })!;
  pen.drawImage(picture, 0, 0, width, height);
  const dots = pen.getImageData(0, 0, width, height).data;
  let left = width, top = height, right = -1, bottom = -1, clear = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const alpha = dots[(y * width + x) * 4 + 3];
      if (alpha < 128) clear++;
      if (alpha < 8) continue;
      if (x < left) left = x;
      if (x > right) right = x;
      if (y < top) top = y;
      if (y > bottom) bottom = y;
    }
  }
  if (right < 0) throw new Error("The picture is empty.");
  if (clear < width * height * 0.02) {
    throw new Error("The picture has a background. Save it as a PNG with a see-through (transparent) background.");
  }
  const w = right - left + 1, h = bottom - top + 1, fit = Math.min(1, LARGEST / Math.max(w, h));
  const out = document.createElement("canvas");
  out.width = Math.max(1, Math.round(w * fit));
  out.height = Math.max(1, Math.round(h * fit));
  out.getContext("2d")!.drawImage(canvas, left, top, w, h, 0, 0, out.width, out.height);
  const blob = await new Promise<Blob | null>((done) => out.toBlob(done, "image/png"));
  if (!blob) throw new Error("The picture could not be read. Try another one.");
  return new File([blob], "print.png", { type: "image/png" });
}

function PrintList({ prints, mode, onClose }: { prints: PrintRow[]; mode: MediaMode; onClose: () => void }) {
  const [said, setSaid] = useState<ActionState>(null);
  const [name, setName] = useState("");
  const [file, setFile] = useState<{ file: File; url: string } | null>(null);
  const [adding, setAdding] = useState(false);
  const [busy, start] = useTransition();
  const input = useRef<HTMLInputElement>(null);
  const router = useRouter();
  const run = (what: () => Promise<ActionState>) => start(async () => setSaid(await what().catch(() => LOST)));
  useEffect(() => () => void (file && URL.revokeObjectURL(file.url)), [file]);

  const choose = async (picked: File | undefined) => {
    if (!picked) return;
    setSaid(null);
    try {
      const shape = await shapeOf(picked);
      setFile({ file: shape, url: URL.createObjectURL(shape) });
      if (!name) setName(picked.name.replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ").replace(/[,()[\]<>"·|]/g, "").trim().slice(0, 30).toUpperCase());
    } catch (err) {
      setSaid({ error: err instanceof Error ? err.message : "This picture could not be read." });
    }
  };
  const add = async () => {
    if (!file || adding) return;
    setAdding(true);
    setSaid(null);
    let url = "";
    try {
      url = await storeFile(mode, "products", file.file, () => {});
      const result = await addPrint(name, url);
      setSaid(result);
      if (result?.error) await discardUpload(url).catch(() => null);
      else {
        setFile(null);
        setName("");
      }
      router.refresh();
    } catch (err) {
      setSaid({ error: err instanceof Error && !url ? err.message : LOST.error });
    } finally {
      setAdding(false);
    }
  };

  return (
    <Modal title="Prints" subtitle="One list, the same for every product whose customers choose a print" onClose={onClose}>
      <div className="space-y-3 p-4 text-sm" data-print-list>
        <ul className="divide-y divide-stone-100">
          {prints.map((one, at) => (
            <li key={one.id} data-print-row={one.name} className="flex items-center gap-3 py-1.5">
              <PrintMark url={one.url} color="Black" className={"h-11 w-9 " + (one.active ? "" : "opacity-40")} />
              <b className={"min-w-0 flex-1 truncate " + (one.active ? "" : "text-stone-400")}>{one.name}</b>
              <button
                type="button"
                disabled={busy || at === 0}
                aria-label={`Move ${one.name} up`}
                title="Earlier in the list"
                onClick={() => run(() => movePrintUp(one.id))}
                className="flex size-9 cursor-pointer items-center justify-center rounded-md text-stone-500 hover:bg-stone-100 disabled:cursor-default disabled:opacity-25"
              >
                <ArrowUp className="size-4" />
              </button>
              <button
                type="button"
                disabled={busy}
                aria-pressed={one.active}
                onClick={() => run(() => setPrintOffered(one.id, !one.active))}
                className={"btn-secondary btn-sm w-24 " + (one.active ? "border-emerald-300 bg-emerald-50 text-emerald-800" : "")}
              >
                {one.active ? "Offered" : "Off"}
              </button>
              <button
                type="button"
                disabled={busy || one.used}
                aria-label={`Remove ${one.name}`}
                title={one.used ? "Orders have it: switch it off instead" : "Remove"}
                onClick={async () => {
                  if (await confirmBox(`Remove the print ${one.name}?`, { yes: "Remove", danger: true })) run(() => removePrint(one.id));
                }}
                className="flex size-9 cursor-pointer items-center justify-center rounded-md text-rose-600 hover:bg-rose-50 disabled:cursor-default disabled:opacity-25"
              >
                <Trash2 className="size-4" />
              </button>
            </li>
          ))}
        </ul>

        <div className="space-y-2 rounded-lg border border-stone-200 p-3">
          <b className="text-xs">Add a print</b>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={mode === "off"}
              onClick={() => input.current?.click()}
              className="flex h-14 w-12 shrink-0 cursor-pointer items-center justify-center rounded-md border border-dashed border-stone-400 text-stone-500"
              aria-label="Choose the picture"
            >
              {file ? <PrintMark url={file.url} color="Black" className="size-full" /> : <Plus className="size-4" />}
            </button>
            <input
              ref={input}
              type="file"
              accept="image/png,image/webp"
              className="hidden"
              data-print-file
              onChange={(event) => {
                void choose(event.target.files?.[0]);
                event.target.value = "";
              }}
            />
            <input
              value={name}
              onChange={(event) => setName(event.target.value)}
              maxLength={30}
              placeholder="Name"
              aria-label="Name of the print"
              className="input min-w-0 flex-1"
            />
            <button type="button" data-print-add disabled={!file || !name.trim() || adding} onClick={add} className="btn btn-sm">
              {adding ? "Adding…" : "Add"}
            </button>
          </div>
          <p className="text-xs text-stone-500">A PNG with a see-through background. It is shown in white or black, whichever fits the color of the piece.</p>
        </div>
        {said && (
          <p
            role={said.error ? "alert" : "status"}
            data-print-list-said
            className={"rounded-lg p-2.5 text-xs font-semibold " + (said.error ? "bg-rose-50 text-rose-700" : "bg-emerald-50 text-emerald-800")}
          >
            {said.error ?? said.ok}
          </p>
        )}
      </div>
    </Modal>
  );
}

// What is done once in Shopify: the page that shows the prints. Its code is
// copied from here.
function ShopPage({ onClose }: { onClose: () => void }) {
  const [code, setCode] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    fetch("/shop/print-page.liquid")
      .then(async (answer) => {
        const text = await answer.text();
        // (Signed out meanwhile: the sign-in page comes back instead.)
        if (!answer.ok || !text.includes("data-fi")) throw new Error();
        setCode(text);
      })
      .catch(() => setFailed(true));
  }, []);
  const copy = async () => {
    if (!code) return;
    try {
      await navigator.clipboard.writeText(code);
    } catch {
      const box = document.createElement("textarea");
      box.value = code;
      box.style.position = "fixed";
      box.style.opacity = "0";
      document.body.appendChild(box);
      box.select();
      document.execCommand("copy");
      box.remove();
    }
    setCopied(true);
  };
  return (
    <Modal title="The shop's page for prints" subtitle="Done once in Shopify, and again when you change to another theme" onClose={onClose}>
      <div className="space-y-3 p-4 text-sm" data-shop-page>
        <button type="button" data-copy-page disabled={!code} onClick={copy} className="btn w-full justify-center">
          {copied ? <Check className="size-4" /> : <Copy className="size-4" />}
          {copied ? "Copied" : failed ? "It could not be opened" : code ? "1. Copy the page code" : "Loading…"}
        </button>
        <ol className="list-decimal space-y-1.5 pl-5 marker:font-bold" start={2}>
          <li>
            In Shopify open <b>Online Store</b>, then <b>Edit theme</b>.
          </li>
          <li>
            In the box at the top, choose <b>Products</b>, then <b>Create template</b>. Name it <b>print</b>, based on <b>Default product</b>.
          </li>
          <li>
            On the left, hide <b>Product information</b> (the eye beside it).
          </li>
          <li>
            Press <b>Add section</b>, choose <b>Custom Liquid</b>, and paste into its box.
          </li>
          <li>
            Drag it to the top and press <b>Save</b>.
          </li>
          <li>
            Read the product&apos;s <b>description</b> in Shopify: it shows on the page too, and must not say that there are no prints.
          </li>
        </ol>
        <p className="rounded-lg bg-amber-50 p-2.5 text-xs font-semibold text-amber-900">
          Do this before you press &quot;Send to the shop&quot;. Then place one test order with a print, and look at it here.
        </p>
      </div>
    </Modal>
  );
}
