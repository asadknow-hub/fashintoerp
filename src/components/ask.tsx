"use client";

import { TriangleAlert, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";

// The system's own "are you sure?" pop-up, used instead of the browser's.
//
//   if (await confirmBox("Delete this file?", { yes: "Delete", danger: true })) …
//   const name = await askText("Name of the new category:");
//
// One <AskHost /> sits in the frame around every page and shows whatever is
// asked, from anywhere.

type Options = {
  // The heading; the question itself is the text.
  title?: string;
  // What the two buttons say.
  yes?: string;
  no?: string;
  // The "yes" removes or cannot be undone: it is shown in red.
  danger?: boolean;
  // For a question that asks for text: what is in the box to start with,
  // and whether an empty box is an answer too.
  value?: string;
  mayBeEmpty?: boolean;
  // How long the text may be (80 letters unless said).
  max?: number;
};
type Asked =
  | ({ kind: "confirm"; text: string; done: (answer: boolean) => void } & Options)
  | ({ kind: "text"; text: string; done: (answer: string | null) => void } & Options);

let show: ((asked: Asked) => void) | null = null;

export function confirmBox(text: string, options: Options = {}) {
  return new Promise<boolean>((resolve) => {
    if (show) show({ kind: "confirm", text, done: resolve, ...options });
    // No frame on this page (the sign-in pages): the browser's own.
    else resolve(window.confirm(text));
  });
}

// Asks for a short piece of text; null when the person backs out.
export function askText(text: string, options: Options = {}) {
  return new Promise<string | null>((resolve) => {
    if (show) show({ kind: "text", text, done: resolve, ...options });
    else resolve(window.prompt(text));
  });
}

export function AskHost() {
  const [asked, setAsked] = useState<Asked | null>(null);
  const [typed, setTyped] = useState("");
  const current = useRef<Asked | null>(null);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    show = (next) => {
      // A question still open is answered "no" by the next one.
      const old = current.current;
      if (old) {
        if (old.kind === "confirm") old.done(false);
        else old.done(null);
      }
      current.current = next;
      setTyped(next.kind === "text" ? (next.value ?? "") : "");
      setAsked(next);
    };
    return () => {
      show = null;
    };
  }, []);

  const answer = (yes: boolean) => {
    const open = current.current;
    if (!open) return;
    current.current = null;
    setAsked(null);
    if (open.kind === "confirm") open.done(yes);
    else open.done(yes ? typed : null);
  };
  const back = useRef(answer);
  useEffect(() => {
    back.current = answer;
  });

  useEffect(() => {
    if (!asked) return;
    const before = document.activeElement as HTMLElement | null;
    // Escape answers "no", and does not also close a pop-up underneath.
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      event.preventDefault();
      back.current(false);
    };
    window.addEventListener("keydown", escape, true);
    const scroll = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    box.current?.querySelector<HTMLElement>("[data-autofocus]")?.focus();
    return () => {
      window.removeEventListener("keydown", escape, true);
      document.body.style.overflow = scroll;
      if (before?.isConnected) before.focus({ preventScroll: true });
    };
  }, [asked]);

  if (!asked) return null;
  const title = asked.title ?? (asked.kind === "text" ? "Type it in" : "Are you sure?");
  const yes = asked.yes ?? (asked.kind === "text" ? "OK" : "Yes");
  return (
    <div
      data-ask
      className="fixed inset-0 z-[70] flex cursor-default items-start justify-center overflow-y-auto bg-stone-900/45 p-3 max-sm:items-end max-sm:pb-[calc(0.75rem+env(safe-area-inset-bottom))] sm:p-6"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) answer(false);
      }}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          event.stopPropagation();
          if (asked.kind === "text" && !asked.mayBeEmpty && typed.trim() === "") return;
          answer(true);
        }}
        className="my-auto w-full max-w-md"
      >
        <div
          ref={box}
          role="alertdialog"
          aria-modal="true"
          aria-label={title}
          className="card overflow-hidden shadow-2xl"
        >
          <header className="flex items-start gap-3 border-b border-stone-200 bg-brand-50 px-4 py-3">
            {asked.danger && <TriangleAlert className="mt-0.5 size-5 shrink-0 text-rose-600" />}
            <h2 className="min-w-0 flex-1 text-base font-extrabold tracking-tight">{title}</h2>
            <button
              type="button"
              aria-label="Close"
              onClick={() => answer(false)}
              className="-mr-1 cursor-pointer rounded-lg p-1.5 text-stone-500 hover:bg-stone-200/70 hover:text-stone-900"
            >
              <X className="size-4" />
            </button>
          </header>
          <div className="px-4 py-4 text-sm">
            <p data-ask-text className="whitespace-pre-line text-stone-800">
              {asked.text}
            </p>
            {asked.kind === "text" && (
              <input
                data-autofocus
                data-ask-input
                value={typed}
                maxLength={asked.max ?? 80}
                onChange={(event) => setTyped(event.target.value)}
                aria-label={asked.text}
                className="input mt-2 w-full"
              />
            )}
          </div>
          <footer className="flex flex-wrap justify-end gap-2 border-t border-stone-200 bg-stone-50 px-4 py-3">
            <button type="button" data-ask-no onClick={() => answer(false)} className="btn-secondary">
              {asked.no ?? "Cancel"}
            </button>
            <button
              type="submit"
              data-ask-yes
              {...(asked.kind === "confirm" ? { "data-autofocus": true } : {})}
              className={asked.danger ? "btn bg-rose-600 hover:bg-rose-700" : "btn"}
            >
              {yes}
            </button>
          </footer>
        </div>
      </form>
    </div>
  );
}
