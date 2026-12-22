// Whether two orders hold the same pieces, for noticing an order that was
// entered twice. A piece whose print nobody knows yet may be any print: such
// an order still looks the same as the one typed again with its print.
export type PrintPiece = { variantId: string; print: string | null; quantity: number };

export function samePieces(one: PrintPiece[], other: PrintPiece[]) {
  const sorted = (list: PrintPiece[]) => {
    const all = new Map<string, Map<string, number>>();
    for (const piece of list) {
      const prints = all.get(piece.variantId) ?? new Map<string, number>();
      prints.set(piece.print ?? "", (prints.get(piece.print ?? "") ?? 0) + piece.quantity);
      all.set(piece.variantId, prints);
    }
    return all;
  };
  const a = sorted(one), b = sorted(other);
  if (a.size !== b.size) return false;
  const pieces = (prints: Map<string, number>) => [...prints.values()].reduce((sum, n) => sum + n, 0);
  // Pieces with a known print that the other order does not have so.
  const alone = (from: Map<string, number>, to: Map<string, number>) =>
    [...from].reduce((sum, [print, n]) => sum + (print ? Math.max(0, n - (to.get(print) ?? 0)) : 0), 0);
  for (const [variantId, mine] of a) {
    const theirs = b.get(variantId);
    if (!theirs || pieces(mine) !== pieces(theirs)) return false;
    // Each of those has to be one the other order does not know the print of.
    if (alone(mine, theirs) > (theirs.get("") ?? 0) || alone(theirs, mine) > (mine.get("") ?? 0)) return false;
  }
  return true;
}
