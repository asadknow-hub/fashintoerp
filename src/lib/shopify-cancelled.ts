import { type SQL, sql } from "drizzle-orm";
import { orders } from "@/db/schema";

// An order the Shopify store says was cancelled, that the ERP still holds as
// open. Cancellations are not copied by themselves, so such an order carries a
// tag until someone cancels it here too: then it is not one any more. One that
// was delivered all the same is not open either (the ERP does not cancel a
// delivered order: it is returned). Nothing is stored for this; it is worked
// out each time.
const settled = ["delivered", "cancelled", "returned"];

export const cancelledInShopify: SQL<boolean> = sql<boolean>`(
  exists (
    select 1 from shopify_order_links l
    where l.order_id = ${orders.id} and l.cancelled_at is not null
  )
  and ${orders.status} not in ('delivered', 'cancelled', 'returned')
)`;

// The same for an order read on its own: Shopify's cancel time, and the ERP's status.
export function stillOpenAfterShopifyCancel(cancelledAt: Date | null | undefined, status: string) {
  return Boolean(cancelledAt) && !settled.includes(status);
}
