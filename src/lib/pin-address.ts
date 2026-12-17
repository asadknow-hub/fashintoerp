import "server-only";
import { openShortLink, placeName, readPin } from "@/lib/pin";
import { areaAt } from "@/lib/uae-areas";

// The address a pasted pin is at, to fill in the order's City, Area and
// Street by itself. The city and area come from our own list of the UAE's
// areas. The street and building are asked of OpenStreetMap's address
// service: only the two numbers of the point are sent, nothing about the
// customer. If it does not answer in time, the city and area still come.
export type PinAddress = { city: string; area: string | null; street: string | null };

type Reverse = {
  name?: string;
  addresstype?: string;
  category?: string;
  address?: Record<string, string | undefined>;
};


async function reverse(lat: number, lon: number): Promise<Reverse | null> {
  const url = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${lat.toFixed(6)}&lon=${lon.toFixed(6)}&zoom=18&addressdetails=1&accept-language=en`;
  try {
    const answer = await fetch(url, {
      headers: { "User-Agent": "erp-order-address/1.0", Accept: "application/json" },
      signal: AbortSignal.timeout(5000),
      cache: "no-store",
    });
    if (!answer.ok) return null;
    return (await answer.json()) as Reverse;
  } catch {
    return null;
  }
}

const tidy = (text: string | null | undefined) => (text ?? "").replace(/\s+/g, " ").trim();

export async function pinAddress(typed: unknown): Promise<PinAddress | null> {
  const read = readPin(typed);
  if ("error" in read || !read.pin) return null;
  let point = read.point;
  let link: string | null = read.pin;
  if (!point) {
    const opened = await openShortLink(read.pin);
    point = opened?.point ?? null;
    link = opened?.link ?? link;
  }
  if (!point) return null;
  const found = await reverse(point.lat, point.lon);
  const address = found?.address ?? {};
  const place = areaAt(point.lat, point.lon, [
    address.neighbourhood,
    address.quarter,
    address.residential,
    address.suburb,
    address.city_district,
    address.hamlet,
    address.village,
    address.town,
  ]);
  if (!place) return null;
  // "Marina Gate 1, Al Marsa Street": the building (as the link names it,
  // or the map), then the road.
  const building = tidy(
    placeName(link) ??
      address.building ??
      // (Only a building's own name: a shop or a café next door would
      // send the rider to the wrong door.)
      (found?.name && (found.addresstype === "building" || found.category === "building") ? found.name : null),
  );
  const road = tidy([address.house_number, address.road].filter(Boolean).join(" "));
  const parts = [building, road].filter((part, at, all) => part && all.indexOf(part) === at);
  // (A road named like the area adds nothing: "Dubai Marina, Dubai Marina".)
  const street = parts.filter((part) => part.toLowerCase() !== (place.area ?? "").toLowerCase()).join(", ");
  return { city: place.city, area: place.area, street: street.slice(0, 200) || null };
}
