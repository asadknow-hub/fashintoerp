"use server";

import { pagesChanged } from "@/lib/changed";
import { requireDesk } from "@/lib/auth";

// Called once an upload has brought the orders up to date: every page the
// browser was holding is put together again.
export async function ordersBroughtUpToDate() {
  await requireDesk();
  pagesChanged();
}
