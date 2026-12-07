import { ArrowLeft } from "lucide-react";
import { BackLink } from "./back-link";

// The one back button of the system: a small white tile with an arrow, at
// the left of the title of every screen that was opened from another one.
// It goes back to the screen the person came from; "href" is where it goes
// when there is none (the page was opened directly).
export const backButtonLook =
  "card flex size-10 shrink-0 items-center justify-center text-stone-700 hover:text-brand";

export function BackButton({
  href,
  label,
  className = "",
}: {
  href: string;
  // Where it goes, for screen readers and the tooltip: "Back to products".
  label: string;
  className?: string;
}) {
  return (
    <BackLink href={href} label={label} className={backButtonLook + " " + className}>
      <ArrowLeft className="size-5" />
    </BackLink>
  );
}
