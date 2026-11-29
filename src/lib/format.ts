// The one currency the whole system works in.
export const CURRENCY = "AED";

// What an order is called: its FO number, which is how the business knows
// it. Only an order saved without one falls back to the system's own number.
export const orderName = (ref: string | null | undefined, number: number) =>
  ref?.trim() || `#${number}`;

// Money as it is shown everywhere: "AED 1,250.00".
export function formatMoney(value: string | number | null, currency: string = CURRENCY) {
  const amount = Number(value ?? 0);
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

export function variantLabel(v: { size: string | null; color: string | null }) {
  return [v.size, v.color].filter(Boolean).join(" / ") || "One size";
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

// Phone numbers are compared without spaces, dashes or brackets, so
// "0300 123-4567" and "03001234567" are the same customer.
export function cleanPhone(value: string) {
  const digits = plainDigits(value).replace(/[^\d+]/g, "");
  return digits.startsWith("+") ? "+" + digits.slice(1).replace(/\+/g, "") : digits.replace(/\+/g, "");
}

// What was typed in a search box, as a pattern for the database: at most 80
// characters, and with the characters that mean "anything" taken literally.
export function likeTerm(q: string) {
  return "%" + q.trim().slice(0, 80).replace(/[\\%_]/g, "\\$&") + "%";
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
