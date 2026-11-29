"use client";

import { House, Menu as MenuIcon, Package, Plus, ShoppingCart } from "lucide-react";
import { usePathname } from "next/navigation";
import { Suspense, useEffect, useState, useSyncExternalStore } from "react";
import { AskHost } from "./ask";
import { IntentLink } from "./intent-link";

const KEY = "fashinto:menu-hidden";
const CHANGED = "fashinto:menu";

function subscribe(listener: () => void) {
  window.addEventListener(CHANGED, listener);
  window.addEventListener("storage", listener);
  return () => {
    window.removeEventListener(CHANGED, listener);
    window.removeEventListener("storage", listener);
  };
}

function readHidden() {
  try {
    return localStorage.getItem(KEY) === "1";
  } catch {
    return false;
  }
}

// The frame around every page: the menu on the left and the bar on top.
// The ☰ button hides the menu on a computer (and remembers that), and
// slides it in over the page on a phone.
export function Shell({
  sidebar,
  bar,
  children,
}: {
  sidebar: React.ReactNode;
  bar: React.ReactNode;
  children: React.ReactNode;
}) {
  const hidden = useSyncExternalStore(subscribe, readHidden, () => false);
  const [drawer, setDrawer] = useState(false);

  const toggle = () => {
    if (window.matchMedia("(min-width: 768px)").matches) {
      try {
        localStorage.setItem(KEY, hidden ? "0" : "1");
      } catch {}
      window.dispatchEvent(new Event(CHANGED));
    } else {
      setDrawer((open) => !open);
    }
  };

  return (
    <div className="min-h-screen md:flex">
      {drawer && (
        <button
          type="button"
          aria-label="Close menu"
          onClick={() => setDrawer(false)}
          className="fixed inset-0 z-30 bg-stone-900/40 md:hidden"
        />
      )}
      <aside
        data-sidebar
        // Picking a page closes the phone menu.
        onClick={(event) => {
          if ((event.target as HTMLElement).closest("a")) setDrawer(false);
        }}
        className={
          "fixed inset-y-0 left-0 z-40 flex w-60 flex-col border-r border-stone-200 bg-stone-100 px-3 py-4 transition-transform max-md:w-72 max-md:max-w-[85vw] max-md:pt-[calc(1rem+env(safe-area-inset-top))] max-md:pb-[calc(1rem+env(safe-area-inset-bottom))] md:sticky md:top-0 md:z-20 md:h-screen md:w-52 md:shrink-0 md:translate-x-0 md:self-start md:bg-stone-100/70 " +
          (drawer ? "translate-x-0 shadow-xl" : "-translate-x-full") +
          (hidden ? " md:hidden" : "")
        }
      >
        {sidebar}
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-10 flex h-14 items-center gap-2 border-b border-stone-200 bg-white/85 px-3 backdrop-blur max-md:h-[calc(3.5rem+env(safe-area-inset-top))] max-md:pt-[env(safe-area-inset-top)] max-md:pr-[max(0.75rem,env(safe-area-inset-right))] max-md:pl-[max(0.75rem,env(safe-area-inset-left))] md:gap-3 md:px-5">
          <button
            type="button"
            aria-label="Menu"
            onClick={toggle}
            // On a phone the menu opens from "More" in the bottom bar.
            className="-ml-1 cursor-pointer rounded-lg p-1.5 text-stone-700 hover:bg-stone-100 max-md:hidden"
          >
            <MenuIcon className="size-5" strokeWidth={1.9} />
          </button>
          {bar}
        </header>
        <main className="min-w-0 flex-1 px-3 py-4 max-md:pb-[calc(5.5rem+env(safe-area-inset-bottom))] md:px-5">
          {children}
        </main>
      </div>
      {/* Which tab is lit depends on the address, which is only known in the
          browser: until then the bar shows with none lit. */}
      <Suspense fallback={<PhoneTabsBar at="" more={drawer} onMore={() => setDrawer((open) => !open)} />}>
        <PhoneTabs more={drawer} onMore={() => setDrawer((open) => !open)} />
      </Suspense>
      <AskHost />
    </div>
  );
}

