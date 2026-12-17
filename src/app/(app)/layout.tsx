import { and, eq, inArray, isNotNull, isNull, lte, sql } from "drizzle-orm";
import { Banknote, Bell, Bike, ChevronDown, PackageX, Settings, Truck, TriangleAlert, UserCog } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { Suspense } from "react";
import { SignOut } from "@/components/sign-out";
import { Logo } from "@/components/logo";
import { Menu } from "@/components/menu";
import { Online } from "@/components/online";
import { Crumbs, Nav } from "@/components/nav";
import { SearchBox } from "@/components/search-box";
import { Shell } from "@/components/shell";
import { roleName } from "@/lib/roles";
import { db } from "@/db";
import { orders, products, riderHandovers, variants } from "@/db/schema";
import { requireDesk } from "@/lib/auth";
import { manages } from "@/lib/roles";
import { getSettings } from "@/lib/settings";
import { myActions } from "@/lib/my-actions";
import { waitingForStock } from "@/lib/shelf";
import { MyActionsMenu } from "./my-actions";

export default function AppLayout({ children }: LayoutProps<"/">) {
  return (
    <Shell
      sidebar={
        <>
          <Link href="/" className="mb-5 flex items-center gap-2.5 px-2">
            <Logo className="h-8 w-auto shrink-0 text-[#0e2e2b]" />
            <span className="truncate text-base font-extrabold tracking-tight">
              <Suspense fallback="ERP">
                <BusinessName />
              </Suspense>
            </span>
          </Link>
          <Suspense>
            <RoleNav />
          </Suspense>
          {/* Shows which version of the app is live, to make support easier. */}
          <p className="mt-auto px-3 pt-3 text-[10px] text-stone-400">
            Version {process.env.VERCEL_GIT_COMMIT_SHA?.slice(0, 7) ?? "dev"}
          </p>
        </>
      }
      bar={
        <>
          <Suspense>
            <Crumbs />
          </Suspense>
          <div className="ml-auto flex min-w-0 items-center gap-1.5 max-sm:flex-1">
            <SearchBox />
            <Suspense>
              <WhoIsOnline />
            </Suspense>
            <Suspense>
              <MyActions />
            </Suspense>
            <Suspense fallback={<Bell className="m-1 size-5 text-stone-400" />}>
              <Alerts />
            </Suspense>
            <Suspense>
              <UserMenu />
            </Suspense>
          </div>
        </>
      }
    >
      {children}
    </Shell>
  );
}

// The menu, with the Staff entry for an Owner or the System Admin. The
// Logistics Manager gets only what is theirs.
async function RoleNav() {
  const user = await requireDesk();
  return <Nav manager={manages(user.role)} logistics={user.role === "logistics"} />;
}

async function BusinessName() {
  await requireDesk();
  return (await getSettings())?.businessName ?? "ERP";
}

