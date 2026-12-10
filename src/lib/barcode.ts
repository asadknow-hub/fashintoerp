// A Code 128 barcode, the kind every courier's scanner reads, worked out
// here so that no outside service ever sees an order.
//
// The standard's own table: each of the 106 symbols as eleven bars and
// gaps (1 is black), in the order of their values. The stop sign is two
// modules longer (it ends on a closing bar) and comes after them.
const SYMBOLS = `
  11011001100 11001101100 11001100110 10010011000 10010001100 10001001100
  10011001000 10011000100 10001100100 11001001000 11001000100 11000100100
  10110011100 10011011100 10011001110 10111001100 10011101100 10011100110
  11001110010 11001011100 11001001110 11011100100 11001110100 11101101110
  11101001100 11100101100 11100100110 11101100100 11100110100 11100110010
  11011011000 11011000110 11000110110 10100011000 10001011000 10001000110
  10110001000 10001101000 10001100010 11010001000 11000101000 11000100010
  10110111000 10110001110 10001101110 10111011000 10111000110 10001110110
  11101110110 11010001110 11000101110 11011101000 11011100010 11011101110
  11101011000 11101000110 11100010110 11101101000 11101100010 11100011010
  11101111010 11001000010 11110001010 10100110000 10100001100 10010110000
  10010000110 10000101100 10000100110 10110010000 10110000100 10011010000
  10011000010 10000110100 10000110010 11000010010 11001010000 11110111010
  11000010100 10001111010 10100111100 10010111100 10010011110 10111100100
  10011110100 10011110010 11110100100 11110010100 11110010010 11011011110
  11011110110 11110110110 10101111000 10100011110 10001011110 10111101000
  10111100010 11110101000 11110100010 10111011110 10111101110 11101011110
  11110101110 11010000100 11010010000 11010011100
`
  .trim()
  .split(/\s+/);
const STOP = "1100011101011";

// The same table as widths, for reading a barcode back: each symbol's three
// bars and three gaps in turn (they add up to eleven modules), and the stop
// sign's seven (thirteen modules), its value 106.
const widthsOf = (modules: string) => {
  const widths: number[] = [];
  for (let at = 0; at < modules.length; ) {
    let run = 1;
    while (modules[at + run] === modules[at]) run++;
    widths.push(run);
    at += run;
  }
  return widths;
};
export const CODE128_WIDTHS: number[][] = [...SYMBOLS.map(widthsOf), widthsOf(STOP)];
const START_B = 104;
const START_C = 105;
const TO_B = 100;
const TO_C = 99;

const digitsAt = (text: string, from: number) => {
  let n = 0;
  while (from + n < text.length && text[from + n] >= "0" && text[from + n] <= "9") n++;
  return n;
};

// The symbol values for a text: letters and signs one by one (set B), and
// runs of digits two to a symbol (set C) wherever that makes it shorter.
// Then the check symbol the standard asks for. Only plain keyboard letters,
// digits and signs can be written; anything else gives null.
export function code128Values(text: string): number[] | null {
  if (!text || !/^[\x20-\x7e]+$/.test(text)) return null;
  const values: number[] = [];
  let at = 0;
  let pairs = false;
  const first = digitsAt(text, 0);
  if (first >= 4 || (first === 2 && text.length === 2)) {
    pairs = true;
    values.push(START_C);
  } else values.push(START_B);
  while (at < text.length) {
    const run = digitsAt(text, at);
    if (pairs) {
      if (run >= 2) {
        values.push(Number(text.slice(at, at + 2)));
        at += 2;
        continue;
      }
      values.push(TO_B);
      pairs = false;
    }
    // Digits to the end need four of them to be worth the change; digits in
    // the middle need six (the change back costs a symbol too).
    const worth = at + run === text.length ? 4 : 6;
    if (run >= worth) {
      // An odd run: its first digit stays a letter of its own.
      if (run % 2 === 1) {
        values.push(text.charCodeAt(at) - 32);
        at++;
      }
      values.push(TO_C);
      pairs = true;
      continue;
    }
    values.push(text.charCodeAt(at) - 32);
    at++;
  }
  const check = values.reduce((sum, value, place) => sum + value * Math.max(place, 1), 0) % 103;
  return [...values, check];
}

// The barcode as a row of modules: "1" is a black bar one module wide.
export function code128(text: string): string | null {
  const values = code128Values(text);
  return values ? values.map((value) => SYMBOLS[value]).join("") + STOP : null;
}

// The same as the black bars to draw: where each starts and how wide it is,
// in modules, with the whole width.
export function code128Bars(text: string) {
  const modules = code128(text);
  if (!modules) return null;
  const bars: { x: number; width: number }[] = [];
  for (let at = 0; at < modules.length; at++) {
    if (modules[at] !== "1") continue;
    let width = 1;
    while (modules[at + width] === "1") width++;
    bars.push({ x: at, width });
    at += width;
  }
  return { width: modules.length, bars };
}
