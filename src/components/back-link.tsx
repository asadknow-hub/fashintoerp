"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { screenBefore } from "@/lib/came-from";
import { IntentLink as Link, NAV_STARTED } from "./intent-link";

// The link behind every back button. A plain click goes to the screen the
// person came from (see came-from.ts); when there is none, or it is opened
// in a new tab, it is an ordinary link to the screen it names.
export function BackLink({
  href,
  label,
  className,
  children,
}: {
  href: string;
  // "Back to products": where it goes when there is no screen before this one.
  label: string;
  className?: string;
  children: React.ReactNode;
}) {
  const router = useRouter();
  const [title, setTitle] = useState(label);
  return (
    <Link
      href={href}
      aria-label={label}
      title={title}
      data-back
      className={className}
      onPointerEnter={() => setTitle(screenBefore() ? "Back to where you were" : label)}
      onClick={(event) => {
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
        const before = screenBefore();
        if (!before) return;
        event.preventDefault();
        window.dispatchEvent(new Event(NAV_STARTED));
        before.go(router);
      }}
    >
      {children}
    </Link>
  );
}
