import type { ConnectedRepository } from "@/lib/github-connect-core";
import type { TaskGithubLink } from "@/lib/github-links";
import type { Label } from "@/lib/labels";
import type { Priority } from "@/lib/priority";
import type { Section } from "@/lib/sections";

export type { Priority } from "@/lib/priority";
export { priorityLabels } from "@/lib/priority";

/* Shapes returned by the /api/tasks and /api/projects endpoints, as the Tasks page uses them. */
export type TaskStatus = "TODO" | "IN_PROGRESS" | "DONE";
export type Recurrence = "NONE" | "DAILY" | "WEEKLY" | "BIWEEKLY" | "MONTHLY";

/**
 * `priority` (#361), `sections` (#650, in order) and `github`, the repository it's connected to (#490), come
 * with /api/projects; a task's own `project` only has the first three.
 */
export type Project = { id: string; name: string; color: string | null; priority?: Priority; sections?: Section[]; github?: ConnectedRepository | null };

export type Member = { id: string; name: string; email: string | null; role: string };

export type Task = {
  id: string;
  /** The permanent number, shown as AM-142 (#486). */
  number: number;
  title: string;
  description: string | null;
  status: TaskStatus;
  priority: Priority;
  dueDate: string | null;
  createdAt: string;
  updatedAt: string;
  recurrence: Recurrence;
  /** The note this task was made from (SMART-05). */
  noteId?: string | null;
  projectId: string | null;
  project: Project | null;
  /** The section of its project it's in (#650), if any. */
  sectionId?: string | null;
  assigneeId?: string | null;
  assignee: Member | null;
  /** SMART-02: the parent task, the subtasks, and the tasks this one waits on. */
  parentId?: string | null;
  subtasks?: RelatedTask[];
  blockedBy?: Array<{ blockedBy: RelatedTask }>;
  /** #276: read them with `labelsOfTask`. */
  labels?: Array<{ label: Label }>;
  /** Its pull requests and issues on GitHub (#283). */
  links?: TaskGithubLink[];
};

/**
 * A task as a list has it (#768): with the start of its description, as `/api/tasks?description=preview` sends it, and
 * never all of it. A list leaves the description out of what it saves, so the task keeps its own.
 */
export type ListTask = Omit<Task, "description"> & { preview: string | null };

export type RelatedTask = { id: string; title: string; status: TaskStatus };

/** The fields the create and edit forms send to the API. */
export type TaskInput = {
  title: string;
  /** Left out, the task keeps its own (#768). */
  description?: string;
  status: TaskStatus;
  priority: Priority;
  dueDate: string;
  recurrence: Recurrence;
  projectId: string;
  assigneeId: string;
  /** Left out, the labels stay as they are (#276). */
  labelIds?: string[];
  /** A section of the project, or "" for none (#650). Left out, the section stays, unless the project changes. */
  sectionId?: string;
};

export const statusLabels: Record<TaskStatus, string> = { TODO: "To do", IN_PROGRESS: "In progress", DONE: "Done" };
export const recurrenceLabels: Record<Recurrence, string> = {
  NONE: "Does not repeat",
  DAILY: "Daily",
  WEEKLY: "Weekly",
  BIWEEKLY: "Every 2 weeks",
  MONTHLY: "Monthly",
};
