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

// The part of what the customer paid that belongs to the picked pieces:
// split by what the lines come to, or by pieces when no prices were typed.
export function pickedShare(paid: number, held: HeldPiece[], picked: Picked) {
  if (pickedAll(held, picked)) return paid;
  const all = held.reduce((sum, piece) => sum + Math.max(piece.value, 0), 0);
  let part = 0;
  let whole = 0;
  for (const piece of held) {
    const taken = picked.get(piece.id) ?? 0;
    if (all > 0) {
      part += (Math.max(piece.value, 0) * taken) / piece.quantity;
      whole += Math.max(piece.value, 0);
    } else {
      part += taken;
      whole += piece.quantity;
    }
  }
  if (whole <= 0) return 0;
  return Math.round(((paid * part) / whole) * 100) / 100;
}

// "1 × Linen Shirt · M Black, 2 × …" for the pieces picked.
export function pickedSaid(held: HeldPiece[], picked: Picked) {
  return held
    .filter((piece) => picked.has(piece.id))
    .map((piece) => `${picked.get(piece.id)} × ${piece.product}${piece.what ? ` · ${piece.what}` : ""}`)
    .join(", ");
}
