// What "What sells" on a product page can look at, and how its shares are
// worked out. (Kept apart from the screen itself, which runs in the browser.)

export const mixPeriods = [
  { key: "", label: "All time", days: null },
  { key: "90", label: "Last 90 days", days: 90 },
  { key: "30", label: "Last 30 days", days: 30 },
] as const;

// Whole percentages that add up to exactly 100: each share is rounded down
// and the points left over go to the biggest remainders.
export function shares(amounts: number[]) {
  const total = amounts.reduce((sum, n) => sum + n, 0);
  if (total <= 0) return amounts.map(() => 0);
  const exact = amounts.map((n) => (n * 100) / total);
  const whole = exact.map(Math.floor);
  let left = 100 - whole.reduce((sum, n) => sum + n, 0);
  const order = exact
    .map((value, index) => ({ index, rest: value - Math.floor(value) }))
    .sort((a, b) => b.rest - a.rest || amounts[b.index] - amounts[a.index]);
  for (const { index } of order) {
    if (left <= 0) break;
    if (amounts[index] > 0) {
      whole[index]++;
      left--;
    }
  }
  return whole;
}
