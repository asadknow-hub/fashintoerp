// What a scan of a parcel's barcode came to: done (ok), nothing to do (a
// note, such as "already packed"), or refused (an error). `name` is the
// order it was, `id` the order's own (for the screen to show it).
export type Scanned = { ok?: string; note?: string; error?: string; name?: string; id?: string };
