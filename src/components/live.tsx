"use client";

import { useRouter } from "next/navigation";
import { startTransition, useEffect } from "react";

// Keeps a screen up to date by itself. Every few seconds it asks for the
// "pulse" of what the screen shows (a few bytes: see lib/pulse); the moment
// that differs from the pulse the screen was built with, the screen is
// fetched again behind the scenes and swapped in. Nothing is fetched while
// nothing changed, and nothing at all while the tab is not looked at.
//
// "stamp" is the pulse the page was built with.
export function Live({
  of,
  stamp,
  every = 5000,
}: {
  of: "rider" | "riders" | "riders-map" | "board";
  stamp: string;
  every?: number;
}) {
  const router = useRouter();
  useEffect(() => {
    let stopped = false;
    let asking = false;
    // The pulse a refresh was last asked for: not asked twice for the same.
    let asked = "";
    let askedAt = 0;
    const look = async () => {
      if (stopped || asking || document.visibilityState !== "visible" || !navigator.onLine) return;
      asking = true;
      try {
        const response = await fetch(`/api/pulse?of=${of}`, { method: "POST", cache: "no-store" });
        if (stopped) return;
        // Signed out meanwhile (or the account was switched off): the
        // screen itself says so.
        if (response.status === 401) {
          if (asked !== "401") {
            asked = "401";
            startTransition(() => router.refresh());
          }
          return;
        }
        if (!response.ok) return;
        const now = ((await response.json()) as { stamp: string }).stamp;
        if (stopped || now === stamp) return;
        // (A screen that did not change after being fetched again is left
        // alone for a while: the two can disagree for a moment.)
        if (now === asked && Date.now() - askedAt < 30_000) return;
        // A pop-up is open: the screen under it waits until it is closed.
        const popUps = document.querySelectorAll("[data-modal], [data-ask]");
        if ([...popUps].some((popUp) => popUp.getClientRects().length > 0)) return;
        // A tap of one's own is still being saved: its answer brings the
        // latest with it.
        if (document.querySelector("[data-saving]")) return;
        asked = now;
        askedAt = Date.now();
        startTransition(() => router.refresh());
      } catch {
        // No signal for a moment: the next round catches up.
      } finally {
        asking = false;
      }
    };
    const timer = window.setInterval(look, every);
    const back = () => void look();
    document.addEventListener("visibilitychange", back);
    window.addEventListener("focus", back);
    window.addEventListener("online", back);
    return () => {
      stopped = true;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", back);
      window.removeEventListener("focus", back);
      window.removeEventListener("online", back);
    };
  }, [of, stamp, every, router]);
  return null;
}
