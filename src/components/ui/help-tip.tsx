"use client";

import { CircleQuestionMark } from "lucide-react";
import type { ReactNode } from "react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";

/** A small "?" beside a heading or a switch, which explains it once pressed. `label` names it, such as "About attachments". */
export function HelpTip({ label, children }: { label: string; children: ReactNode }) {
  return (
    <Popover>
      <PopoverTrigger
        aria-label={label}
        className="grid h-6 w-6 shrink-0 place-items-center rounded-full text-muted outline-none hover:text-ink focus-visible:ring-2 focus-visible:ring-accent"
      >
        <CircleQuestionMark aria-hidden="true" className="h-4 w-4" />
      </PopoverTrigger>
      <PopoverContent className="grid gap-2 p-3 leading-5">{children}</PopoverContent>
    </Popover>
  );
}
