export default function Loading() {
  return (
    <div className="animate-pulse space-y-3 pt-2" aria-label="Loading">
      <div className="h-10 w-40 rounded bg-stone-200" />
      <div className="h-24 rounded-xl bg-stone-200/70" />
      <div className="h-40 rounded-xl bg-stone-200/50" />
    </div>
  );
}
