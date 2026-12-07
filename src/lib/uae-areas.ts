import "server-only";
import areas from "@/data/uae-areas.json";
import { areaKey, areaSkeleton, bareKey, lettersApart } from "@/lib/area-names";
import { UAE_AREAS } from "@/lib/locations";
import { kmBetween } from "@/lib/route";
import { MAP_CITIES, mapCity } from "@/lib/uae-map";

// Where an order is on the map, from its city and area as they were
// written. The areas of the UAE and where each is are kept in
// src/data/uae-areas.json (built by scripts/uae-areas from OpenStreetMap,
// © OpenStreetMap contributors, and GeoNames), so nothing about an order is
// sent to a map service to find it.

type Row = [name: string, lat: number, lon: number];
const AREAS = areas as unknown as Record<string, Row[]>;

export type Spot = {
  lat: number;
  lon: number;
  // The area as the list has it, and its city.
  name: string;
  city: string;
  // The area was not found: this is the middle of the city.
  rough: boolean;
};

// Short names people write for the big communities.
const SHORT: Record<string, string> = {
  jvc: "jumeirah village circle",
  jvt: "jumeirah village triangle",
  jlt: "jumeirah lakes towers",
  jbr: "jumeirah beach residence",
  dip: "dubai investment park",
  dso: "dubai silicon oasis",
  difc: "dubai international financial centre",
  impz: "dubai production city",
  tecom: "barsha heights",
  jafza: "jebel ali free zone",
  mbz: "mohamed bin zayed city",
  dic: "dubai internet city",
  dmc: "dubai media city",
  mirdiff: "mirdif",
};

const squeezed = (key: string) => bareKey(key).replace(/ /g, "");

type Book = {
  city: string;
  rows: Row[];
  byKey: Map<string, Row>;
  byBare: Map<string, Row>;
  bySkeleton: Map<string, Row[]>;
  // The best-known names first, for when a few of them fit.
  known: Set<string>;
};
const books = new Map<string, Book>();

function bookOf(city: string): Book {
  let book = books.get(city);
  if (book) return book;
  const rows = AREAS[city] ?? [];
  book = {
    city,
    rows,
    byKey: new Map(),
    byBare: new Map(),
    bySkeleton: new Map(),
    known: new Set((UAE_AREAS[city] ?? []).map(areaKey)),
  };
  for (const row of rows) {
    const key = areaKey(row[0]);
    if (!key) continue;
    if (!book.byKey.has(key)) book.byKey.set(key, row);
    // Without "Al", and without spaces ("Khorfakkan" for "Khor Fakkan").
    const bare = squeezed(key);
    if (!book.byBare.has(bare) || book.known.has(key)) book.byBare.set(bare, row);
    const skeleton = areaSkeleton(key).replace(/ /g, "");
    book.bySkeleton.set(skeleton, [...(book.bySkeleton.get(skeleton) ?? []), row]);
  }
  books.set(city, book);
  return book;
}

// The names of a city that are the same as `key`, or a spelling of it.
function named(book: Book, key: string): Row | null {
  if (!key) return null;
  const bare = squeezed(key);
  const exact = book.byKey.get(key) ?? book.byBare.get(bare);
  if (exact) return exact;
  // Another spelling: the same without the letters people swap, and not
  // many letters apart.
  let best: Row | null = null;
  let bestApart = Infinity;
  for (const row of book.bySkeleton.get(areaSkeleton(key).replace(/ /g, "")) ?? []) {
    const apart = lettersApart(bare, squeezed(areaKey(row[0])));
    if (apart < bestApart) {
      best = row;
      bestApart = apart;
    }
  }
  return best && bestApart <= (bare.length <= 5 ? 1 : Math.max(2, Math.floor(bare.length * 0.3))) ? best : null;
}

// "Al Barsha" when the list has "Al Barsha 1", "Al Barsha 2"…: the first of them.
function family(book: Book, key: string): Row | null {
  const bare = bareKey(key);
  let best: Row | null = null;
  let bestNumber = Infinity;
  for (const row of book.rows) {
    const other = bareKey(areaKey(row[0]));
    if (!other.startsWith(bare + " ")) continue;
    const rest = other.slice(bare.length + 1);
    if (!/^\d+$/.test(rest)) continue;
    if (Number(rest) < bestNumber) {
      best = row;
      bestNumber = Number(rest);
    }
  }
  return best;
}

// Words that are in many names and say nothing of where.
const PLAIN = new Set(["city", "town", "village", "street", "road", "building", "tower", "villa", "area", "the", "new", "old"]);

