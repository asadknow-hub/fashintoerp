// A pin location: the place a customer sent on WhatsApp ("Location"), or a
// Google Maps link, pasted on an order. It is kept as it was pasted, and
// where it says the exact place (the two numbers of a map point) those are
// kept too, so the riders' maps put the order on the very spot.

export type PinPoint = { lat: number; lon: number };

// The map sites a pin may come from. A link to anywhere else is not taken,
// so a pin never opens a page that is not a map.
const MAP_HOSTS = /(^|\.)(google\.[a-z.]+|goo\.gl|g\.co|apple\.com|waze\.com|here\.com|openstreetmap\.org)$/i;

const NUMBER = String.raw`(-?\d{1,3}\.\d+)`;
// Where a map link says the place, most exact first: a place's own point,
// the point asked for, then the middle of the picture.
const POINT_PATTERNS = [
  new RegExp(String.raw`!3d${NUMBER}!4d${NUMBER}`),
  new RegExp(String.raw`[?&](?:q|query|ll|sll|daddr|destination|center|coordinate)=(?:loc:)?${NUMBER},\s*\+?${NUMBER}`, "i"),
  new RegExp(String.raw`/maps/(?:search|place|dir)/(?:[^/@]*/)?\+?${NUMBER},\s*\+?${NUMBER}`, "i"),
  new RegExp(String.raw`@${NUMBER},${NUMBER}`),
  new RegExp(String.raw`[?&]to=ll\.${NUMBER},${NUMBER}`, "i"),
];

const pointOk = (lat: number, lon: number) =>
  Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180 && !(lat === 0 && lon === 0);

const decode = (text: string) => {
  try {
    return decodeURIComponent(text.replace(/\+/g, " "));
  } catch {
    return text;
  }
};

// The exact place a pin (or any map link) says, when it says one.
export function pinPoint(text: string | null | undefined): PinPoint | null {
  if (!text) return null;
  const read = decode(text);
  for (const pattern of POINT_PATTERNS) {
    const found = pattern.exec(read);
    if (found && pointOk(Number(found[1]), Number(found[2]))) return { lat: Number(found[1]), lon: Number(found[2]) };
  }
  // Just the two numbers ("25.2048, 55.2708").
  const plain = /^\s*(-?\d{1,2}\.\d{3,})\s*,\s*(-?\d{1,3}\.\d{3,})\s*$/.exec(read);
  if (plain && pointOk(Number(plain[1]), Number(plain[2]))) return { lat: Number(plain[1]), lon: Number(plain[2]) };
  return null;
}

const mapLink = (text: string): URL | null => {
  try {
    const url = new URL(text);
    return (url.protocol === "https:" || url.protocol === "http:") && MAP_HOSTS.test(url.hostname) ? url : null;
  } catch {
    return null;
  }
};

// What was pasted, made ready to keep: the map link out of the message it
// came in (WhatsApp sends "Location: https://maps.google.com/?q=…"), or the
// two numbers. Empty is no pin. Anything else is turned down.
export function readPin(typed: unknown): { pin: string | null; point: PinPoint | null } | { error: string } {
  const text = String(typed ?? "").trim();
  if (!text) return { pin: null, point: null };
  const links = text.match(/https?:\/\/[^\s<>"']+/gi) ?? [];
  for (const raw of links) {
    const link = mapLink(raw.replace(/[),.;!]+$/, ""));
    if (!link) continue;
    const pin = link.toString();
    if (pin.length > 1000) return { error: "That map link is too long. Copy the location link again from WhatsApp." };
    return { pin, point: pinPoint(pin) };
  }
  if (!links.length) {
    const point = pinPoint(text);
    if (point) return { pin: `${point.lat},${point.lon}`, point };
  }
  return { error: "That is not a map location. Paste the location link from WhatsApp or Google Maps." };
}

// Short links (maps.app.goo.gl/…) do not say the place themselves; Google
// says it when the link is opened. Asked once, when the pin is saved; if
// Google does not answer in time, the pin is kept as it is and still opens.
const SHORT = /(^|\.)(goo\.gl|g\.co)$/i;
export async function placeOfShortLink(pin: string): Promise<PinPoint | null> {
  return (await openShortLink(pin))?.point ?? null;
}

// Where a short link leads: the full map link, and the place it says.
export async function openShortLink(pin: string): Promise<{ point: PinPoint | null; link: string } | null> {
  const link = mapLink(pin);
  if (!link || !SHORT.test(link.hostname)) return null;
  let next: string = link.toString();
  try {
    for (let hop = 0; hop < 4; hop++) {
      const answer = await fetch(next, { redirect: "manual", signal: AbortSignal.timeout(4000), cache: "no-store" });
      const to = answer.headers.get("location");
      if (!to) return null;
      const point = pinPoint(to);
      if (point) return { point, link: new URL(to, next).toString() };
      const followed = mapLink(new URL(to, next).toString());
      if (!followed) return null;
      next = followed.toString();
    }
  } catch {
    // Google could not be asked: the pin is kept without the point.
  }
  return null;
}

// The name of the place a Google Maps link is about, when it is a place
// (".../maps/place/Marina+Gate+1/@25.08,55.14…"), not a dropped pin.
export function placeName(link: string | null | undefined): string | null {
  if (!link) return null;
  const found = /\/maps\/place\/([^/@?]+)/i.exec(link);
  if (!found) return null;
  const name = decode(found[1]).replace(/\s+/g, " ").trim();
  // (A dropped pin's "place" is its two numbers.)
  if (!name || /\d+\s*°|^-?\d+\.\d+\s*,/.test(name) || pinPoint(name)) return null;
  return name.slice(0, 120);
}

// What a pin opens: the exact point in Google Maps, or the link itself.
export function pinHref(pin: string | null | undefined, point?: PinPoint | null): string | null {
  if (!pin) return null;
  const where = point ?? pinPoint(pin);
  if (where) return `https://www.google.com/maps/search/?api=1&query=${where.lat},${where.lon}`;
  return mapLink(pin)?.toString() ?? null;
}

// What is saved on the order for what was pasted: the pin, and its exact
// place when it says one (asking Google for a short link's place).
export async function pinOf(
  typed: unknown,
): Promise<{ pinLocation: string | null; pinLat: number | null; pinLon: number | null } | { error: string }> {
  const read = readPin(typed);
  if ("error" in read) return read;
  const point = read.point ?? (read.pin ? await placeOfShortLink(read.pin) : null);
  return { pinLocation: read.pin, pinLat: point?.lat ?? null, pinLon: point?.lon ?? null };
}
