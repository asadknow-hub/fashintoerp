import { NO_PRINT } from "./prints-look";

// The one currency the whole system works in.
export const CURRENCY = "AED";

// What an order is called: its FO number, which is how the business knows
// it. Only an order saved without one falls back to the system's own number.
export const orderName = (ref: string | null | undefined, number: number) =>
  ref?.trim() || `#${number}`;

// The number on our own airway bill for an order: "FL" and the order's own
// number, eight digits long ("FL00001253"). It is what the barcode says.
export const ownAwbNumber = (number: number) => `FL${String(number).padStart(8, "0")}`;
// The order number inside one that was typed or scanned, if it is one.
export function orderOfOwnAwb(typed: string) {
  const found = /^FL(\d{1,10})$/i.exec(typed.trim());
  return found ? Number(found[1]) : null;
}

// Money as it is shown everywhere: "AED 1,250.00".
export function formatMoney(value: string | number | null, currency: string = CURRENCY) {
  // (An amount too small to show, or none taken off, is 0.00 and not -0.00.)
  const given = Number(value ?? 0);
  const amount = Math.abs(given) < 0.005 ? 0 : given;
  const number = new Intl.NumberFormat("en", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(Number.isFinite(amount) ? amount : 0);
  return `${currency} ${number}`;
}

export function isTimeZone(value: string) {
  try {
    new Intl.DateTimeFormat("en", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

const safeZone = (value: string) => (isTimeZone(value) ? value : "UTC");

export function formatDate(date: Date, timeZone: string) {
  return new Intl.DateTimeFormat("en", {
    timeZone: safeZone(timeZone),
    day: "numeric",
    month: "short",
    year: "numeric",
  }).format(date);
}

export function formatDateTime(date: Date, timeZone: string) {
  return new Intl.DateTimeFormat("en", {
    timeZone: safeZone(timeZone),
    day: "numeric",
    month: "short",
    hour: "numeric",
    minute: "2-digit",
  }).format(date);
}

// How long ago, said short: "25 m", "7 h", "3 d".
export function ageShort(ms: number) {
  const minutes = Math.max(0, Math.floor(ms / 60_000));
  if (minutes < 60) return `${minutes} m`;
  if (minutes < 24 * 60) return `${Math.floor(minutes / 60)} h`;
  return `${Math.floor(minutes / (24 * 60))} d`;
}

// A piece in words: its size and color, and the print that goes on it when
// one was chosen ("M / Black / GZM print"). With `printed` (the product is
// printed to order) a print that is still to be asked for is said as well:
// for the lists people pack from.
type Piece = { size: string | null; color: string | null; print?: string | null; printed?: boolean | null };
const printWords = (v: Piece) =>
  v.print === NO_PRINT ? "no print" : v.print ? `${v.print} print` : v.printed ? "print not chosen" : null;
export function variantLabel(v: Piece) {
  return [v.size, v.color, printWords(v)].filter(Boolean).join(" / ") || "One size";
}

// The same as it is written among other words ("M Black (GZM print)").
// Empty when there is nothing to tell the pieces of the product apart.
export function pieceWords(v: Piece) {
  const print = printWords(v);
  return [v.size, v.color, print && `(${print})`].filter(Boolean).join(" ");
}

// Small helpers for reading form fields safely.
// What was typed in a box of a form. Nothing typed by hand is ever this
// long: the limit only stops a made-up request from storing a book.
const LONGEST = 20_000;
export function text(form: FormData, key: string) {
  const value = form.get(key);
  return typeof value === "string" ? value.slice(0, LONGEST).trim() : "";
}

// The same, no longer than fits the box it is for.
export const upTo = (max: number, value: string) => value.slice(0, max).trim();

export function optional(form: FormData, key: string) {
  return text(form, key) || null;
}

// Digits typed on an Arabic or Persian keyboard, as the usual 0-9 (and their
// decimal and thousands marks as "." and ",").
export function plainDigits(value: string) {
  return value
    .replace(/[\u0660-\u0669]/g, (digit) => String(digit.charCodeAt(0) - 0x0660))
    .replace(/[\u06f0-\u06f9]/g, (digit) => String(digit.charCodeAt(0) - 0x06f0))
    .replace(/\u066b/g, ".")
    .replace(/\u066c/g, ",");
}

// A number as people type it, as one the system can read: "1,250" and
// "1,250.50" lose their thousands commas, "12,5" gets a decimal point.
export function plainNumber(value: string) {
  const typed = plainDigits(value).replace(/\s/g, "");
  if (/^\d{1,3}(,\d{3})+(\.\d+)?$/.test(typed)) return typed.replace(/,/g, "");
  if (/^\d+,\d{1,2}$/.test(typed)) return typed.replace(",", ".");
  return typed;
}

// For a form: while someone types, digits from an Arabic or Persian keyboard
// are turned into 0-9 in the box itself, before anything reads them.
export function keepPlainDigits(event: { target: EventTarget }) {
  const box = event.target;
  if (
    (box instanceof HTMLInputElement || box instanceof HTMLTextAreaElement) &&
    /[\u0660-\u0669\u06f0-\u06f9\u066b\u066c]/.test(box.value) &&
    ["decimal", "numeric", "tel"].includes(box.inputMode)
  ) {
    const at = box.selectionStart;
    box.value = plainDigits(box.value);
    if (at !== null) box.setSelectionRange(at, at);
  }
}

export function wholeNumber(form: FormData, key: string) {
  const raw = plainNumber(text(form, key));
  const n = Number(raw);
  return raw !== "" && Number.isInteger(n) ? n : NaN;
}

// Money from a form field, as a string like "12.50". Null when invalid.
export function amount(form: FormData, key: string) {
  const raw = plainNumber(text(form, key));
  if (!raw) return "0";
  const n = Number(raw);
  // Capped well above any real amount, and below what the database can hold.
  return Number.isFinite(n) && n >= 0 && n <= 99_999_999 ? n.toFixed(2) : null;
}

export function isUuid(value: string) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
    value,
  );
}

const SIZE_ORDER = ["XXXS", "XXS", "XS", "S", "M", "L", "XL", "XXL", "2XL", "XXXL", "3XL", "4XL", "5XL"];

// Puts clothing sizes in the order people expect (S, M, L…), numbers lowest
// first, and anything else in the order it was added.
export function sortSizes<T extends string | null>(sizes: T[]): T[] {
  const rank = (size: T, index: number) => {
    if (size === null) return [3, index];
    const known = SIZE_ORDER.indexOf(size.toUpperCase());
    if (known >= 0) return [0, known];
    const number = Number(size);
    if (size.trim() !== "" && Number.isFinite(number)) return [1, number];
    return [2, index];
  };
  return sizes
    .map((size, index) => ({ size, key: rank(size, index) }))
    .sort((a, b) => a.key[0] - b.key[0] || a.key[1] - b.key[1])
    .map((entry) => entry.size);
}

// An order's star, written out: when it was starred (as words) and by whom.
// Nothing when it has no star.
export const starWords = (at: string | null, by: string | null) =>
  at ? `Starred ${at}${by ? ` by ${by}` : ""}: highest priority` : null;

// Phone numbers are compared without spaces, dashes or brackets, so
// "0300 123-4567" and "03001234567" are the same customer.
export function cleanPhone(value: string) {
  const digits = plainDigits(value).replace(/[^\d+]/g, "");
  return digits.startsWith("+") ? "+" + digits.slice(1).replace(/\+/g, "") : digits.replace(/\+/g, "");
}

// The part of a phone number that is the same however it is written: the
// digits without a leading 0 or 00, and without the UAE's country code.
// "0551234567", "551234567", "+971 55 123 4567" and "00971551234567" all
// come to "551234567".
export function phoneCore(value: string) {
  let digits = plainDigits(value).replace(/\D/g, "").replace(/^0+/, "");
  if (digits.startsWith("971") && digits.length >= 11) digits = digits.slice(3).replace(/^0+/, "");
  return digits;
}

// Is this the same number, written two ways? (One may carry a country code
// the other leaves out: then the shorter is the end of the longer.)
export function samePhone(a: string, b: string) {
  const [short, long] = [phoneCore(a), phoneCore(b)].sort((x, y) => x.length - y.length);
  if (short.length < 7) return short !== "" && short === long;
  return long.endsWith(short);
}

// Mobile 1 is always written the local way, starting with 0: "551234567",
// "+971 55 123 4567" and "00971551234567" all become "0551234567". A number
// of another country ("+44…", "0044…") is left as it was typed.
export function localPhone(value: string) {
  const phone = cleanPhone(value);
  const abroad =
    (phone.startsWith("+") && !phone.startsWith("+971")) || (phone.startsWith("00") && !phone.startsWith("00971"));
  if (!phone || abroad) return phone;
  const core = phoneCore(phone);
  return core ? "0" + core : phone;
}

// While a mobile number is being typed: one that starts with any digit but
// 0 gets the 0 in front at once.
export function zeroFirst(typed: string) {
  const value = typed.trimStart();
  return /^[1-9]/.test(plainDigits(value)) ? "0" + value : typed;
}

// How alike two names are, from 0 (nothing in common) to 1 (the same),
// whatever the capitals, spaces and dots: "Mohamed Irfan" and "Mohammed
// Irfaan" come out close. (The share of letter pairs the two have in common.)
export function nameLikeness(a: string, b: string) {
  const plain = (name: string) =>
    name
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[^\p{L}\p{N}]+/gu, "");
  const [x, y] = [plain(a), plain(b)];
  if (!x || !y) return 0;
  if (x === y) return 1;
  if (x.length < 2 || y.length < 2) return 0;
  const pairs = (text: string) => {
    const found = new Map<string, number>();
    for (let i = 0; i < text.length - 1; i++) {
      const pair = text.slice(i, i + 2);
      found.set(pair, (found.get(pair) ?? 0) + 1);
    }
    return found;
  };
  const [first, second] = [pairs(x), pairs(y)];
  let shared = 0;
  for (const [pair, count] of first) shared += Math.min(count, second.get(pair) ?? 0);
  return (2 * shared) / (x.length - 1 + (y.length - 1));
}

// How many single changes (a digit dropped, added or mistyped) turn one
// number into the other, counted up to `limit`.
export function digitsApart(a: string, b: string, limit = 2) {
  if (Math.abs(a.length - b.length) > limit) return limit + 1;
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) {
      next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    row = next;
  }
  return Math.min(row[b.length], limit + 1);
}

// What was typed in a search box, as a pattern for the database: at most 80
// characters, and with the characters that mean "anything" taken literally.
export function likeTerm(q: string) {
  return (
    "%" +
    q
      // (No control characters: the database refuses them in text.)
      .replace(/[\u0000-\u001f]/g, " ")
      .trim()
      .slice(0, 80)
      .replace(/[\\%_]/g, "\\$&") +
    "%"
  );
}

// Phone numbers are stored as plain digits ("+971501234567"). A search typed
// with spaces or dashes, with a leading 0 or with the country code still
// finds them: these are the patterns to look for.
export function phoneTerms(q: string) {
  if (/[a-z]/i.test(q)) return [];
  const digits = q.replace(/\D/g, "").replace(/^0+/, "").slice(0, 20);
  if (digits.length < 4) return [];
  const terms = [digits];
  if (digits.startsWith("971") && digits.length > 6) terms.push(digits.slice(3).replace(/^0+/, ""));
  return terms.map((term) => `%${term}%`);
}
