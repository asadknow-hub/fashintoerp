// Names of areas are written in many ways ("Mussafah", "Musaffah", "Al
// Rashidiya", "Rashidiyah"). These turn a name into what stays the same
// however it is spelled, so one can be found from the other.

const ORDINALS: Record<string, string> = {
  first: "1",
  second: "2",
  third: "3",
  fourth: "4",
  fifth: "5",
  sixth: "6",
  seventh: "7",
  eighth: "8",
  ninth: "9",
  tenth: "10",
};
// "Al", "Ar", "As"… in front of a name: often left out, or written another way.
const ARTICLES = new Set(["al", "el", "ar", "as", "ad", "an", "at", "az", "ash", "adh", "ath"]);

// The name in small letters, without marks: "Al Barsha First (South)" -> "al barsha 1".
export function areaKey(name: string): string {
  return name
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/&/g, " and ")
    .replace(/\(.*?\)/g, " ")
    .replace(/['’‘`ʻʼ]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(" ")
    .filter(Boolean)
    .map((word) => ORDINALS[word] ?? word.replace(/^(\d+)(st|nd|rd|th)$/, "$1"))
    .join(" ");
}

// The key without "Al" and the like: "al rashidiya" -> "rashidiya".
export function bareKey(key: string): string {
  const words = key.split(" ").filter((word) => !ARTICLES.has(word));
  return words.length ? words.join(" ") : key;
}

// What is left of a name when the letters people swap or drop are taken
// out: "mussafah" and "musaffah" both give "msf".
export function areaSkeleton(key: string): string {
  return bareKey(key)
    .split(" ")
    .map((word) => {
      if (/^\d+$/.test(word)) return word;
      const bones = word
        .replace(/ph/g, "f")
        .replace(/[qgc]/g, "k")
        .replace(/kh/g, "k")
        .replace(/[dt]h/g, "d")
        .replace(/[tz]/g, (letter) => (letter === "z" ? "s" : "d"))
        .replace(/[aeiouyw]/g, "")
        .replace(/h$/, "")
        .replace(/(.)\1+/g, "$1");
      return bones || word[0];
    })
    .join(" ");
}

// How many letters have to change to turn one word into the other.
export function lettersApart(a: string, b: string): number {
  if (a === b) return 0;
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) {
      next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    row = next;
  }
  return row[b.length];
}

// The areas to offer for a city: the best-known ones first, as they are,
// then all the others of the list.
export function areaChoices(known: string[], all: string[]): string[] {
  const seen = new Set(known.map(areaKey));
  const rest: string[] = [];
  for (const name of all) {
    const key = areaKey(name);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    rest.push(name);
  }
  return [...known, ...rest];
}

// The names that fit what was typed, the nearest fit first: a name that
// starts with it, then one with a word that starts with it, then one that
// has it anywhere. When none does, the names that are another spelling of it.
export function areaSearch(options: string[], typed: string): string[] {
  const words = typed.trim().toLowerCase();
  if (!words) return options;
  const starts: string[] = [];
  const wordStarts: string[] = [];
  const inside: string[] = [];
  for (const option of options) {
    const name = option.toLowerCase();
    const at = name.indexOf(words);
    if (at < 0) continue;
    if (at === 0) starts.push(option);
    else if (name.includes(" " + words)) wordStarts.push(option);
    else inside.push(option);
  }
  const found = [...starts, ...wordStarts, ...inside];
  if (found.length > 0) return found;
  // Another spelling: each word typed is, without the letters people swap,
  // the start of a word of the name ("mirdiff" finds "Mirdif").
  const parts = (name: string) =>
    bareKey(areaKey(name))
      .split(" ")
      .filter(Boolean)
      .map((word) => ({ first: word[0], bones: areaSkeleton(word) }));
  const wanted = parts(words);
  if (wanted.reduce((sum, word) => sum + word.bones.length, 0) < 2) return [];
  return options.filter((option) => {
    const has = parts(option);
    return wanted.every((want) =>
      has.some((word) => (want.bones.length < 2 ? word.bones === want.bones && word.first === want.first : word.bones.startsWith(want.bones))),
    );
  });
}
