"use client";

import { useState, type Dispatch, type SetStateAction } from "react";

type PageTask = { id: string; updatedAt: Date | string };

/**
 * The tasks a page shows once the server has sent them again: `fresh`, as they were at `loadedAt`, except that what was
 * changed or added here after that stays as it is here.
 */
export function withLaterChanges<Task extends PageTask>(fresh: readonly Task[], shown: readonly Task[], loadedAt: string): Task[] {
  const loaded = new Date(loadedAt).getTime();
  const later = new Map(shown.filter((task) => new Date(task.updatedAt).getTime() > loaded).map((task) => [task.id, task]));
  const sent = new Set(fresh.map((task) => task.id));
  return [...[...later.values()].filter((task) => !sent.has(task.id)), ...fresh.map((task) => later.get(task.id) ?? task)];
}

/**
 * State for tasks the server's page brings and changes made here update. When the page comes again, say because a pull
 * request finished a task (#283) or a teammate moved one, it takes those in. `loadedAt` is when the server read them.
 */
export function usePageTasks<Task extends PageTask>(fresh: Task[], loadedAt: string): [Task[], Dispatch<SetStateAction<Task[]>>] {
  const [tasks, setTasks] = useState(fresh);
  const [seen, setSeen] = useState(loadedAt);
  if (loadedAt !== seen) {
    setSeen(loadedAt);
    setTasks(withLaterChanges(fresh, tasks, loadedAt));
  }
  return [tasks, setTasks];
}
