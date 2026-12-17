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

// ---- An area and a street address that do not agree ----
//
// "Dubai Investment Park" as the area, and "Mushrif" in the street address:
// one of the two is wrong, and the parcel goes to the wrong side of town.
// This looks for the name of a known area written in the street address
// that is far from the order's own area. It only speaks when it is sure:
// a building, road, mall or school named after a place is left alone, a
// name that is also near the area is fine, and so is a street address that
// names the area itself or one next to it.

// How far apart two places must be before they are called different.
const CLASH_KM = 12;

// What may follow a place's name when it is a building, a road or a shop
// named after the place, not the place.
const NAMED_AFTER =
  /^(road|rd|street|st|avenue|ave|boulevard|blvd|lane|tower|towers|building|bldg|mall|mosque|masjid|school|hospital|clinic|hotel|residence|residences|apartments|supermarket|hypermarket|center|centre|city center|city centre|plaza|square|sq|gate|view|views|living|park|pharmacy|bank|restaurant|cafe|cafeteria|metro|station|bridge|roundabout|signal|exit|highway|grocery|salon|nursery|medical|laundry|bakery|gym|club|police|municipality|coop|cooperative|society|petrol)\b/;

// A name of the list that is a road, a building or a person's name: it is
// written in addresses everywhere, so it says nothing of where.
const NOT_A_PLACE =
  /\b(road|rd|street|st|mosque|masjid|highway|bridge|mall|sheikh|shaikh|sheik|hotel|hospital|school|college|stadium|grand)\b/;

// Well-known names that the rules below would leave out (their words are
// common ones, or the name is short), and that are safe to look for.
const SURE_NAMES = new Set([
  "business bay", "international city", "motor city", "damac hills", "dubai hills", "dubai sports city",
  "reem island", "yas island", "tilal city", "deira", "satwa", "warqa", "quoz", "nahda", "majaz", "rolla",
]);
// A name of the list that is a building: looked for only when it is one
// of the well-known areas ("Jumeirah Lake Towers").
const A_BUILDING = /\b(tower|towers|building|buildings|residence|residences|plaza|apartments)\b/;

// Names of one word that are also companies and buildings.
const ALSO_A_BRAND = new Set(["nakheel", "emirates", "etihad", "emaar", "damac"]);

// What may follow a name of one word when it is meant as the place
// ("Mushrif 2", "Qusais industrial 3", "Mirdif villa 8", "Mushrif Dubai").
// Anything else after it ("Jumeirah Living", "Baniyas Square") is the name
// of something, so it is left alone.
const MEANT_AS_PLACE =
  /^(\d+|industrial|residential|area|villa|flat|apartment|apt|house|room|office|shop|unit|floor|near|behind|opposite|opp|beside|next|dubai|sharjah|ajman|abu dhabi|ras khaimah|fujairah|umm quwain|uae)\b/;

// Words that are in the names of many places, and say nothing of where.
const COMMON = new Set([
  ...PLAIN,
  "industrial", "centre", "center", "community", "green", "garden", "gardens", "park", "business",
  "district", "zone", "free", "sector", "block", "phase", "east", "west", "north", "south", "central",
  "residential", "commercial", "market", "souq", "souk", "hills", "heights", "island", "beach", "bay",
  "international", "sports", "motor", "golf", "media", "internet", "academic", "studio", "city", "land",
  "oasis", "villas", "homes", "courtyard", "square", "gate", "view", "views", "lake", "lakes", "creek",
  "corniche", "downtown", "uptown", "main", "first", "second",
]);

type Named = { bare: string; words: number; single: boolean; places: { name: string; city: string; lat: number; lon: number }[] };
let namedPlaces: Map<string, Named> | null = null;

// Every name of the list that is sure enough to be looked for in a street
// address, with every place that has it.
function placesByName() {
  if (namedPlaces) return namedPlaces;
  const known = new Set<string>();
  for (const city of MAP_CITIES) for (const name of UAE_AREAS[city.name] ?? []) known.add(bareKey(areaKey(name)));
  const cities = new Set(MAP_CITIES.flatMap((city) => [areaKey(city.name), bareKey(areaKey(city.name))]));
  const all = new Map<string, Named>();
  for (const city of MAP_CITIES) {
    for (const row of bookOf(city.name).rows) {
      const bare = bareKey(areaKey(row[0]));
      if (!bare || cities.has(bare) || NOT_A_PLACE.test(bare)) continue;
      const words = bare.split(" ");
      if (words.length === 1 && ALSO_A_BRAND.has(bare)) continue;
      const telling = words.filter((word) => !COMMON.has(word) && !/^\d+$/.test(word));
      // A name of one telling word has to be one people know, and long
      // enough not to be a word of something else.
      if (!SURE_NAMES.has(bare)) {
        if (telling.length === 0) continue;
        if (telling.length === 1 && (telling[0].length < 6 || !known.has(bare))) continue;
        if (A_BUILDING.test(bare) && !known.has(bare)) continue;
      }
      const entry = all.get(bare) ?? { bare, words: words.length, single: words.length === 1, places: [] };
      entry.places.push({ name: row[0], city: city.name, lat: row[1], lon: row[2] });
      all.set(bare, entry);
    }
  }
  namedPlaces = all;
  return all;
}

