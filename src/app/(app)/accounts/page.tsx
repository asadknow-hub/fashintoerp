import { redirect } from "next/navigation";
import { requireOwner } from "@/lib/auth";

// Accounts opens on Transactions. (What the orders brought in, and who
// delivered them, is in the one report: /reports.) Old addresses of the
// list of payments keep what they asked for.
export default async function AccountsPage({ searchParams }: PageProps<"/accounts">) {
  const [, params] = await Promise.all([requireOwner(), searchParams]);
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (typeof value === "string") query.set(key, value);
  }
  const text = query.toString();
  redirect("/accounts/transactions" + (text ? `?${text}` : ""));
}
