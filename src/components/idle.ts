// Is anyone at this screen? A screen that was touched a moment ago keeps
// itself up to date every few seconds; one that nobody has touched for a
// while asks far less often, and catches up the moment it is touched again.
// (Every question a screen asks is work for the server, which is paid for.)

// Not touched for this long: the screen is left alone ("idle").
export const IDLE_AFTER = 2 * 60_000;
// Not touched for this long: left for the night, or the weekend.
const LONG_IDLE = 30 * 60_000;

// (Opening the page counts as a touch.)
let last = Date.now();
let listening = false;
const wakers = new Set<() => void>();

function touch() {
  const was = Date.now() - last;
  last = Date.now();
  if (was < IDLE_AFTER) return;
  for (const wake of wakers) wake();
}

function listen() {
  if (listening || typeof window === "undefined") return;
  listening = true;
  for (const type of ["pointerdown", "pointermove", "keydown", "wheel", "touchstart", "scroll"]) {
    window.addEventListener(type, touch, { passive: true, capture: true });
  }
  // Coming back to the tab or the window is being here too.
  window.addEventListener("focus", touch);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") touch();
  });
}

// How long since the screen was last touched.
export function idleFor() {
  listen();
  return Date.now() - last;
}

// Runs when someone touches the screen after it was left alone.
export function onWake(run: () => void) {
  listen();
  wakers.add(run);
  return () => {
    wakers.delete(run);
  };
}

// How long a screen waits between two looks at the server: its usual pace
// while someone is at it, every two minutes when left alone, and every
// fifteen minutes when left for long. (It catches up the moment it is
// touched again, so nobody at a screen ever sees it behind.)
export function paceNow(usual: number) {
  const idle = idleFor();
  if (idle >= LONG_IDLE) return Math.max(usual, 15 * 60_000);
  if (idle >= IDLE_AFTER) return Math.max(usual, 2 * 60_000);
  return usual;
}
