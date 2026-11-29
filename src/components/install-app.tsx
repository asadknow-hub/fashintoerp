"use client";

import { Download, Share, SquarePlus, X } from "lucide-react";
import { useEffect, useState, useSyncExternalStore } from "react";

// "Install on this phone": puts the system on the phone's home screen, where
// it opens full screen like any other app. Shown on phones only, and not
// once it is installed.
//
// Android (Chrome) lets a page offer the install itself; an iPhone only
// installs from Safari's Share menu, so there the steps are spelled out.

type InstallEvent = Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: string }> };

// The browser's offer to install, kept for when the button is pressed.
let offer: InstallEvent | null = null;
const listeners = new Set<() => void>();
if (typeof window !== "undefined") {
  window.addEventListener("beforeinstallprompt", (event) => {
    event.preventDefault();
    offer = event as InstallEvent;
    listeners.forEach((tell) => tell());
  });
  window.addEventListener("appinstalled", () => {
    offer = null;
    listeners.forEach((tell) => tell());
  });
}
const subscribe = (tell: () => void) => {
  listeners.add(tell);
  return () => listeners.delete(tell);
};

const never = () => () => {};
const installed = () =>
  window.matchMedia("(display-mode: standalone)").matches ||
  (navigator as Navigator & { standalone?: boolean }).standalone === true;
const onIphone = () =>
  /iphone|ipad|ipod/i.test(navigator.userAgent) ||
  // An iPad says it is a Mac, but a Mac has no touch screen.
  (/macintosh/i.test(navigator.userAgent) && navigator.maxTouchPoints > 1);

const DISMISSED = "fashinto:install-later";

export function InstallApp({ banner = false }: { banner?: boolean }) {
  const canOffer = useSyncExternalStore(subscribe, () => offer !== null, () => false);
  const isInstalled = useSyncExternalStore(never, installed, () => true);
  const iphone = useSyncExternalStore(never, onIphone, () => false);
  const [later, setLater] = useState(true);
  useEffect(() => {
    try {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- read once from this phone
      setLater(localStorage.getItem(DISMISSED) === "1");
    } catch {
      setLater(false);
    }
  }, []);
  const [working, setWorking] = useState(false);

  if (isInstalled) return null;
  if (banner && later) return null;

  const install = async () => {
    if (!offer) return;
    setWorking(true);
    try {
      await offer.prompt();
      await offer.userChoice;
    } finally {
      offer = null;
      listeners.forEach((tell) => tell());
      setWorking(false);
    }
  };
  const step = "flex items-start gap-2";
  const num =
    "mt-px flex size-5 shrink-0 items-center justify-center rounded-full bg-brand text-[11px] font-bold text-white";

  return (
    <section
      data-install-app
      className={
        "card border-brand-200 bg-brand-50 p-3 text-sm md:hidden " + (banner ? "relative mb-3 pr-9" : "mb-3")
      }
    >
      {banner && (
        <button
          type="button"
          aria-label="Not now"
          onClick={() => {
            try {
              localStorage.setItem(DISMISSED, "1");
            } catch {}
            setLater(true);
          }}
          className="absolute top-1.5 right-1.5 cursor-pointer rounded-lg p-1.5 text-stone-500"
        >
          <X className="size-4" />
        </button>
      )}
      <h2 className="flex items-center gap-2 font-bold">
        <Download className="size-4 text-brand" /> Install on this phone
      </h2>
      <p className="mt-0.5 text-xs text-stone-600">
        Puts Fashinto on your home screen. It then opens full screen, like any other app.
      </p>
      {canOffer ? (
        <button type="button" onClick={install} disabled={working} className="btn mt-2 w-full">
          <Download className="size-4" /> {working ? "Installing…" : "Install"}
        </button>
      ) : iphone ? (
        <ol className="mt-2 space-y-1.5 text-[13px]" data-install-steps="iphone">
          <li className={step}>
            <span className={num}>1</span>
            <span>
              Open this page in <b>Safari</b>.
            </span>
          </li>
          <li className={step}>
            <span className={num}>2</span>
            <span>
              Tap the <b>Share</b> button <Share className="inline size-4 align-text-bottom text-brand" /> at
              the bottom of the screen.
            </span>
          </li>
          <li className={step}>
            <span className={num}>3</span>
            <span>
              Choose <b>Add to Home Screen</b>{" "}
              <SquarePlus className="inline size-4 align-text-bottom text-brand" />, then <b>Add</b>.
            </span>
          </li>
        </ol>
      ) : (
        <ol className="mt-2 space-y-1.5 text-[13px]" data-install-steps="android">
          <li className={step}>
            <span className={num}>1</span>
            <span>
              Open this page in <b>Chrome</b>.
            </span>
          </li>
          <li className={step}>
            <span className={num}>2</span>
            <span>
              Tap the <b>⋮</b> menu at the top right.
            </span>
          </li>
          <li className={step}>
            <span className={num}>3</span>
            <span>
              Choose <b>Add to Home screen</b> (or <b>Install app</b>), then <b>Install</b>.
            </span>
          </li>
        </ol>
      )}
    </section>
  );
}
