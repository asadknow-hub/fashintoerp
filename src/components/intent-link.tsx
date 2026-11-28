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
    const row = link?.closest("tbody tr");
    const area = row ?? link;
    if (!area) return;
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
          window.dispatchEvent(new Event(NAV_STARTED));
        }
      }}
    />
  );
}