// The longest name of the city that is written somewhere in `text`
// ("Villa 12, Al Warqa 3, near the park").
function within(book: Book, key: string): Row | null {
  const text = ` ${key} `;
  const cityKey = areaKey(book.city);
  let best: Row | null = null;
  let bestLength = 0;
  for (const row of book.rows) {
    const name = areaKey(row[0]);
    if (name.length < 5 || name === cityKey || PLAIN.has(name) || name.length <= bestLength) continue;
    const at = text.indexOf(` ${name} `);
    if (at < 0) continue;
    // "Al Wasl Road" is a road, not the area of Al Wasl.
    if (/^(road|rd|street|st)\b/.test(text.slice(at + name.length + 2))) continue;
    best = row;
    bestLength = name.length;
  }
  return best;
}

// A part of a name ("Marina" for "Dubai Marina"): the best-known place
// that has it as a whole word, when one does.
function partOf(book: Book, key: string): Row | null {
  const bare = bareKey(key);
  if (bare.length < 5 || PLAIN.has(bare)) return null;
  const fits = book.rows.filter((row) => ` ${areaKey(row[0])} `.includes(` ${bare} `));
  return fits.find((row) => book.known.has(areaKey(row[0]))) ?? (fits.length === 1 ? fits[0] : null);
}

function inCity(book: Book, key: string): Row | null {
  if (!key) return null;
  const words = key.split(" ");
  const long = words.map((word) => SHORT[word] ?? word).join(" ");
  const tries = long === key ? [key] : [long, key];
  for (const one of tries) {
    const found = named(book, one);
    if (found) return found;
  }
  // "Al Barsha 1" when the list has only "Al Barsha", and the other way round.
  const plain = key.replace(/( \d+)+$/, "");
  if (plain !== key) {
    const found = named(book, plain);
    if (found) return found;
  }
  return family(book, key) ?? within(book, long) ?? partOf(book, key);
}

const spot = (row: Row, city: string): Spot => ({ lat: row[1], lon: row[2], name: row[0], city, rough: false });

// The city of the list an order's city is, however it was written
// ("Sharja", "Dubai, UAE").
function cityOf(text: string | null | undefined) {
  const exact = mapCity(text);
  if (exact) return exact;
  const key = areaKey(text ?? "");
  if (!key) return null;
  const bones = areaSkeleton(key).replace(/ /g, "");
  return (
    MAP_CITIES.find((city) => ` ${key} `.includes(` ${areaKey(city.name)} `)) ??
    MAP_CITIES.find(
      (city) =>
        areaSkeleton(areaKey(city.name)).replace(/ /g, "") === bones &&
        lettersApart(squeezed(key), squeezed(areaKey(city.name))) <= 2,
    ) ??
    null
  );
}

// Where an order is. Nothing when even its city is not known.
export function areaSpot(
  cityText: string | null | undefined,
  areaText: string | null | undefined,
  streetText?: string | null,
): Spot | null {
  const area = areaKey(areaText ?? "");
  const city = cityOf(cityText);
  if (city) {
    const book = bookOf(city.name);
    const found = inCity(book, area) ?? (streetText ? within(book, areaKey(streetText)) : null);
    if (found) return spot(found, city.name);
    // Written under the city next door (Sharjah's Al Nahda on an order for
    // Dubai): the nearest place of that name, when it is not far.
    let best: Spot | null = null;
    let bestKm = 60;
    for (const other of MAP_CITIES) {
      if (other.name === city.name || !area) continue;
      const row = named(bookOf(other.name), area);
      if (!row) continue;
      const km = kmBetween({ lat: row[1], lon: row[2] }, city);
      if (km < bestKm) {
        best = spot(row, other.name);
        bestKm = km;
      }
    }
    if (best) return best;
    return { lat: city.lat, lon: city.lon, name: city.name, city: city.name, rough: true };
  }
  // A town that is not a city of the list ("Hatta", "Khor Fakkan", "Kalba")
  // is a place of the list all the same: the area when it is near it,
  // otherwise the town.
  const town = areaKey(cityText ?? "");
  for (const other of town ? MAP_CITIES : []) {
    const book = bookOf(other.name);
    const at = named(book, town) ?? within(book, town);
    if (!at) continue;
    const nearer = inCity(book, area);
    return spot(nearer && kmBetween({ lat: nearer[1], lon: nearer[2] }, { lat: at[1], lon: at[2] }) <= 25 ? nearer : at, other.name);
  }
  // No city written at all: the area, when it is the name of one place.
  if (!town && area) {
    const all = MAP_CITIES.flatMap((other) => {
      const row = bookOf(other.name).byKey.get(area);
      return row ? [spot(row, other.name)] : [];
    });
    if (all.length === 1) return all[0];
  }
  return null;
}
