import { redirect } from "next/navigation";

// "P&L" became Payouts: profit is worked out each time money has come in.
// Old links land there.
export default async function ProfitAndLossPage({ searchParams }: PageProps<"/accounts/pnl">) {
  await searchParams;
  redirect("/accounts/payouts");
}
