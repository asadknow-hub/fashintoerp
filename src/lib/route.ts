// The order to visit places in, so the way round is short. Worked out from
// straight lines between them (roads are not known here), which is close
// enough to say what comes after what.

export type Point = { lat: number; lon: number };

// Kilometres between two places, in a straight line.
export function kmBetween(a: Point, b: Point): number {
  const north = (a.lat - b.lat) * 111.2;
  const east = (a.lon - b.lon) * 111.2 * Math.cos(((a.lat + b.lat) / 2) * (Math.PI / 180));
  return Math.hypot(north, east);
}

const lengthOf = (points: Point[], order: number[], start: Point | null) => {
  let km = start && order.length ? kmBetween(start, points[order[0]]) : 0;
  for (let i = 1; i < order.length; i++) km += kmBetween(points[order[i - 1]], points[order[i]]);
  return km;
};

// Always to the nearest place not visited yet.
function nearestFirst(points: Point[], from: Point, first: number | null): number[] {
  const left = new Set(points.map((_, index) => index));
  const order: number[] = [];
  let at = from;
  if (first !== null) {
    order.push(first);
    left.delete(first);
    at = points[first];
  }
  while (left.size) {
    let best = -1;
    let bestKm = Infinity;
    for (const index of left) {
      const km = kmBetween(at, points[index]);
      if (km < bestKm) {
        best = index;
        bestKm = km;
      }
    }
    order.push(best);
    left.delete(best);
    at = points[best];
  }
  return order;
}

// Turns stretches of the way round the other way while that makes it shorter.
function untangle(points: Point[], order: number[], start: Point | null): number[] {
  let best = order;
  let bestKm = lengthOf(points, best, start);
  for (let round = 0; round < 30; round++) {
    let better = false;
    for (let i = 0; i < best.length - 1; i++) {
      for (let j = i + 1; j < best.length; j++) {
        // Without a place to start from, the first place can move as well.
        const tried = [...best.slice(0, i), ...best.slice(i, j + 1).reverse(), ...best.slice(j + 1)];
        const km = lengthOf(points, tried, start);
        if (km < bestKm - 1e-9) {
          best = tried;
          bestKm = km;
          better = true;
        }
      }
    }
    if (!better) break;
  }
  return best;
}

// The places in the order to visit them: from `start` when it is given
// (where the rider is), otherwise the shortest way through them all. Gives
// the positions in `points`.
export function visitOrder(points: Point[], start: Point | null = null): number[] {
  if (points.length <= 1) return points.map((_, index) => index);
  if (start) return untangle(points, nearestFirst(points, start, null), start);
  // No starting place: try from each of them (from a few, when there are many).
  const edge = (value: (point: Point) => number) =>
    points.reduce((best, point, index) => (value(point) > value(points[best]) ? index : best), 0);
  const firsts =
    points.length <= 24
      ? points.map((_, index) => index)
      : [...new Set([edge((p) => p.lat), edge((p) => -p.lat), edge((p) => p.lon), edge((p) => -p.lon)])];
  let best: number[] = [];
  let bestKm = Infinity;
  for (const first of firsts) {
    const order = untangle(points, nearestFirst(points, points[first], first), null);
    const km = lengthOf(points, order, null);
    if (km < bestKm - 1e-9) {
      best = order;
      bestKm = km;
    }
  }
  return best;
}

export const routeKm = (points: Point[], order: number[], start: Point | null = null) => lengthOf(points, order, start);
