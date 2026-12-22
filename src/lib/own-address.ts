import "server-only";
import { headers } from "next/headers";

// This system's own address as the browser knows it, for what Shopify has to
// find here (its order news, the pictures of the prints). Null when it was
// not opened at its https address. (On this computer, http is fine.)
export async function ownAddress(): Promise<string | null> {
  const head = await headers();
  const host = head.get("x-forwarded-host") ?? head.get("host") ?? "";
  const proto = head.get("x-forwarded-proto") ?? "https";
  const local = /^(localhost|127\.0\.0\.1)(:\d+)?$/.test(host);
  if (!host || (proto !== "https" && !local)) return null;
  return `${local ? proto : "https"}://${host}`;
}
