"use client";

import { Package } from "lucide-react";
import { useRouter } from "next/navigation";
import { useTransition } from "react";

// The product filter above the orders list: only the orders that contain
// the product picked. Everything else in the address (the status filter,
// the dates, the sorting, the search) stays.
export function ProductFilter({
  products,
  picked,
}: {
  products: { id: string; name: string }[];
  picked: string | null;
}) {
  const router = useRouter();
  const [moving, startMove] = useTransition();
  return (
    <label
      data-product-pick
      className={
        "relative flex shrink-0 items-center gap-1.5 rounded-full border py-1 pr-1 pl-2.5 text-xs font-medium " +
        (picked ? "border-brand bg-brand text-white" : "border-stone-200 bg-white text-stone-700") +
        (moving ? " opacity-60" : "")
      }
    >
      <Package className="size-3.5 shrink-0" />
      <span className="sr-only">Product</span>
      <select
        aria-label="Show orders with this product"
        value={picked ?? ""}
        onChange={(event) => {
          const query = new URLSearchParams(window.location.search);
          query.delete("page");
          if (event.target.value) query.set("product", event.target.value);
          else query.delete("product");
          const rest = query.toString();
          startMove(() => router.push(rest ? `/orders?${rest}` : "/orders", { scroll: false }));
        }}
        className={
          "max-w-44 cursor-pointer truncate rounded-full bg-transparent py-0.5 pr-1 font-medium outline-none " +
          (picked ? "text-white [&>option]:text-stone-900" : "")
        }
      >
        <option value="">All products</option>
        {products.map((product) => (
          <option key={product.id} value={product.id}>
            {product.name}
          </option>
        ))}
      </select>
    </label>
  );
}
