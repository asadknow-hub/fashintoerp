"use client";

// Tick helpers for the list of orders: the first few, all that can be sent,
// or none.
export function Ticks({ first }: { first: number }) {
  const set = (button: HTMLElement, pick: (boxes: HTMLInputElement[]) => HTMLInputElement[]) => {
    const form = button.closest("form");
    if (!form) return;
    const boxes = [...form.querySelectorAll<HTMLInputElement>("input[name=order]:not(:disabled)")];
    const chosen = new Set(pick(boxes));
    for (const box of boxes) box.checked = chosen.has(box);
  };
  return (
    <div className="mb-2 flex flex-wrap gap-1.5 text-xs" data-ticks>
      <button type="button" className="btn-secondary btn-sm" data-tick="first" onClick={(e) => set(e.currentTarget, (boxes) => boxes.slice(0, first))}>
        Tick the first {first}
      </button>
      <button type="button" className="btn-secondary btn-sm" data-tick="all" onClick={(e) => set(e.currentTarget, (boxes) => boxes.slice(0, 100))}>
        Tick up to 100
      </button>
      <button type="button" className="btn-secondary btn-sm" data-tick="none" onClick={(e) => set(e.currentTarget, () => [])}>
        Untick all
      </button>
    </div>
  );
}