export type AddressClash = {
  // The area as the list has it, and the place the street address names.
  area: string;
  other: string;
  km: number;
};

// The area and the street address of an order name two places that are
// far apart. Nothing when they agree, or when it cannot be told.
export function addressClash(
  cityText: string | null | undefined,
  areaText: string | null | undefined,
  streetText: string | null | undefined,
): AddressClash | null {
  if (!areaText?.trim() || !streetText?.trim()) return null;
  // Where the area is, from the area alone.
  const here = areaSpot(cityText, areaText);
  if (!here || here.rough) return null;
  const areaSaid = ` ${bareKey(areaKey(areaText))} `;
  const found: Named[] = [];
  // Part by part, as the commas cut it ("Villa 12, Mushrif").
  for (const part of streetText.split(/[,;|/\n\r]+|\s[-–—]\s/)) {
    const words = areaKey(part)
      .split(" ")
      .map((word) => SHORT[word] ?? word)
      .join(" ");
    const text = ` ${bareKey(words)} `;
    const said = new Set(text.trim().split(" "));
    // The names written in it, the longest first: a name inside a longer
    // one that was found ("Marina" in "Dubai Marina") is not looked at again.
    const taken: { at: number; end: number }[] = [];
    const names = [...placesByName().values()]
      .filter((named) => said.has(named.bare.split(" ")[0]))
      .sort((a, b) => b.bare.length - a.bare.length);
    for (const named of names) {
      const at = text.indexOf(` ${named.bare} `);
      if (at < 0) continue;
      const end = at + named.bare.length + 1;
      if (taken.some((one) => at >= one.at && end <= one.end)) continue;
      taken.push({ at, end });
      const after = text.slice(end + 1).trim();
      if (NAMED_AFTER.test(after)) continue;
      if (named.single && after && !MEANT_AS_PLACE.test(after)) continue;
      found.push(named);
    }
  }
  let far: AddressClash | null = null;
  for (const named of found) {
    // The street address names the area itself.
    if (areaSaid.includes(` ${named.bare} `) || ` ${named.bare} `.includes(areaSaid)) return null;
    // The nearest place of that name.
    let nearest = named.places[0];
    let km = Infinity;
    for (const place of named.places) {
      const apart = kmBetween(place, here);
      if (apart < km) {
        km = apart;
        nearest = place;
      }
    }
    // It names a place that is the area or next to it: they agree.
    if (km <= CLASH_KM) return null;
    // A name of one word is taken as the place of this city only (many
    // names are in more than one emirate, and on roads and squares).
    if (named.single) {
      const own = named.places.filter((place) => place.city === here.city);
      if (own.length === 0) continue;
      km = Infinity;
      for (const place of own) {
        const apart = kmBetween(place, here);
        if (apart < km) {
          km = apart;
          nearest = place;
        }
      }
    }
    if (!far || km > far.km) far = { area: here.name, other: `${nearest.name}, ${nearest.city}`, km: Math.round(km) };
  }
  return far;
}

// Where an order is on the map: the exact pin the customer sent, when the
// order has one, named after its area; otherwise its area.
export function orderSpot(order: {
  city: string | null;
  area: string | null;
  street: string | null;
  address: string | null;
  pinLat: number | null;
  pinLon: number | null;
}): Spot | null {
  const area = areaSpot(order.city, order.area, order.street ?? order.address);
  if (order.pinLat === null || order.pinLon === null) return area;
  return {
    lat: order.pinLat,
    lon: order.pinLon,
    name: area?.name ?? (order.area || "Pinned place"),
    city: area?.city ?? (order.city || ""),
    rough: false,
  };
}

// The city and area of the list a map point is in (a pin a customer sent).
// `names` are what a map says the place is called, the most exact first
// ("Marina Gate", "Dubai Marina"): the first of them the list has, near the
// point, is the area; otherwise the nearest area of the list, when one is
// near. Nothing when the point is not in the UAE.
export function areaAt(lat: number, lon: number, names: (string | null | undefined)[] = []): { city: string; area: string | null } | null {
  const point = { lat, lon };
  let city: string | null = null;
  let cityKm = 30;
  for (const [name, rows] of Object.entries(AREAS)) {
    for (const row of rows) {
      const km = kmBetween(point, { lat: row[1], lon: row[2] });
      if (km < cityKm) {
        city = name;
        cityKm = km;
      }
    }
  }
  if (!city) return null;
  for (const name of names) {
    const key = areaKey(name ?? "");
    if (!key || key === areaKey(city)) continue;
    const found = inCity(bookOf(city), key);
    if (found && kmBetween(point, { lat: found[1], lon: found[2] }) <= 6) return { city, area: found[0] };
  }
  let near: Row | null = null;
  let nearKm = 3;
  for (const row of bookOf(city).rows) {
    const km = kmBetween(point, { lat: row[1], lon: row[2] });
    if (km < nearKm) {
      near = row;
      nearKm = km;
    }
  }
  return { city, area: near?.[0] ?? null };
}
