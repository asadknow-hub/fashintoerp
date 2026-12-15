import { CODE128_WIDTHS } from "@/lib/barcode";

// Reads a Code 128 barcode out of a picture (a frame of a phone's camera),
// worked out here so that no outside service ever sees a parcel. It looks
// along a number of straight lines across the picture, the way a laser
// scanner does: wherever a line crosses the whole barcode, the bars are
// measured, matched to the standard's table and checked with the barcode's
// own check sign.

export type Picture = { data: Uint8ClampedArray | Uint8Array; width: number; height: number };

const STOP = 106;
const START_A = 103;
const START_B = 104;
const START_C = 105;

// How far the widths of a sign are from one of the table (0 is the same),
// or Infinity when it cannot be that one. A camera makes every bar a little
// fatter or thinner than it is, and every gap the other way: a bar and the
// gap next to it together stay right, so it is mostly those that are held
// against the table, and each width alone only loosely.
function distance(runs: number[], from: number, pattern: number[], modules: number) {
  let total = 0;
  for (let n = 0; n < pattern.length; n++) total += runs[from + n];
  const unit = total / modules;
  let pairs = 0;
  let alone = 0;
  for (let n = 0; n < pattern.length; n++) {
    const miss = Math.abs(runs[from + n] - pattern[n] * unit) / unit;
    if (miss > 1.1) return Infinity;
    alone += miss;
    if (n + 1 < pattern.length) {
      const both = Math.abs(runs[from + n] + runs[from + n + 1] - (pattern[n] + pattern[n + 1]) * unit) / unit;
      if (both > 0.6) return Infinity;
      pairs += both;
    }
  }
  return pairs / (pattern.length - 1) + (alone / pattern.length) * 0.3;
}

// The sign that six widths are, if they are close enough to one.
function signAt(runs: number[], from: number, choices?: number[]) {
  let best = -1;
  let least = 0.4;
  const among = choices ?? null;
  for (let value = 0; value < 106; value++) {
    if (among && !among.includes(value)) continue;
    const off = distance(runs, from, CODE128_WIDTHS[value], 11);
    if (off < least) {
      least = off;
      best = value;
    }
  }
  return best;
}

// The values of a barcode as text: letters and signs (sets A and B), digits
// two by two (set C), and the changes between them.
function written(values: number[]) {
  let set = values[0] === START_C ? "C" : values[0] === START_A ? "A" : "B";
  let text = "";
  let once: string | null = null;
  for (const value of values.slice(1)) {
    const now: string = once ?? set;
    once = null;
    if (now === "C") {
      if (value < 100) text += String(value).padStart(2, "0");
      else if (value === 100) set = "B";
      else if (value === 101) set = "A";
      continue;
    }
    if (value < 96) {
      // (Set A's lower half is the control signs: not something we print.)
      if (now === "A" && value >= 64) return null;
      text += String.fromCharCode(value + 32);
    } else if (value === 98) once = now === "A" ? "B" : "A";
    else if (value === 99) set = "C";
    else if (value === 100 && now === "A") set = "B";
    else if (value === 101 && now === "B") set = "A";
  }
  return text;
}

// Where on its line the barcode that readRuns gave last lies: the places of
// its first and last bar among the runs.
let readAt = { from: 0, to: 0 };

// The barcode along one line of bars and gaps (their widths in turn, the
// first one a gap), if there is a whole one on it.
function readRuns(runs: number[]): string | null {
  // (Bars are at the odd places.)
  for (let at = 1; at + 12 < runs.length; at += 2) {
    const start = signAt(runs, at, [START_A, START_B, START_C]);
    if (start < 0) continue;
    // Clear paper before it: at least five modules of it.
    const first = runs.slice(at, at + 6).reduce((sum, run) => sum + run, 0);
    if (runs[at - 1] < (first / 11) * 5) continue;
    const values = [start];
    let from = at + 6;
    let ended = false;
    while (from + 6 < runs.length && values.length < 60) {
      if (distance(runs, from, CODE128_WIDTHS[STOP], 13) < 0.4) {
        ended = true;
        break;
      }
      const value = signAt(runs, from);
      if (value < 0) break;
      values.push(value);
      from += 6;
    }
    if (!ended || values.length < 3) continue;
    const check = values.pop()!;
    if (values.reduce((sum, value, place) => sum + value * Math.max(place, 1), 0) % 103 !== check) continue;
    const text = written(values);
    if (text) {
      readAt = { from: at, to: Math.min(runs.length - 1, from + 6) };
      return text;
    }
  }
  return null;
}

