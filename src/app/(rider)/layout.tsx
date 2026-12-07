import { AskHost } from "@/components/ask";

// The frame of the rider's own screen: one narrow column made for a phone,
// with none of the office's menu, search or alerts around it.
export default function RiderLayout({ children }: LayoutProps<"/">) {
  return (
    <div className="min-h-dvh bg-stone-100">
      {/* Room on the left for the strip of orders, when there is one. */}
      <div className="mx-auto min-h-dvh max-w-xl px-3 pt-[max(0.75rem,env(safe-area-inset-top))] pb-[max(2rem,env(safe-area-inset-bottom))] has-[[data-rider-rail]]:pl-[62px]">
        {children}
      </div>
      <AskHost />
    </div>
  );
}
