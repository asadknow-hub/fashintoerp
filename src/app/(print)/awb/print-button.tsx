"use client";

import { Printer } from "lucide-react";

// Opens the browser's own print window (which can also save a PDF).
export function PrintButton({ count }: { count: number }) {
  return (
    <button type="button" data-awb-print onClick={() => window.print()} className="btn shrink-0 whitespace-nowrap">
      <Printer className="size-4" /> Print {count === 1 ? "label" : `${count} labels`}
    </button>
  );
}
