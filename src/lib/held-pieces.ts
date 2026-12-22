import "server-only";
import { and, eq, sql } from "drizzle-orm";
import { db, type Tx } from "@/db";
import { orderItems } from "@/db/schema";
import { orderName, variantLabel } from "@/lib/format";
import type { HeldPiece, Picked } from "@/lib/held";

// The pieces the customer of a delivered order holds right now: the pieces
// of the order itself (those that did not come back already), and, when the
// order is an exchange, the pieces they kept from the orders it replaced.
// (`lock` holds those lines still until the change that reads them is saved,
// so nothing else can settle or rewrite them in between.)
export async function heldPieces(
  tx: Tx | typeof db,
  orderId: string,
  lock = false,
): Promise<HeldPiece[]> {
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
    print: string | null;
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
      v.size, v.color, i.print, v.sku,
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
    ${lock ? sql`for update of i` : sql``}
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
//
// `why` says which return or exchange they come back for: the order returned
// (asReturn), or the new order of an exchange. It is written on each picked
// line, so that undoing that return or exchange can put exactly those pieces
// back with the customer (see releasePieces).
export async function markComingBack(
  tx: Tx,
  orderId: string,
  held: HeldPiece[],
  picked: Picked,
  why: { for: string; asReturn: boolean },
) {
  const coming = { backState: null, backAt: null, backFor: why.for, backReturn: why.asReturn };
  for (const piece of held) {
    const taken = picked.get(piece.id) ?? 0;
    if (taken === 0) {
      if (piece.orderId === orderId) {
        await tx
          .update(orderItems)
          .set({ backState: "kept", backAt: null, backFor: null, backReturn: false })
          .where(eq(orderItems.id, piece.id));
      }
      continue;
    }
    if (taken === piece.quantity) {
      await tx.update(orderItems).set(coming).where(eq(orderItems.id, piece.id));
      continue;
    }
    // Some of the line: the line becomes the pieces coming back, and a new
    // line holds the ones that stay. The discount is shared out by pieces.
    const [line] = await tx.select().from(orderItems).where(eq(orderItems.id, piece.id)).for("update");
    if (!line) continue;
    const discountBack = Math.round(((Number(line.discount) * taken) / line.quantity) * 100) / 100;
    await tx
      .update(orderItems)
      .set({ quantity: taken, discount: discountBack.toFixed(2), ...coming })
      .where(eq(orderItems.id, line.id));
    await tx.insert(orderItems).values({
      orderId: line.orderId,
      variantId: line.variantId,
      quantity: line.quantity - taken,
      print: line.print,
      unitPrice: line.unitPrice,
      discount: (Number(line.discount) - discountBack).toFixed(2),
      unitCost: line.unitCost,
      price2: line.price2,
      price3: line.price3,
      price4: line.price4,
      ownPrice: line.ownPrice,
      // What stays keeps the line's state when it is a piece kept from an
      // earlier order ("kept", or the older "not coming back").
      backState: piece.orderId === orderId ? "kept" : (line.backState ?? "kept"),
    });
  }
}

// An order that goes back to being simply "with the customer" (its return
// or exchange was undone): nothing of it is marked kept or not coming back.
export async function forgetKept(tx: Tx, orderId: string) {
  await tx
    .update(orderItems)
    .set({ backState: null, backAt: null, backFor: null, backReturn: false })
    .where(and(eq(orderItems.orderId, orderId), sql`${orderItems.backState} in ('none', 'kept')`));
}

// Undoes what a return or an exchange asked to come back: the pieces picked
// for it (on the order itself and on the earlier orders of its chain) are
// with the customer again. `head` is the order the customer's pieces are
// counted from once this is undone: its own lines become plain lines again,
// and lines of earlier orders become "kept" again.
//
// A piece already received back stays as it was settled, unless `takeOut`
// is given: then the return itself is being undone ("it never happened"),
// so a piece put back into stock for it is taken out again, through
// `takeOut`, and is with the customer once more.
export async function releasePieces(
  tx: Tx,
  why: { for: string; asReturn: boolean },
  head: string,
  takeOut?: (line: typeof orderItems.$inferSelect) => Promise<void>,
) {
  const lines = await tx
    .select()
    .from(orderItems)
    .where(and(eq(orderItems.backFor, why.for), eq(orderItems.backReturn, why.asReturn)))
    .orderBy(orderItems.variantId, orderItems.id)
    .for("update");
  for (const line of lines) {
    const settled = line.backState === "stock" || line.backState === "discarded";
    if (settled && !takeOut) continue;
    if (line.backState === "stock" && takeOut) await takeOut(line);
    await tx
      .update(orderItems)
      .set({
        backState: line.orderId === head ? null : "kept",
        backAt: null,
        backFor: null,
        backReturn: false,
      })
      .where(eq(orderItems.id, line.id));
  }
  return lines;
}

// An exchange that is cancelled or deleted no longer brings the old pieces
// back: those that were awaited for it are with the customer again, and the
// order it replaced is a plain delivered order once more.
export async function undoExchange(tx: Tx, exchangeId: string, replacedId: string) {
  await releasePieces(tx, { for: exchangeId, asReturn: false }, replacedId);
  await forgetKept(tx, replacedId);
}

// What the customer paid for the goods of an order changed (its COD was
// corrected): that is what a return of an exchange made for it gives back,
// all the way down the chain. Where only some pieces were returned, the
// pieces kept still cost what they cost, so what comes back moves by the
// same amount as what was paid. (`keepSent`: money that was sent back to the
// customer already stays what it was.)
export async function paidOnFirstOrderIs(tx: Tx, firstOrderId: string, paid: string | number, keepSent = false) {
  await tx.execute(sql`
    with recursive chain as (
      select x.id from orders x where x.exchange_of_id = ${firstOrderId}
      union all
      select y.id from orders y join chain c on y.exchange_of_id = c.id
    )
    update orders set
      return_amount = case
        when status = 'returned' and return_amount is not null then
          least(
            greatest(${paid}::numeric - (coalesce(refund_base, ${paid}::numeric) - return_amount), 0),
            ${paid}::numeric
          )
        else return_amount end,
      refund_base = ${paid}::numeric
    where id in (select id from chain)
      ${keepSent ? sql`and not (status = 'returned' and refund_sent_at is not null)` : sql``}`);
}

// The same for an order that was itself returned in part: to be run BEFORE
// its new amount is written, while the old one can still be read.
export async function paidOnThisOrderWillBe(tx: Tx, orderId: string, paid: string | number) {
  await tx.execute(sql`
    update orders set return_amount = least(
      greatest(
        ${paid}::numeric - ((case when payment = 'cod' then cod_amount else total end) - return_amount),
        0
      ),
      ${paid}::numeric
    )
    where id = ${orderId} and exchange_of_id is null
      and status = 'returned' and return_amount is not null`);
}