// How light the picture is at a point between its dots (0 black to 255
// white).
function lightAt(picture: Picture, x: number, y: number) {
  const { data, width, height } = picture;
  const left = Math.min(width - 1, Math.max(0, Math.floor(x)));
  const top = Math.min(height - 1, Math.max(0, Math.floor(y)));
  const right = Math.min(width - 1, left + 1);
  const bottom = Math.min(height - 1, top + 1);
  const fx = Math.min(1, Math.max(0, x - left));
  const fy = Math.min(1, Math.max(0, y - top));
  const grey = (px: number, py: number) => {
    const at = (py * width + px) * 4;
    return data[at] * 0.3 + data[at + 1] * 0.59 + data[at + 2] * 0.11;
  };
  return (
    (grey(left, top) * (1 - fx) + grey(right, top) * fx) * (1 - fy) +
    (grey(left, bottom) * (1 - fx) + grey(right, bottom) * fx) * fy
  );
}

// How light each point of a line across the picture is, from (x0, y0) to
// (x1, y1): two points to every dot of the picture (thin bars keep their
// width that way), each the middle of three side by side.
function lightAlong(picture: Picture, x0: number, y0: number, x1: number, y1: number) {
  const reach = Math.hypot(x1 - x0, y1 - y0);
  const length = Math.max(1, Math.round(reach * 2));
  const light = new Float32Array(length);
  // (One step to the side of the line.)
  const sideX = -(y1 - y0) / reach;
  const sideY = (x1 - x0) / reach;
  for (let n = 0; n < length; n++) {
    const x = x0 + ((x1 - x0) * n) / length;
    const y = y0 + ((y1 - y0) * n) / length;
    light[n] =
      (lightAt(picture, x - sideX, y - sideY) + lightAt(picture, x, y) + lightAt(picture, x + sideX, y + sideY)) / 3;
  }
  return light;
}

// The bars and gaps along a line: each point is dark or light by the
// lightest and the darkest near it (so a shadow across the label does not
// matter), and the widths of the stretches are counted. The first is a gap.
function runsOf(light: Float32Array) {
  const length = light.length;
  const reach = Math.max(12, Math.round(length / 14));
  const runs: number[] = [];
  let dark = false;
  let run = 0;
  // The lowest and the highest within reach, kept as the window moves.
  const low: number[] = [];
  const high: number[] = [];
  let next = 0;
  for (let n = 0; n < length; n++) {
    while (next < length && next <= n + reach) {
      while (low.length && light[low[low.length - 1]] >= light[next]) low.pop();
      low.push(next);
      while (high.length && light[high[high.length - 1]] <= light[next]) high.pop();
      high.push(next);
      next++;
    }
    while (low[0] < n - reach) low.shift();
    while (high[0] < n - reach) high.shift();
    const least = light[low[0]];
    const most = light[high[0]];
    // Too little between them: plain paper (or plain dark), no bars here.
    const isDark = most - least > 48 && light[n] < (least + most) / 2;
    if (isDark === dark) run++;
    else {
      runs.push(run);
      dark = isDark;
      run = 1;
    }
  }
  runs.push(run);
  return runs;
}

