"use client";

import { useSyncExternalStore } from "react";

// "Select Orders for AWB" on the Order Board: while it is on, the pictures on
// the board's rows turn into tick boxes, and the ticked orders' airway bills
// are printed from there. The switch is beside Create AWB and the ticks are on
// the board, so both read it here. The board's other tools read the ticks
// here too.
// 0 while it is off; otherwise which time it is on (so the ticks of an
// earlier time are not there again).
let round = 0;
let rounds = 0;
const listeners = new Set<() => void>();

export function setAwbSelect(on: boolean) {
  if (on === round > 0) return;
  round = on ? ++rounds : 0;
  for (const tell of listeners) tell();
}

// Which time it is on now (0 while it is off).
export const awbRound = () => round;

// The orders ticked on the board right now, as the board has them (none
// while selecting is off). The board's other tools open with these: Export
// for AWB and the Map start with them ticked, and a list's "What can be
// packed" is about them.
let picked: readonly string[] = [];
export const setAwbPicked = (ids: readonly string[]) => {
  picked = ids;
};
export const awbPicked = (): readonly string[] => (round > 0 ? picked : []);

const listen = (tell: () => void) => {
  listeners.add(tell);
  return () => {
    listeners.delete(tell);
  };
};

export const useAwbSelect = () =>
  useSyncExternalStore(
    listen,
    () => round,
    () => 0,
  );
