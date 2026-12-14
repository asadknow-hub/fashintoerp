"use client";

import { useRouter } from "next/navigation";
import { startTransition, useEffect } from "react";
import { IDLE_AFTER, idleFor, onWake } from "@/components/idle";

// Pages open at once from what the browser already holds (a page seen a
// moment ago, or fetched while the mouse was still on its link). This makes
// sure that is never left stale: whenever a page is shown with figures older
// than a few seconds, the latest are fetched quietly behind it and swapped in.
// The same when someone comes back to the tab after a while.
//
// "at" is the server's clock when the page was put together. The two clocks
// may disagree, so the difference is learned: the smallest gap ever seen
// between them is the clocks' own (plus the journey), the rest is age.

// A page shown with data older than this is refreshed behind the scenes.
// (Only what other people changed can be missing from a held page: saving
// anything yourself throws every held page away at once.)
const OLD = 20_000;
// Coming back to the tab after a while: the same.
const OLD_ON_RETURN = 30_000;
// A page left open on the screen (the Order Board on a packing desk): what
// other people did shows up by itself, about every two minutes. (The
// screens that have to follow within seconds, like the Order Board, ask
// for their "pulse" besides: see <Live>.)
const OLD_ON_SCREEN = 2 * 60_000;
// The same page with nobody at it (not touched for a couple of minutes):
// every ten minutes is enough, and it catches up the moment it is touched.
const OLD_LEFT_ALONE = 10 * 60_000;
const LOOK_EVERY = 30_000;
// Never more often than this.
const PAUSE = 1_500;

let ahead = Infinity;
let lastRefresh = 0;
// The address a refresh was asked for: what arrives there next is fresh by
// definition, and is remembered as such with this browser's own clock, so
// its age needs no guessing (and a refresh can never chase its own tail).
let expecting: string | null = null;
const fresh = new Map<number, number>();

const here = () => location.pathname + location.search;

function ageOf(at: number) {
  const gap = Date.now() - at;
  if (gap < ahead) ahead = gap;
  return gap - ahead;
}

export function Fresh({ at }: { at: number }) {
  const router = useRouter();
  useEffect(() => {
    if (expecting === here() && Date.now() - lastRefresh < 15_000 && !fresh.has(at)) {
      expecting = null;
      if (fresh.size > 200) fresh.clear();
      fresh.set(at, Date.now());
      ageOf(at);
    }
    const check = (limit: number) => {
      if (document.visibilityState !== "visible") return;
      const fetched = fresh.get(at);
      const age = fetched === undefined ? ageOf(at) : Date.now() - fetched;
      if (age < limit || Date.now() - lastRefresh < PAUSE) return;
      // A pop-up is open: leave the page under it alone until it is closed.
      // (What is typed on a page is kept through a refresh either way.)
      // (One left open on a page that is hidden now does not count.)
      const popUps = document.querySelectorAll("[data-modal], [data-ask]");
      if ([...popUps].some((popUp) => popUp.getClientRects().length > 0)) return;
      lastRefresh = Date.now();
      expecting = here();
      startTransition(() => router.refresh());
    };
    check(OLD);
    const back = () => check(OLD_ON_RETURN);
    const awake = onWake(back);
    document.addEventListener("visibilitychange", back);
    window.addEventListener("focus", back);
    // (Not under someone's fingers: a box being typed in is left alone.)
    const timer = window.setInterval(() => {
      const busy = document.activeElement;
      if (busy instanceof HTMLElement && busy.matches("input, textarea, select, [contenteditable]")) return;
      check(idleFor() >= IDLE_AFTER ? OLD_LEFT_ALONE : OLD_ON_SCREEN);
    }, LOOK_EVERY);
    return () => {
      window.clearInterval(timer);
      awake();
      document.removeEventListener("visibilitychange", back);
      window.removeEventListener("focus", back);
    };
  }, [at, router]);
  return null;
}