// The barcode in the picture, or nothing when none can be read. `sideways`
// looks up and down the picture too (a label held sideways); `all` looks
// along many more lines (a photo, where the barcode can be anywhere).
export function readCode128(picture: Picture, also: { sideways?: boolean; all?: boolean } = {}): string | null {
  const { width, height } = picture;
  if (width < 40 || height < 20) return null;
  const lines: [number, number, number, number][] = [];
  // From the middle outwards.
  const parts = also.all
    ? Array.from({ length: 31 }, (_, n) => 0.5 + (n % 2 ? 1 : -1) * Math.ceil(n / 2) * 0.03)
    : [0.5, 0.42, 0.58, 0.34, 0.66, 0.26, 0.74, 0.18, 0.82];
  const tilted = also.all ? [0.5, 0.38, 0.62, 0.26, 0.74, 0.14, 0.86] : [0.5, 0.38, 0.62];
  // Across, level and a little tilted.
  for (const part of parts) {
    const y = height * part;
    lines.push([0, y, width, y]);
  }
  for (const part of tilted) {
    for (const tilt of [0.06, -0.06, 0.12, -0.12]) {
      const y = height * part;
      lines.push([0, y - (width * tilt) / 2, width, y + (width * tilt) / 2]);
    }
  }
  if (also.sideways) {
    for (const part of also.all ? parts : [0.5, 0.4, 0.6, 0.3, 0.7]) lines.push([width * part, 0, width * part, height]);
    if (also.all) {
      for (const part of tilted) {
        for (const tilt of [0.06, -0.06, 0.12, -0.12]) {
          const x = width * part;
          lines.push([x - (height * tilt) / 2, 0, x + (height * tilt) / 2, height]);
        }
      }
    }
  }
  // A photo has no second look to agree with, so there a number counts
  // only when two of the lines read the same.
  const read = new Set<string>();
  const taken = (text: string | null) => {
    if (!text) return null;
    if (!also.all || read.has(text)) return text;
    read.add(text);
    return null;
  };
  for (const [x0, y0, x1, y1] of lines) {
    const runs = runsOf(lightAlong(picture, x0, y0, x1, y1));
    if (runs.length < 20) continue;
    const text = taken(readRuns(runs));
    if (text) return text;
    // The label upside down: the same line read from its other end. (It
    // then has to start on a gap as well.)
    const back = [...runs].reverse();
    const turned = taken(readRuns(back.length % 2 === 0 ? [0, ...back] : back));
    if (turned) return turned;
  }
  return null;
}

/* ---------- Anywhere in the picture, at any angle ---------- */

// The picture in greys, worked out once for a look (0 black to 255 white).
function greys(picture: Picture) {
  const { data, width, height } = picture;
  const grey = new Uint8Array(width * height);
  for (let at = 0, n = 0; n < grey.length; at += 4, n++) {
    grey[n] = (data[at] * 77 + data[at + 1] * 151 + data[at + 2] * 28) >> 8;
  }
  return grey;
}

