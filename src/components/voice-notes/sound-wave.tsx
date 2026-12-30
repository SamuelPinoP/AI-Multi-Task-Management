import type { Ref } from "react";
import { cn } from "@/lib/cn";

/** The bars that follow how loud someone speaks, the Android app's. `setLevel` moves them. */
export function SoundWave({ ref, bars, className }: { ref: Ref<HTMLSpanElement>; bars: number; className?: string }) {
  return (
    <span ref={ref} aria-hidden="true" className={cn("flex h-6.5 items-center gap-0.75", className)}>
      {Array.from({ length: bars }, (_, index) => (
        <span
          key={index}
          className="w-0.75 rounded-full bg-current transition-[height] duration-120 motion-reduce:[--level:0.5]"
          style={{ height: `calc(0.375rem + ${(1.125 * Math.abs(Math.sin(index * 1.3 + 0.6))).toFixed(4)}rem * var(--level, 0))` }}
        />
      ))}
    </span>
  );
}

/** `level` is from 0, silence, to 1. */
export function setLevel(wave: HTMLElement | null, level: number) {
  wave?.style.setProperty("--level", level.toFixed(2));
}
