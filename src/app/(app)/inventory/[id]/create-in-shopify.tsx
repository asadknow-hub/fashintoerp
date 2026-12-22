"use client";

import { Store } from "lucide-react";
import { useState, useTransition } from "react";
import { Modal } from "@/components/modal";
import type { ProductPlan } from "@/lib/shopify/products";
import { createInShopify, shopifyPlan } from "../actions";

// "Create in Shopify" on a product the online store does not have yet: first
// what would be made there, then the button that makes it (as a draft).
// (Once it is linked the button goes; the pop-up stays until it is closed, to
// say what was done.)
export function CreateInShopify({ productId, unsaved, linked }: { productId: string; unsaved: boolean; linked: boolean }) {
  const [open, setOpen] = useState(false);
  const [plan, setPlan] = useState<ProductPlan | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [looking, startLook] = useTransition();
  const [making, startMake] = useTransition();

  const look = () => {
    setOpen(true);
    setPlan(null);
    setError(null);
    setDone(null);
    startLook(async () => {
      const answer = await shopifyPlan(productId).catch(() => ({ error: "It could not be opened. Check the connection and try again." }));
      if ("error" in answer) setError(answer.error);
      else setPlan(answer.plan);
    });
  };
  const make = (shown: string) =>
    startMake(async () => {
      setError(null);
      const answer = await createInShopify(productId, shown).catch(() => ({
        ok: undefined,
        error: "The connection was lost. Wait three minutes and press the button again: it is never made twice.",
      }));
      if (answer?.error) setError(answer.error);
      else setDone(answer?.ok ?? "Done.");
    });

  return (
    <>
      {!linked && (
        <button type="button" data-create-in-shopify onClick={look} className="btn-secondary">
          <Store className="size-4" /> Create in Shopify
        </button>
      )}
      {open && (
        <Modal
          title="Create in Shopify"
          subtitle="As a draft: no customer sees it until you put it on sale in Shopify"
          onClose={() => !making && setOpen(false)}
        >
          <div className="space-y-3 p-4 text-sm" data-shopify-plan>
            {looking && <p className="text-stone-500">Looking…</p>}
            {plan && !done && (
              <>
                {unsaved && (
                  <p className="rounded-lg bg-amber-50 p-2.5 text-xs font-semibold text-amber-900">
                    You typed changes that are not saved. Shopify gets what is saved.
                  </p>
                )}
                <dl className="grid grid-cols-[6rem_1fr] gap-x-3 gap-y-1.5">
                  <dt className="text-stone-500">Name</dt>
                  <dd className="font-semibold">{plan.name}</dd>
                  <dt className="text-stone-500">Price</dt>
                  <dd className="font-semibold" data-plan-price>
                    {plan.price || "—"}
                  </dd>
                  {plan.sizes.length > 0 && (
                    <>
                      <dt className="text-stone-500">Sizes</dt>
                      <dd className="font-semibold">{plan.sizes.join(", ")}</dd>
                    </>
                  )}
                  <dt className="text-stone-500">Pieces</dt>
                  <dd className="font-semibold">{plan.pieces}</dd>
                  <dt className="text-stone-500">Photos</dt>
                  <dd className="font-semibold">{plan.photos}</dd>
                  <dt className="text-stone-500">Category</dt>
                  <dd className="font-semibold" data-plan-category>
                    {plan.category || "None"}
                  </dd>
                  {plan.brand && (
                    <>
                      <dt className="text-stone-500">Brand</dt>
                      <dd className="font-semibold">{plan.brand}</dd>
                    </>
                  )}
                  <dt className="text-stone-500">Description</dt>
                  <dd className="max-h-28 overflow-y-auto whitespace-pre-line" data-plan-description>
                    {plan.description ? (
                      <>
                        {plan.description}
                        <span className="mt-0.5 block text-xs text-stone-500">Customers read this in the store.</span>
                      </>
                    ) : (
                      "None"
                    )}
                  </dd>
                </dl>
                {plan.colors.length > 0 && (
                  <ul className="grid grid-cols-3 gap-2 sm:grid-cols-4" data-plan-colors>
                    {plan.colors.map((one) => (
                      <li key={one.name} data-plan-color={one.name} data-photo={one.photo ? "yes" : "no"} className="text-center text-xs">
                        <span className="flex aspect-[4/5] items-center justify-center overflow-hidden rounded-lg border border-stone-200 bg-stone-100 text-stone-500">
                          {one.photo ? (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img src={one.photo} alt="" className="size-full object-cover" />
                          ) : (
                            "No photo"
                          )}
                        </span>
                        <b className="mt-1 block truncate">{one.name}</b>
                        <span className="text-stone-500">
                          {one.pieces} {one.pieces === 1 ? "piece" : "pieces"}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
                <details className="rounded-lg border border-stone-200 px-3 py-2">
                  <summary className="cursor-pointer text-xs font-semibold">
                    {plan.variants.length} {plan.variants.length === 1 ? "SKU" : "SKUs"} and their prices, the same as in the ERP
                  </summary>
                  <ul className="mt-2 max-h-48 space-y-1 overflow-y-auto text-xs" data-plan-skus>
                    {plan.variants.map((one) => (
                      <li key={one.id} className="flex justify-between gap-3">
                        <span className="min-w-0 grow truncate">{one.title}</span>
                        <span className="shrink-0 text-stone-500" data-sku-price>
                          {one.price}
                        </span>
                        <span className="shrink-0 font-mono">{one.sku}</span>
                      </li>
                    ))}
                  </ul>
                </details>
                {plan.notes.length > 0 && (
                  <ul className="space-y-1 rounded-lg bg-stone-50 p-2.5 text-xs text-stone-700" data-plan-notes>
                    {plan.notes.map((note) => (
                      <li key={note}>{note}</li>
                    ))}
                  </ul>
                )}
                {plan.blocks.length > 0 && (
                  <ul className="space-y-1 rounded-lg bg-rose-50 p-2.5 text-xs font-semibold text-rose-700" data-plan-blocks>
                    {plan.blocks.map((block) => (
                      <li key={block}>{block}</li>
                    ))}
                  </ul>
                )}
              </>
            )}
            {done && (
              <p role="status" data-plan-done className="rounded-lg bg-emerald-50 p-3 font-semibold text-emerald-800">
                {done}
              </p>
            )}
            {error && (
              <p role="alert" data-plan-error className="rounded-lg bg-rose-50 p-2.5 text-xs font-semibold text-rose-700">
                {error}
              </p>
            )}
            <div className="flex justify-end gap-2 pt-1">
              <button type="button" disabled={making} onClick={() => setOpen(false)} className="btn-secondary">
                {done ? "Close" : "Cancel"}
              </button>
              {plan && !done && (
                <button
                  type="button"
                  data-plan-make
                  disabled={making || plan.blocks.length > 0}
                  onClick={() => make(plan.shown)}
                  className="btn disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {making ? "Creating…" : "Create the draft"}
                </button>
              )}
            </div>
          </div>
        </Modal>
      )}
    </>
  );
}
