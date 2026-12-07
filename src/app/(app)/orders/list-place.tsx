"use client";

import { IntentLink as Link, NAV_STARTED } from "@/components/intent-link";
import { screenBefore } from "@/lib/came-from";
import { useRouter } from "next/navigation";
import { useEffect, useSyncExternalStore } from "react";

// The orders list is remembered the way it was last looked at (its filter,
// sorting, search, page and how far down it was scrolled), so that coming
// back from an order lands on the same list, at the same spot. It lives
// with the browser tab; the menu's "All Orders" still starts afresh.
const PLACE = "fashinto:orders-list";
const SCROLL = "fashinto:orders-scroll";
const RETURN = "fashinto:orders-return";

const read = (key: string) => {
  try {
    return sessionStorage.getItem(key);
  } catch {
    return null;
  }
};
const write = (key: string, value: string | null) => {
  try {
    if (value === null) sessionStorage.removeItem(key);
    else sessionStorage.setItem(key, value);
  } catch {}
};

// The list as it was last seen: "/orders?status=open&sort=cod&dir=desc".
export function lastOrdersList() {
  const saved = read(PLACE);
  return saved && (saved === "/orders" || saved.startsWith("/orders?")) ? saved : "/orders";
}

// Goes back to that list, and to the same spot on it.
export function returnToOrders(router: ReturnType<typeof useRouter>) {
  write(RETURN, "1");
  window.dispatchEvent(new Event(NAV_STARTED));
  router.push(lastOrdersList(), { scroll: false });
}

// On the list itself: notes its address and how far down it is scrolled,
// and puts the scroll back when it is returned to from an order.
export function RememberList({ href }: { href: string }) {
  useEffect(() => {
    const returning = read(RETURN) === "1";
    write(RETURN, null);
    let spot: { href?: string; y?: number } = {};
    try {
      spot = JSON.parse(read(SCROLL) ?? "{}") as typeof spot;
    } catch {}
    write(PLACE, href);
    let frame = 0;
    if (returning) {
      const y = spot.href === href && typeof spot.y === "number" ? spot.y : 0;
      frame = requestAnimationFrame(() => window.scrollTo(0, y));
    }
    let waiting = 0;
    const note = () => {
      if (waiting) return;
      waiting = window.setTimeout(() => {
        waiting = 0;
        write(SCROLL, JSON.stringify({ href, y: Math.round(window.scrollY) }));
      }, 120);
    };
    window.addEventListener("scroll", note, { passive: true });
    return () => {
      window.removeEventListener("scroll", note);
      cancelAnimationFrame(frame);
      window.clearTimeout(waiting);
    };
  }, [href]);
  return null;
}

const never = () => () => {};

// A link back to the orders list as it was left. A plain click goes there;
// opening it in a new tab works like any other link.
//
// "back": it is the back button of a screen. It then goes to the screen
// the person came from (a product, the board, a rider's report…), and to
// the orders list only when there is none.
export function BackToOrders({
  className,
  children,
  back = false,
  ...rest
}: Omit<React.ComponentProps<typeof Link>, "href"> & { back?: boolean }) {
  const router = useRouter();
  const href = useSyncExternalStore(never, lastOrdersList, () => "/orders");
  return (
    <Link
      {...rest}
      href={href}
      scroll={false}
      className={className}
      onClick={(event) => {
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
        event.preventDefault();
        const before = back ? screenBefore() : null;
        if (!before) return returnToOrders(router);
        // (Back on the list: at the spot it was left.)
        const list = before.path === "/orders";
        if (list) write(RETURN, "1");
        window.dispatchEvent(new Event(NAV_STARTED));
        before.go(router, list ? { scroll: false } : undefined);
      }}
    >
      {children}
    </Link>
  );
}
