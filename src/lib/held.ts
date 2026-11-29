import { type Offer, pieceCost } from "@/lib/offer";

// What a customer holds, and what part of it comes back.
//
// A return or an exchange is made piece by piece: the pieces picked come
// back, the others the customer keeps. These are the sums both the screen
// and the server make, so they always agree.

// A piece (a line of an order) the customer holds right now.
export type HeldPiece = {
  id: string;
  // The order whose line it is, and that order's name when it is an earlier
  // order of the same exchange (the customer kept this piece from it).
  orderId: string;
  from: string | null;
  product: string;
  productId: string;
  // What one piece cost by itself, and the product's prices for several
  // pieces ("2 pieces = 99"), on the day the order was taken.
  price: number;
  offer: Offer;
  // Its price was typed by hand on the order: it is outside those prices.
  ownPrice: boolean;
  // "M Black"
  what: string;
  sku: string;
  quantity: number;
  // What the line comes to on its order: quantity × price − discount.
  value: number;
};

// Which pieces were picked, and how many of each: line id → pieces.
export type Picked = Map<string, number>;

// Reads the picks a form sends: [{ id, quantity }]. Null if it is not that.
export function readPicked(raw: string): Picked | null {
  let list: unknown;
  try {
    list = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!Array.isArray(list)) return null;
  const picked: Picked = new Map();
  for (const one of list) {
    if (typeof one !== "object" || one === null) return null;
    const { id, quantity } = one as { id?: unknown; quantity?: unknown };
    if (typeof id !== "string" || !Number.isInteger(quantity) || (quantity as number) < 1) return null;
    if (picked.has(id)) return null;
    picked.set(id, quantity as number);
  }
  return picked;
}

// Does every pick name a held piece, with no more of it than there is?
export function picksFit(held: HeldPiece[], picked: Picked) {
  const byId = new Map(held.map((piece) => [piece.id, piece]));
  for (const [id, quantity] of picked) {
    const piece = byId.get(id);
    if (!piece || quantity > piece.quantity) return false;
  }
  return true;
}

export const pickedAll = (held: HeldPiece[], picked: Picked) =>
  held.every((piece) => picked.get(piece.id) === piece.quantity);

export const piecesOf = (held: HeldPiece[]) => held.reduce((sum, piece) => sum + piece.quantity, 0);
export const piecesPicked = (picked: Picked) => [...picked.values()].reduce((sum, n) => sum + n, 0);

// What the pieces the customer keeps cost at the product's own prices for
// that many pieces: one trouser kept is the price of one, two kept are the
// price of two ("2 pieces = 99"), whichever pieces were sent back. The
// prices are those of the day the order was taken, not today's. Pieces are
// counted product by product, across sizes and colors, the same way an
// order is priced when it is taken; a piece whose price was typed by hand
// costs that price.
export function keptCost(held: HeldPiece[], picked: Picked) {
  const counted = new Map<string, { pieces: number; one: number }>();
  let cents = 0;
  for (const piece of held) {
    const kept = piece.quantity - (picked.get(piece.id) ?? 0);
    if (kept <= 0) continue;
    if (piece.ownPrice) {
      cents += kept * Math.round(piece.price * 100);
      continue;
    }
    const tally = counted.get(piece.productId) ?? { pieces: 0, one: piece.price };
    for (let n = 0; n < kept; n++) {
      tally.pieces++;
      cents += Math.round(Math.min(piece.price, pieceCost(tally.one, piece.offer, tally.pieces)) * 100);
    }
    counted.set(piece.productId, tally);
  }
  return cents / 100;
}

// What the customer gets back for the picked pieces, before the delivery
// cost they cover: what they paid, less what the pieces they keep cost (and
// less the delivery fee they were charged on the order, which they still
// owe). Everything picked: all of what they paid.
export function paidForPicked(paid: number, held: HeldPiece[], picked: Picked, deliveryFee: number) {
  if (pickedAll(held, picked)) return paid;
  const stays = keptCost(held, picked) + Math.max(deliveryFee, 0);
  return Math.min(Math.max(Math.round((paid - stays) * 100) / 100, 0), paid);
}

// "1 × Linen Shirt · M Black, 2 × …" for the pieces picked.
export function pickedSaid(held: HeldPiece[], picked: Picked) {
  return held
    .filter((piece) => picked.has(piece.id))
    .map((piece) => `${picked.get(piece.id)} × ${piece.product}${piece.what ? ` · ${piece.what}` : ""}`)
    .join(", ");
}
