"use client";

import { LocateFixed, LocateOff } from "lucide-react";
import { useEffect, useState, useSyncExternalStore } from "react";
import { kmBetween } from "@/lib/route";

// "Share my location": the rider's phone tells the office where it is, so
// the Riders page's map shows each rider. It is the rider's own switch, and
// it stays as they left it. The place is sent while this screen is open (a
// phone stops telling a web page where it is once the screen is locked or
// the page is closed); the office then sees the last place and its time.

const SHARE = "rider-share-place";
// When the phone's storage can't be used, the switch lasts while the screen
// is open.
let inMemory = false;
const watchers = new Set<() => void>();
const sharing = () => {
  try {
    return window.localStorage.getItem(SHARE) === "1";
  } catch {
    return inMemory;
  }
};
const setSharing = (on: boolean) => {
  inMemory = on;
  try {
    if (on) window.localStorage.setItem(SHARE, "1");
    else window.localStorage.removeItem(SHARE);
  } catch {
    // Kept in memory only.
  }
  watchers.forEach((tell) => tell());
};
const watch = (tell: () => void) => {
  watchers.add(tell);
  return () => {
    watchers.delete(tell);
  };
};

// The place is sent again after this long, or sooner once the rider moved.
// (The office's map looks every half a minute: sending more often than
// that is work for the server that nobody sees.)
const EVERY = 60_000;
const SOONER = 30_000;
const MOVED_KM = 0.1;

type Fix = "finding" | "on" | "blocked" | "lost";

export function RiderLocation() {
  const wanted = useSyncExternalStore(watch, sharing, () => false);
  const [fix, setFix] = useState<Fix>("finding");
  const [sent, setSent] = useState<string | null>(null);
  // Counts the taps on "Try again".
  const [tries, setTries] = useState(0);

  useEffect(() => {
    if (!wanted || !("geolocation" in navigator)) return;
    let stopped = false;
    let latest: { lat: number; lon: number; accuracy: number } | null = null;
    let told = { at: 0, lat: 0, lon: 0 };
    const tell = () => {
      if (stopped || !latest || document.visibilityState !== "visible") return;
      const now = Date.now();
      const moved = told.at > 0 && kmBetween(told, latest) > MOVED_KM;
      if (now - told.at < (moved ? SOONER : EVERY)) return;
      told = { at: now, lat: latest.lat, lon: latest.lon };
      fetch("/api/rider-place", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(latest),
        cache: "no-store",
        keepalive: true,
      })
        .then((response) => {
          if (stopped || !response.ok) return;
          setSent(new Date().toLocaleTimeString("en", { hour: "numeric", minute: "2-digit" }));
        })
        .catch(() => {
          // No signal for a moment: the next round sends it.
          told = { at: 0, lat: 0, lon: 0 };
        });
    };
    const watching = navigator.geolocation.watchPosition(
      (found) => {
        if (stopped) return;
        latest = { lat: found.coords.latitude, lon: found.coords.longitude, accuracy: found.coords.accuracy };
        setFix("on");
        tell();
      },
      (error) => {
        if (stopped) return;
        // 1: the rider (or the phone's settings) said no.
        setFix(error.code === 1 ? "blocked" : latest ? "on" : "lost");
      },
      { enableHighAccuracy: true, maximumAge: 20_000, timeout: 30_000 },
    );
    // A rider who stands still is told about all the same.
    const timer = window.setInterval(tell, 5_000);
    document.addEventListener("visibilitychange", tell);
    return () => {
      stopped = true;
      navigator.geolocation.clearWatch(watching);
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", tell);
    };
  }, [wanted, tries]);

  const turnOn = () => {
    if (!("geolocation" in navigator)) {
      setFix("lost");
      setSharing(true);
      return;
    }
    setFix("finding");
    setTries((n) => n + 1);
    setSharing(true);
  };
  const stop = () => {
    setSharing(false);
    setFix("finding");
    setSent(null);
    // The office no longer sees where the rider was.
    fetch("/api/rider-place", { method: "DELETE", cache: "no-store", keepalive: true }).catch(() => {});
  };

  if (!wanted) {
    return (
      <section
        data-rider-location="off"
        className="mt-3 flex items-center gap-3 rounded-2xl border border-stone-200 bg-white px-3.5 py-3 shadow-sm"
      >
        <LocateOff className="size-5 shrink-0 text-stone-500" />
        <p className="min-w-0 flex-1 text-sm leading-snug">
          <b className="block">Share my location</b>
          <span className="text-xs text-stone-600">The office sees where you are while this screen is open.</span>
        </p>
        <button
          type="button"
          data-location-on
          onClick={turnOn}
          className="h-10 shrink-0 cursor-pointer rounded-xl bg-[#0e2e2b] px-3.5 text-sm font-bold text-white active:opacity-90"
        >
          Turn on
        </button>
      </section>
    );
  }
  const trouble = fix === "blocked" || fix === "lost";
  return (
    <section
      data-rider-location={fix}
      className={
        "mt-3 rounded-2xl border px-3.5 py-3 shadow-sm " +
        (trouble ? "border-rose-200 bg-rose-50" : "border-emerald-200 bg-emerald-50")
      }
    >
      <div className="flex items-center gap-3">
        <LocateFixed className={"size-5 shrink-0 " + (trouble ? "text-rose-700" : "text-emerald-700")} />
        <p className="min-w-0 flex-1 text-sm leading-snug">
          <b className="block">
            {fix === "on"
              ? "Your location is shared with the office"
              : fix === "finding"
                ? "Finding where you are…"
                : fix === "blocked"
                  ? "Location is blocked for this site"
                  : "Your phone could not find where you are"}
          </b>
          <span className="text-xs text-stone-700" data-location-said>
            {fix === "on"
              ? sent
                ? `Last sent ${sent}. It is sent while this screen is open.`
                : "Sending it now…"
              : fix === "finding"
                ? "If your phone asks, tap Allow."
                : fix === "blocked"
                  ? "Open your phone's settings, allow Location for this site (and for the browser), then tap Try again."
                  : "Turn on Location (GPS) on your phone, then tap Try again."}
          </span>
        </p>
      </div>
      <div className="mt-2 flex justify-end gap-2">
        {trouble && (
          <button
            type="button"
            data-location-again
            onClick={turnOn}
            className="h-9 cursor-pointer rounded-xl bg-[#0e2e2b] px-3 text-sm font-bold text-white active:opacity-90"
          >
            Try again
          </button>
        )}
        <button
          type="button"
          data-location-off
          onClick={stop}
          className="h-9 cursor-pointer rounded-xl border border-stone-300 bg-white px-3 text-sm font-semibold text-stone-800 active:bg-stone-50"
        >
          Stop sharing
        </button>
      </div>
    </section>
  );
}