// The barcode in a frame of the camera, wherever it is in the picture and
// whichever way it is turned: nobody has to line the parcel up. The picture
// is crossed by lines at every angle (ten degrees apart; a line reads the
// barcode when it is within a few degrees of it), close enough together
// that a barcode has more than one of them through it. `sure` says that two
// lines read the same number; a number read by one line only is for the
// caller to hold against its next look. With more than one label in the
// picture, the one nearest its middle is given: the parcel that is aimed
// at, not one lying beside it. `turn` (the number of the look)
// shifts the lines a little each time, so that what falls between the lines
// of one look is under those of the next.
export function findCode128(picture: Picture, turn = 0): { text: string; sure: boolean } | null {
  const { width, height } = picture;
  if (width < 80 || height < 80) return null;
  const grey = greys(picture);
  const centreX = (width - 1) / 2;
  const centreY = (height - 1) / 2;
  const gap = Math.max(14, Math.min(width, height) * 0.04);
  const shift = turn % 2 ? 0.5 : 0;
  // Each number read: by how many lines, and how far from the middle of the
  // picture its barcode lies at the nearest.
  const read = new Map<string, { lines: number; far: number }>();
  const near = Math.min(width, height) * 0.2;
  // (Reused for every line.)
  const light = new Float32Array(Math.ceil(Math.hypot(width, height) * 1.4) + 8);
  // Level first, then more and more turned: most parcels are held nearly straight.
  const angles: number[] = [];
  for (let step = 0; step <= 9; step++) {
    const lean = step * 10 + (turn % 2 ? 5 : 0);
    angles.push(lean);
    if (lean !== 0 && lean !== 180 - lean) angles.push(180 - lean);
  }
  for (const degrees of angles) {
    const angle = (degrees * Math.PI) / 180;
    const alongX = Math.cos(angle);
    const alongY = Math.sin(angle);
    // How far the picture reaches to either side of a line through its middle.
    const reach = (Math.abs(alongY) * width + Math.abs(alongX) * height) / 2;
    const count = Math.floor(reach / gap);
    for (let n = 0; n <= count * 2; n++) {
      // From the middle outwards: 0, 1, -1, 2, -2…
      const place = (n % 2 ? 1 : -1) * Math.ceil(n / 2) + shift;
      const fromX = centreX - alongY * place * gap;
      const fromY = centreY + alongX * place * gap;
      // The stretch of the line that is inside the picture.
      let low = -Infinity;
      let high = Infinity;
      if (Math.abs(alongX) > 1e-6) {
        const a = (0 - fromX) / alongX;
        const b = (width - 1 - fromX) / alongX;
        low = Math.max(low, Math.min(a, b));
        high = Math.min(high, Math.max(a, b));
      } else if (fromX < 0 || fromX > width - 1) continue;
      if (Math.abs(alongY) > 1e-6) {
        const a = (0 - fromY) / alongY;
        const b = (height - 1 - fromY) / alongY;
        low = Math.max(low, Math.min(a, b));
        high = Math.min(high, Math.max(a, b));
      } else if (fromY < 0 || fromY > height - 1) continue;
      if (!(high - low > 100)) continue;
      // Four points to every three dots of the picture, each weighed from
      // the four dots around it.
      const points = Math.min(light.length, Math.floor((high - low) / 0.75));
      for (let at = 0; at < points; at++) {
        const x = fromX + alongX * (low + at * 0.75);
        const y = fromY + alongY * (low + at * 0.75);
        const left = Math.min(width - 2, Math.max(0, x | 0));
        const top = Math.min(height - 2, Math.max(0, y | 0));
        const fx = x - left;
        const fy = y - top;
        const spot = top * width + left;
        light[at] =
          (grey[spot] * (1 - fx) + grey[spot + 1] * fx) * (1 - fy) +
          (grey[spot + width] * (1 - fx) + grey[spot + width + 1] * fx) * fy;
      }
      const runs = runsOf(light.subarray(0, points));
      if (runs.length < 20) continue;
      let along = runs;
      let turned = false;
      let text = readRuns(along);
      if (!text) {
        // The label the other way up: the same line from its other end.
        const back = [...runs].reverse();
        along = back.length % 2 === 0 ? [0, ...back] : back;
        turned = true;
        text = readRuns(along);
      }
      if (!text) continue;
      // Where the middle of that barcode is in the picture.
      let before = 0;
      for (let at = 0; at < readAt.from; at++) before += along[at];
      let span = 0;
      for (let at = readAt.from; at <= readAt.to; at++) span += along[at];
      const middle = turned ? points - (before + span / 2) : before + span / 2;
      const far = Math.hypot(
        fromX + alongX * (low + middle * 0.75) - centreX,
        fromY + alongY * (low + middle * 0.75) - centreY,
      );
      const one = read.get(text) ?? { lines: 0, far: Infinity };
      one.lines++;
      one.far = Math.min(one.far, far);
      read.set(text, one);
      // Read twice, and in the middle of the picture: that is the one.
      // (One read twice at the edge may have another nearer the middle,
      // turned another way: the look goes on.)
      if (one.lines >= 2 && one.far < near && [...read.values()].every((other) => other.far >= one.far)) {
        return { text, sure: true };
      }
    }
  }
  // The one nearest the middle; sure when two lines read it.
  let best: { text: string; lines: number; far: number } | null = null;
  for (const [text, one] of read) if (!best || one.far < best.far) best = { text, ...one };
  return best ? { text: best.text, sure: best.lines >= 2 } : null;
}