// On a phone: the bar along the bottom, as in any app. The places used all
// day are one thumb-tap away, Create Order in the middle; "More" slides the
// whole menu in. It does not exist on a laptop.
function PhoneTabs({ more, onMore }: { more: boolean; onMore: () => void }) {
  const pathname = usePathname();
  const at =
    pathname === "/"
      ? "home"
      : pathname === "/orders/new"
        ? "new"
        : pathname.startsWith("/orders")
          ? "orders"
          : pathname.startsWith("/products") || pathname.startsWith("/inventory")
            ? "products"
            : "";
  // The tab that was tapped lights up at once, before its page is here.
  const [going, setGoing] = useState<{ to: string; from: string } | null>(null);
  // Once the page has changed the tap is over, and the bar follows the page
  // again (also when it is come back to later).
  if (going && going.from !== pathname) setGoing(null);
  // A tap that led nowhere (the page did not come) is forgotten too.
  useEffect(() => {
    if (!going) return;
    const timer = window.setTimeout(() => setGoing(null), 8_000);
    return () => window.clearTimeout(timer);
  }, [going]);
  const lit = going && going.from === pathname ? going.to : at;
  return (
    <PhoneTabsBar
      at={lit}
      more={more}
      onMore={onMore}
      onTap={(to) => setGoing({ to, from: pathname })}
    />
  );
}

function PhoneTabsBar({
  at,
  more,
  onMore,
  onTap,
}: {
  at: string;
  more: boolean;
  onMore: () => void;
  onTap?: (tab: string) => void;
}) {
  const tab = (on: boolean) =>
    "flex min-w-0 flex-1 flex-col items-center justify-center gap-0.5 rounded-xl py-1.5 text-[11px] font-semibold " +
    (on ? "text-brand" : "text-stone-500");
  return (
    <nav
      data-phone-tabs
      aria-label="Main"
      className="fixed inset-x-0 bottom-0 z-30 flex items-stretch gap-1 border-t border-stone-200 bg-white/95 px-2 pt-1 pb-[max(0.35rem,env(safe-area-inset-bottom))] backdrop-blur md:hidden"
    >
      <IntentLink
        href="/"
        eager
        onClick={() => onTap?.("home")}
        aria-current={at === "home" && !more ? "page" : undefined}
        className={tab(at === "home" && !more)}
      >
        <House className="size-6" strokeWidth={at === "home" && !more ? 2.3 : 1.9} />
        Home
      </IntentLink>
      <IntentLink
        href="/orders"
        eager
        onClick={() => onTap?.("orders")}
        aria-current={at === "orders" && !more ? "page" : undefined}
        className={tab(at === "orders" && !more)}
      >
        <ShoppingCart className="size-6" strokeWidth={at === "orders" && !more ? 2.3 : 1.9} />
        Orders
      </IntentLink>
      <IntentLink
        href="/orders/new"
        eager
        aria-label="Create Order"
        onClick={() => onTap?.("new")}
        aria-current={at === "new" ? "page" : undefined}
        className="flex flex-1 items-start justify-center"
      >
        <span
          className={
            "-mt-4 flex size-14 items-center justify-center rounded-full bg-brand text-white shadow-lg ring-4 ring-white " +
            (at === "new" ? "bg-brand-700" : "")
          }
        >
          <Plus className="size-7" strokeWidth={2.4} />
        </span>
      </IntentLink>
      <IntentLink
        href="/products"
        eager
        onClick={() => onTap?.("products")}
        aria-current={at === "products" && !more ? "page" : undefined}
        className={tab(at === "products" && !more)}
      >
        <Package className="size-6" strokeWidth={at === "products" && !more ? 2.3 : 1.9} />
        Products
      </IntentLink>
      <button type="button" onClick={onMore} aria-expanded={more} className={tab(more) + " cursor-pointer"}>
        <MenuIcon className="size-6" strokeWidth={more ? 2.3 : 1.9} />
        More
      </button>
    </nav>
  );
}
