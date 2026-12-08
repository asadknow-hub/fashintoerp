// "Add a gift" on an order: something that goes into the parcel for free,
// in words, with a size when it has one.
export const GIFT_SIZES = ["XS", "S", "M", "L", "XL", "XXL"] as const;

// "Scarf (size M)"
export const giftWords = (note: string, size: string | null | undefined) =>
  size ? `${note} (size ${size})` : note;
