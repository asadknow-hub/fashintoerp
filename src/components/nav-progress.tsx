"use client";

import { usePathname, useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { NAV_STARTED } from "./intent-link";

// A thin moving line under the top bar while a page is on its way. Most
// pages open at once and never show it; it only appears when the wait is
// long enough to notice.
export function NavProgress() {
  const here = usePathname() + "?" + useSearchParams().toString();
  // The address a click left from; the line shows until the address changes.
  const [from, setFrom] = useState<string | null>(null);
  useEffect(() => {
    let wait = 0;
    let stop = 0;
    const started = () => {
      window.clearTimeout(wait);
      window.clearTimeout(stop);
      const at = location.pathname + "?" + new URLSearchParams(location.search).toString();
      wait = window.setTimeout(() => setFrom(at), 150);
      stop = window.setTimeout(() => setFrom(null), 8000);
    };
    window.addEventListener(NAV_STARTED, started);
    return () => {
      window.clearTimeout(wait);
      window.clearTimeout(stop);
      window.removeEventListener(NAV_STARTED, started);
    };
  }, []);
  // Arrived: the line goes, and stays gone if this address is come back to.
  if (from !== null && from !== here) setFrom(null);
  if (from !== here) return null;
  return (
    <span
      data-nav-progress
      aria-hidden
      className="pointer-events-none fixed inset-x-0 top-0 z-[80] h-0.5 overflow-hidden"
    >
      <span className="block h-full w-1/3 animate-[nav-slide_0.9s_ease-in-out_infinite] rounded-full bg-brand" />
    </span>
  );
}
