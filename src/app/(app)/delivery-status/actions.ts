"use server";

import { pagesChanged } from "@/lib/changed";
import { requireDesk } from "@/lib/auth";
import { isUuid } from "@/lib/format";
import { type HolderKind, type HolderOrder, HOLDER_LIMIT, holderKinds, holderOrders } from "@/lib/holder-orders";
import { realDay } from "@/lib/salary";
import { getPrefs } from "@/lib/settings";

// Called once an upload has brought the orders up to date: every page the
// browser was holding is put together again.
export async function ordersBroughtUpToDate() {
  await requireDesk();
  pagesChanged();
}

// The orders behind a number of the table "By delivery company and rider",
// for the pop-up that lists them (and copies them, to send on).
export async function ordersOfHolder(input: {
  who: string;
  kind: HolderKind;
  since: string;
  until: string;
}): Promise<{ orders: HolderOrder[]; cut: boolean } | { error: string }> {
  await requireDesk();
  const who = String(input?.who ?? "");
  const known =
    who === "*" || who === "-" || (/^[cr]:/.test(who) && isUuid(who.slice(2))) || (who.startsWith("n:") && who.length <= 202);
  if (!known || !holderKinds.includes(input?.kind)) return { error: "Open the list again." };
  const since = realDay(String(input.since ?? "")) ? String(input.since) : "";
  const until = realDay(String(input.until ?? "")) ? String(input.until) : "";
  const { timezone } = await getPrefs();
  const found = await holderOrders({ who, kind: input.kind, since, until, timezone });
  return { orders: found.slice(0, HOLDER_LIMIT), cut: found.length > HOLDER_LIMIT };
}
