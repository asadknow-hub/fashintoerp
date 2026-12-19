import { UAE_AREAS } from "@/lib/locations";

// Finding the area in an address whose "City" box holds the emirate itself
// ("Dubai"), as most customers fill it in: the area is then somewhere in the
// street lines ("Villa 3, Al Barsha 1"). Only an area of the ERP's own list
// for that emirate is ever found, and only as whole words: "Deira" is not
// read out of "Madeira Tower". Nothing here touches the database.

// Lower-case words with single spaces: "Al-Barsha,  1" is "al barsha 1".
const plain = (value: string) =>
  value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

// The known area named in these address lines, or nothing. When two are named
// the longer name wins, then the one named first.
export function areaInLines(city: string, lines: (string | null | undefined)[]): string | null {
  const text = ` ${lines.map((line) => plain(line ?? "")).filter(Boolean).join(" , ")} `;
  let best: { area: string; at: number; length: number } | null = null;
  for (const area of UAE_AREAS[city] ?? []) {
    const wanted = plain(area);
    if (!wanted) continue;
    const at = text.indexOf(` ${wanted} `);
    if (at < 0) continue;
    if (!best || wanted.length > best.length || (wanted.length === best.length && at < best.at)) {
      best = { area, at, length: wanted.length };
    }
  }
  return best?.area ?? null;
}
