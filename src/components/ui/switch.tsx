import { cn } from "@/lib/cn";

/** What a switch looks like, for a button with `role="switch"` and `aria-checked`, which says whether it's on. */
export function SwitchTrack({ on }: { on: boolean }) {
  return (
    <span aria-hidden="true" className={cn("relative block h-4 w-7 shrink-0 rounded-full transition-colors", on ? "bg-accent" : "bg-zinc-300 dark:bg-zinc-600")}>
      <span
        className={cn(
          "absolute top-0.5 left-0.5 h-3 w-3 rounded-full shadow-sm transition-transform motion-reduce:transition-none",
          on ? "translate-x-3 bg-accent-ink" : "bg-white",
        )}
      />
    </span>
  );
}