// The bell: things that need someone's attention right now.
async function Alerts() {
  const user = await requireDesk();
  const logistics = user.role === "logistics";
  const [[stock], [shipping], short, [failed], [cash]] = await Promise.all([
    db
      .select({ low: sql<number>`count(*)::int` })
      .from(variants)
      .innerJoin(products, eq(products.id, variants.productId))
      .where(and(eq(products.archived, false), lte(variants.stock, variants.lowStockAt))),
    db
      .select({ waiting: sql<number>`count(*)::int` })
      .from(orders)
      .where(inArray(orders.status, ["new", "confirmed", "packed"])),
    // Orders taken for pieces that are not in stock.
    waitingForStock(),
    // Orders a rider could not deliver: the office decides what happens.
    db
      .select({ count: sql<number>`count(*)::int` })
      .from(orders)
      .where(and(isNotNull(orders.riderId), eq(orders.status, "shipped"), isNotNull(orders.riderFailedAt))),
    // Cash a rider says they gave: to the one who took it (an Owner and the
    // System Admin see all of it).
    db
      .select({ count: sql<number>`count(*)::int` })
      .from(riderHandovers)
      .where(
        and(
          isNull(riderHandovers.confirmedAt),
          manages(user.role) ? undefined : eq(riderHandovers.toUserId, user.id),
        ),
      ),
  ]);
  const items = [
    {
      count: shipping.waiting,
      href: logistics ? "/orders?view=board" : "/orders?status=open",
      icon: Truck,
      text: shipping.waiting === 1 ? "order to send out" : "orders to send out",
    },
    {
      // (Stock is not the Logistics Manager's.)
      count: logistics ? 0 : short.size,
      href: "/orders?status=nostock",
      icon: PackageX,
      text: short.size === 1 ? "order waiting for stock" : "orders waiting for stock",
    },
    {
      count: logistics ? 0 : stock.low,
      href: "/inventory?view=low",
      icon: TriangleAlert,
      text: stock.low === 1 ? "item low or out of stock" : "items low or out of stock",
    },
    {
      count: failed.count,
      href: "/riders",
      icon: Bike,
      text: failed.count === 1 ? "order a rider could not deliver" : "orders a rider could not deliver",
    },
    {
      count: cash.count,
      href: "/riders",
      icon: Banknote,
      text: cash.count === 1 ? "rider cash handover to confirm" : "rider cash handovers to confirm",
    },
  ].filter((item) => item.count > 0);

  return (
    <Menu
      label="Alerts"
      button={
        <span className="relative block">
          <Bell className="size-5 text-stone-700" strokeWidth={1.9} />
          {items.length > 0 && (
            <span
              data-alert-dot
              className="absolute -top-0.5 -right-0.5 size-2 rounded-full bg-brand ring-2 ring-white"
            />
          )}
        </span>
      }
    >
      <p className="border-b border-stone-200 px-3 py-2 text-xs font-bold">Needs attention</p>
      {items.length === 0 && (
        <p className="px-3 py-3 text-sm text-stone-500">Nothing right now.</p>
      )}
      {items.map((item) => (
        <Link
          key={item.text}
          href={item.href}
          className="flex items-center gap-2.5 px-3 py-2.5 text-sm hover:bg-stone-50"
        >
          <item.icon className="size-4 shrink-0 text-brand" />
          <span>
            <b className="tabular-nums">{item.count}</b> {item.text}
          </span>
        </Link>
      ))}
    </Menu>
  );
}

// "My Actions": what is waiting on the one signed in.
async function MyActions() {
  const user = await requireDesk();
  return <MyActionsMenu actions={await myActions(user)} />;
}

// Every screen says "still here" now and then; Owners and the System Admin
// are also shown who is online.
async function WhoIsOnline() {
  const user = await requireDesk();
  return <Online show={manages(user.role)} />;
}

// Who is signed in, with their links.
async function UserMenu() {
  const user = await requireDesk();
  const initials = user.name
    .split(/\s+/)
    .slice(0, 2)
    .map((word) => word[0]?.toUpperCase() ?? "")
    .join("");
  const item = "flex w-full items-center gap-2.5 px-3 py-2.5 text-sm hover:bg-stone-50";
  return (
    <>
    {/* Tells the page frame who is here: the Logistics Manager has no
        search and fewer tabs on a phone (see globals.css). */}
    <span hidden data-desk={user.role} />
    <Menu
      label="Your account"
      button={
        <span className="flex items-center gap-2.5 px-1">
          <span className="flex size-8 items-center justify-center rounded-full bg-brand-100 text-xs font-bold text-brand">
            {initials}
          </span>
          <span className="text-left leading-tight max-sm:hidden">
            <span className="block text-sm font-bold">{user.name}</span>
            <span data-role className="block text-[11px] text-stone-500">
              {roleName(user.role, user.support)}
            </span>
          </span>
          <ChevronDown className="size-4 text-stone-500 max-sm:hidden" />
        </span>
      }
    >
      <p className="border-b border-stone-200 px-3 py-2 text-xs text-stone-500">
        {user.email}
        <span className="block font-semibold text-stone-700">{roleName(user.role, user.support)}</span>
      </p>
      {user.role !== "logistics" && (
        <Link href="/settings" className={item}>
          <Settings className="size-4 text-stone-500" /> Settings
        </Link>
      )}
      {manages(user.role) && (
        <Link href="/staff" className={item}>
          <UserCog className="size-4 text-stone-500" /> Staff
        </Link>
      )}
      <div className="border-t border-stone-200">
        <SignOut className={item + " w-full cursor-pointer disabled:opacity-50"} />
      </div>
    </Menu>
    </>
  );
}
