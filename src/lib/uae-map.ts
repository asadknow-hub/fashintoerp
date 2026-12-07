// The cities an order is delivered in, and where the middle of each is: a
// delivery whose area is not known is shown there.
export const MAP_CITIES = [
  { name: "Abu Dhabi", lat: 24.4539, lon: 54.3773, also: ["abudhabi", "auh"] },
  { name: "Dubai", lat: 25.2048, lon: 55.2708, also: ["dxb"] },
  { name: "Sharjah", lat: 25.3463, lon: 55.4209, also: ["shj"] },
  { name: "Ajman", lat: 25.4052, lon: 55.5136, also: ["ajm"] },
  { name: "Umm Al Quwain", lat: 25.5647, lon: 55.5552, also: ["umm al-quwain", "uaq", "umq"] },
  { name: "Ras Al Khaimah", lat: 25.7895, lon: 55.9432, also: ["ras al kaimah", "ras al-khaimah", "rak"] },
  { name: "Fujairah", lat: 25.1288, lon: 56.3265, also: ["fuj"] },
  { name: "Al Ain", lat: 24.2075, lon: 55.7447, also: ["alain", "aln"] },
] as const;

export type MapCity = (typeof MAP_CITIES)[number];

// The city of the map an order's city is, however it was written.
export function mapCity(city: string | null | undefined): MapCity | null {
  const said = (city ?? "").trim().toLowerCase().replace(/\s+/g, " ");
  if (!said) return null;
  return MAP_CITIES.find((one) => one.name.toLowerCase() === said || (one.also as readonly string[]).includes(said)) ?? null;
}
