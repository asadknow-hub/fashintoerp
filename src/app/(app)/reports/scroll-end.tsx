"use client";

import { useEffect, useRef } from "react";

// A strip that is wider than the screen and starts at its far end: the
// latest days of a chart are the ones on show, the earlier ones a swipe away.
export function ScrollEnd({ children, className }: { children: React.ReactNode; className?: string }) {
  const strip = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (strip.current) strip.current.scrollLeft = strip.current.scrollWidth;
  }, []);
  return (
    <div ref={strip} className={className}>
      {children}
    </div>
  );
}
