import "server-only";
import { and, eq, sql } from "drizzle-orm";
import { db, type Tx } from "@/db";
import { orderItems } from "@/db/schema";
import { orderName, variantLabel } from "@/lib/format";
import type { HeldPiece, Picked } from "@/lib/held";

// The pieces the customer of a delivered order holds right now: the pieces
// of the order itself (those that did not come back already), and, when the
// order is an exchange, the pieces they kept from the orders it replaced.
export async function heldPieces(tx: Tx | typeof db, orderId: string): Promise<HeldPiece[]> {
  const rows = await tx.execute<{
    id: string;
    order_id: string;
    depth: number;
    number: number;
    ref: string | null;
    product: string;
    product_id: string;
    own_price: boolean;
    price_2: string | null;
    price_3: string | null;
    price_4: string | null;
    size: string | null;
    color: string | null;
    sku: string;
    quantity: number;
    unit_price: string;
    discount: string;
  }>(sql`
    with recursive up as (
      select o.id, o.exchange_of_id, 0 as depth from orders o where o.id = ${orderId}
      union all
      select p.id, p.exchange_of_id, up.depth + 1 from orders p join up on p.id = up.exchange_of_id
      where up.depth < 50
    )
    select
      i.id, i.order_id, up.depth, o.number, o.tracking_number as ref,
      p.name as product, p.id as product_id, i.own_price, i.price_2, i.price_3, i.price_4,
      v.size, v.color, v.sku,
      i.quantity, i.unit_price, i.discount
    from up
    join orders o on o.id = up.id
    join order_items i on i.order_id = up.id
    join variants v on v.id = i.variant_id
    join products p on p.id = v.product_id
    where
      (up.depth = 0 and coalesce(i.back_state, '') not in ('stock', 'discarded'))
      or (up.depth > 0 and i.back_state in ('kept', 'none'))
    order by up.depth desc, p.name, v.created_at, v.sku, i.id
  `);
  return rows.map((row) => ({
    id: row.id,
    orderId: row.order_id,
    from: Number(row.depth) > 0 ? orderName(row.ref, Number(row.number)) : null,
    product: row.product,
    productId: row.product_id,
    // The prices of the day the order was taken, as kept on the line.
    price: Number(row.unit_price),
    ownPrice: row.own_price === true,
    offer: {
      price2: row.price_2 === null ? null : Number(row.price_2),
      price3: row.price_3 === null ? null : Number(row.price_3),
      price4: row.price_4 === null ? null : Number(row.price_4),
    },
    what: variantLabel(row),
    sku: row.sku,
    quantity: Number(row.quantity),
    value: Number(row.quantity) * Number(row.unit_price) - Number(row.discount),
  }));
}

// The delivery fee the customer was charged when they paid for the goods: on
// the order itself, or, for an exchange, on the first order of its chain.
export async function deliveryFeePaid(tx: Tx | typeof db, orderId: string) {
  const [row] = await tx.execute<{ fee: string }>(sql`
    with recursive up as (
      select o.id, o.exchange_of_id, o.shipping_fee, 0 as depth from orders o where o.id = ${orderId}
      union all
      select p.id, p.exchange_of_id, p.shipping_fee, up.depth + 1 from orders p
      join up on p.id = up.exchange_of_id where up.depth < 50
    )
    select shipping_fee as fee from up where exchange_of_id is null limit 1
  `);
  return Number(row?.fee ?? 0);
}

// Marks what comes back and what stays: a picked piece is awaited back, and
// every other piece of the order itself is kept by the customer. A line of
// which only some pieces were picked is split in two, so each line has one
// fate. (A piece kept from an earlier order simply stays kept.)
export async function markComingBack(tx: Tx, orderId: string, held: HeldPiece[], picked: Picked) {
  for (const piece of held) {
    const taken = picked.get(piece.id) ?? 0;
    if (taken === 0) {
      if (piece.orderId === orderId) {
        await tx
          .update(orderItems)
          .set({ backState: "kept", backAt: null })
          .where(eq(orderItems.id, piece.id));
      }
      continue;
    }
    if (taken === piece.quantity) {
      await tx
        .update(orderItems)
        .set({ backState: null, backAt: null })
        .where(eq(orderItems.id, piece.id));
      continue;
    }
    // Some of the line: the line becomes the pieces coming back, and a new
    // line holds the ones that stay. The discount is shared out by pieces.
    const [line] = await tx.select().from(orderItems).where(eq(orderItems.id, piece.id)).for("update");
    if (!line) continue;
    const discountBack = Math.round(((Number(line.discount) * taken) / line.quantity) * 100) / 100;
    await tx
      .update(orderItems)
      .set({ quantity: taken, discount: discountBack.toFixed(2), backState: null, backAt: null })
      .where(eq(orderItems.id, line.id));
    await tx.insert(orderItems).values({
      orderId: line.orderId,
      variantId: line.variantId,
      quantity: line.quantity - taken,
      unitPrice: line.unitPrice,
      discount: (Number(line.discount) - discountBack).toFixed(2),
      unitCost: line.unitCost,
      price2: line.price2,
      price3: line.price3,
      price4: line.price4,
      ownPrice: line.ownPrice,
      backState: "kept",
    });
  }
}

// An order that goes back to being simply "with the customer" (its return
// or exchange was undone): nothing of it is marked kept or not coming back.
export async function forgetKept(tx: Tx, orderId: string) {
  await tx
    .update(orderItems)
    .set({ backState: null, backAt: null })
    .where(and(eq(orderItems.orderId, orderId), sql`${orderItems.backState} in ('none', 'kept')`));
}
