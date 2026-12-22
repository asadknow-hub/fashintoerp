import { colorDot, knownColor } from "./colors";

// What an order line says instead of a print when the piece goes out plain
// although its product is printed to order (it was sold before that, say).
// Chosen with Edit items; no print can have this name.
export const NO_PRINT = "Plain";

// How a print looks on a piece: light ink on a dark color, dark ink on a
// light one. (Shared by the browser and the server: the online store is told
// the same.)
export const LIGHT_INK = "#f4f2ec";
export const DARK_INK = "#161616";

// The colors the pieces really have, for the store's page: the round buttons
// and the small tiles there stand beside a photo of the piece. (The dots of
// the ERP, in lib/colors.ts, are brighter.)
const CLOTH: Record<string, string> = {
  black: "#1a1a1b",
  gray: "#a8abb1",
  grey: "#a8abb1",
  navy: "#1d2844",
  "navy blue": "#1d2844",
  blue: "#5a7ab2",
  green: "#3f5a47",
  "forest green": "#3f5a47",
  "bottle green": "#3f5a47",
  maroon: "#6a1a2d",
};
// `other`: what else the same color is called, for when the first name says
// nothing (the store may call a color otherwise than the ERP).
export function clothOf(color: string, other = "") {
  const names = [color, other];
  const cloth = (name: string) => CLOTH[name.trim().toLowerCase()];
  return names.map(cloth).find(Boolean) ?? names.map(knownColor).find(Boolean) ?? colorDot(color);
}

export function inkOn(cloth: string) {
  const at = (from: number) => {
    const part = parseInt(cloth.slice(from, from + 2), 16) / 255;
    return part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4;
  };
  const light = 0.2126 * at(1) + 0.7152 * at(3) + 0.0722 * at(5);
  return light > 0.27 ? DARK_INK : LIGHT_INK;
}
