"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";

// A link whose page is fetched in full the moment the mouse (or a finger)
// reaches it, or the table row it sits in. By the time it is clicked the
// page is usually already here, so it opens at once.
//
// Nothing is fetched for links nobody points at, so a screen full of links
// costs the server nothing. The one exception is a link in a table row: the
// frame of the page such rows open is fetched once for the whole table, so
// that pointing at any row then needs a single trip to the server.

// In a table the mouse has to rest on a row this long, so sweeping down a
// list fetches nothing. Anywhere else the fetch starts at once.
const DWELL = 40;
// Tells the bar at the top of the screen that a page is on its way.
export const NAV_STARTED = "fashinto:nav";

// A phone has no mouse to point with, so nothing can be fetched "while the
// mouse is on its way". Two things stand in for it there:
//   - a page is fetched the moment a finger touches its link, a little
//     before the tap is over;
//   - the first link to each kind of page (an order, a product, the
//     customers list…) that comes on screen is fetched whole, once. That
//     brings the code of that kind of page onto the phone, so opening one
//     later takes a single trip to the server instead of two.
const warmed = new Set<string>();
const kindOf = (href: unknown) =>
  typeof href === "string" && href.startsWith("/")
    ? href.split(/[?#]/)[0].replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, "[id]")
    : null;
// How long a link fetched this way keeps asking for the latest copy.
const HOLD = 8_000;

export function IntentLink({
  eager = false,
  onClick,
  ...props
}: Omit<React.ComponentProps<typeof Link>, "prefetch"> & {
  // Fetch the page as soon as the link is on the screen, without waiting
  // for the mouse: for the few pages everyone goes to all day.
  eager?: boolean;
}) {
  const ref = useRef<HTMLAnchorElement>(null);
  const [pointed, setPointed] = useState(false);
  const [inTable, setInTable] = useState(false);
  useEffect(() => {
    if (eager) return;
    const link = ref.current;
    if (!link) return;
    const row = link.closest("tbody tr");
    const area = row ?? link;
    if (window.matchMedia("(hover: none)").matches) {
      let letGo = 0;
      const fetchNow = () => {
        setPointed(true);
        window.clearTimeout(letGo);
        letGo = window.setTimeout(() => setPointed(false), HOLD);
      };
      link.addEventListener("touchstart", fetchNow, { passive: true });
      const kind = kindOf(link.getAttribute("href"));
      let watch: IntersectionObserver | null = null;
      if (kind && !warmed.has(kind)) {
        watch = new IntersectionObserver((seen) => {
          if (!seen.some((one) => one.isIntersecting) || warmed.has(kind)) return;
          warmed.add(kind);
          watch?.disconnect();
          fetchNow();
        });
        watch.observe(link);
      }
      return () => {
        window.clearTimeout(letGo);
        watch?.disconnect();
        link.removeEventListener("touchstart", fetchNow);
        setPointed(false);
      };
    }
    setInTable(!!row);
    let timer = 0;
    const rest = () => {
      window.clearTimeout(timer);
      if (row) timer = window.setTimeout(() => setPointed(true), DWELL);
      else setPointed(true);
    };
    const gone = () => {
      window.clearTimeout(timer);
      setPointed(false);
    };
    area.addEventListener("mouseenter", rest);
    area.addEventListener("mouseleave", gone);
    return () => {
      window.clearTimeout(timer);
      area.removeEventListener("mouseenter", rest);
      area.removeEventListener("mouseleave", gone);
      // (The page was put away with the mouse still on the link.)
      setPointed(false);
    };
  }, [eager]);
  return (
    <Link
      {...props}
      ref={ref}
      prefetch={eager || pointed ? true : inTable ? "auto" : false}
      onClick={(event) => {
        onClick?.(event);
        if (
          !event.defaultPrevented &&
          event.button === 0 &&
          !(event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) &&
          !props.target
        ) {
          // (Not for the page that is already open: nothing is on its way.)
          const to = new URL(event.currentTarget.href, window.location.href);
          if (to.pathname + to.search !== window.location.pathname + window.location.search) {
            window.dispatchEvent(new Event(NAV_STARTED));
          }
        }
      }}
    />
  );
}
