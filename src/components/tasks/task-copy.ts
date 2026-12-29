"use client";

import { copyText } from "@/components/copy-text";
import { formatTaskNumber, taskBranchName, taskNumberPath } from "@/lib/task-number";

/**
 * Copy ID, Copy link and Copy branch name (#486, design 5B), for a task's menus. The link is the
 * task's permanent address, /t/142, which keeps working wherever the task moves.
 */
export function taskCopyActions(task: { number: number; title: string }) {
  const id = formatTaskNumber(task.number);
  return {
    copyId: () => copyText(id, `Copied ${id}`),
    copyLink: () => copyText(`${window.location.origin}${taskNumberPath(task.number)}`, `Copied the link to ${id}`),
    copyBranch: () => {
      const branch = taskBranchName(task.number, task.title);
      return copyText(branch, "Copied the branch name", branch);
    },
  };
}
