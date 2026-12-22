"use client";

import { uiButtonClass } from "@/components/ui";
import { SwitchTrack } from "@/components/ui/switch";
import { cn } from "@/lib/cn";
import { useShowTasks } from "@/lib/show-tasks";

/** The Calendar's "Show tasks" switch: the Agenda and Month tabs share it, and the browser remembers it. */
export function ShowTasksSwitch({ className }: { className?: string }) {
  const [showTasks, setShowTasks] = useShowTasks();
  return (
    <button type="button" role="switch" aria-checked={showTasks} onClick={() => setShowTasks(!showTasks)} className={cn(uiButtonClass, "px-3", className)}>
      <SwitchTrack on={showTasks} />
      Show tasks
    </button>
  );
}
