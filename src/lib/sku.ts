// How the codes of products are made.

export const code = (value: string, length: number) =>
  value
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "")
    .slice(0, length);

// A short code made from the product's name, e.g. "Linen Shirt" → LINSHI.
export function productCode(name: string) {
  const words = name.split(/\s+/).filter(Boolean);
  const made =
    words.length > 1
      ? words
          .slice(0, 3)
          .map((w) => code(w, 3))
          .join("")
      : code(name, 6);
  return made || "ITEM";
}

// The SKU of one size and color: the product's code plus the color and size.
export function skuFor(base: string, size: string | null, color: string | null) {
  return [base, color && code(color, 3), size && code(size, 4)].filter(Boolean).join("-");
}
