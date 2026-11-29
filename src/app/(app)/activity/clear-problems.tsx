"use client";

import { CheckCheck } from "lucide-react";
import { useState, useTransition } from "react";
import { confirmBox } from "@/components/ask";
import { clearProblems } from "./actions";

// "Clear the list": for once the problems have been looked at.
export function ClearProblems({ count }: { count: number }) {
  const [working, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  return (
    <span className="flex items-center gap-2">
      {error && (
        <span role="alert" className="text-xs font-semibold text-rose-700">
          {error}
        </span>
      )}
      <button
        type="button"
        data-clear-problems
        disabled={working}
        onClick={async () => {
          if (
            await confirmBox(
              `Clear ${count === 1 ? "this problem" : `these ${count} problems`} from the list? They are past events: clearing changes nothing else. New problems will show here again.`,
              { title: "Clear the Problems list", yes: "Clear the list" },
            )
          ) {
            start(async () => {
              const result = await clearProblems();
              setError(result?.error ?? null);
            });
          }
        }}
        className="btn-secondary btn-sm"
      >
        <CheckCheck className="size-3.5" /> {working ? "Clearing…" : "Clear the list"}
      </button>
    </span>
  );
}
