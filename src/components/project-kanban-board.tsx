"use client";

import { uiButtonClass, uiPrimaryButtonClass } from "@/components/ui";
import { useTodayKey } from "@/components/user-time-zone";
import { formatTaskDueDate, getLocalDateOnly } from "@/lib/task-date-buckets";
import { useEffect, useMemo, useState } from "react";
import { notifyWorkspaceChanged, openGuestSignupFor } from "@/lib/workspace-events";
import { EditInGithub } from "@/components/tasks/follows-issue";
import { PullRequestBadge } from "@/components/tasks/github-state";
import { BlockedBadge, ProgressRing } from "@/components/tasks/task-badges";
import { LabelChips } from "@/components/tasks/label-chip";
import { LabelFilter } from "@/components/tasks/label-filter";
import { labelsInScope, loadLabels, useLabels } from "@/components/tasks/label-store";
import { followedIssue, type TaskGithubLink } from "@/lib/github-links";
import { labelsOfTask, matchesLabelFilter, type Label } from "@/lib/labels";
import { usePageTasks } from "@/lib/page-tasks";
import { PRIORITY_MENU_ORDER, priorityLabels, type Priority } from "@/lib/priority";
import { asListTask } from "@/lib/task-preview";
import { openBlockers, subtaskProgress } from "@/lib/task-relations";

type TaskStatus = "TODO" | "IN_PROGRESS" | "DONE";
type Recurrence = "NONE" | "DAILY" | "WEEKLY" | "BIWEEKLY" | "MONTHLY";

type Member = { id: string; name: string; email?: string | null; role: string };

type ProjectOption = { id: string; name: string; color: string | null };

type Task = {
  id: string;
  title: string;
  /** The start of its description (#768): a board never has the whole, so what it saves leaves it out. */
  preview: string | null;
  status: TaskStatus;
  priority: Priority;
  dueDate: string | null;
  recurrence: Recurrence;
  projectId: string | null;
  assigneeId?: string | null;
  assignee: Member | null;
  project?: ProjectOption | null;
  subtasks?: Array<{ id: string; title: string; status: TaskStatus }>;
  blockedBy?: Array<{ blockedBy: { id: string; title: string; status: TaskStatus } }>;
  labels?: Array<{ label: Label }>;
  links?: TaskGithubLink[];
  updatedAt: Date | string;
};

/** A task as the API answers when one is saved. */
type SavedTask = Omit<Task, "preview"> & { description: string | null };

type ProjectKanbanBoardProps = {
  projectId?: string | null;
  projectName: string;
  initialTasks: Task[];
  /** When the server read them. */
  loadedAt: string;
  members: Member[];
  canEdit: boolean;
  projects?: ProjectOption[];
};

const STATUS_COLUMNS: Array<{ status: TaskStatus; title: string; help: string }> = [
  { status: "TODO", title: "To Do", help: "Planned work that has not started yet." },
  { status: "IN_PROGRESS", title: "In Progress", help: "Active work currently being handled." },
  { status: "DONE", title: "Done", help: "Completed work for this project." },
];

function formatEnum(value: string) {
  return value
    .toLowerCase()
    .split("_")
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

/** Overdue or due today, by the reader's day (`todayKey`), not the server's (#381). */
function getDueIndicator(task: Task, todayKey: string): { label: string; className: string } | null {
  if (!task.dueDate || task.status === "DONE") return null;
  const dueDate = getLocalDateOnly(task.dueDate);
  const today = getLocalDateOnly(todayKey);
  const dayDiff = Math.round((dueDate.getTime() - today.getTime()) / 86400000);
  if (dayDiff < 0) return { label: "Overdue", className: "border-red-200 bg-red-50 text-red-700 dark:border-red-900/60 dark:bg-red-950/30 dark:text-red-300" };
  if (dayDiff === 0) return { label: "Due today", className: "border-amber-200 bg-amber-50 text-amber-700 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-300" };
  return null;
}

export function ProjectKanbanBoard({ projectId = null, projectName, initialTasks, loadedAt, members, canEdit, projects = [] }: ProjectKanbanBoardProps) {
  const todayKey = useTodayKey();
  const [tasks, setTasks] = usePageTasks(initialTasks, loadedAt);
  const [error, setError] = useState("");
  const [updatingTaskId, setUpdatingTaskId] = useState<string | null>(null);
  const [creatingStatus, setCreatingStatus] = useState<TaskStatus | null>(null);
  const [newTaskTitle, setNewTaskTitle] = useState("");
  const [newTaskPriority, setNewTaskPriority] = useState<Priority>("NONE");
  const [newTaskDueDate, setNewTaskDueDate] = useState("");
  const [newTaskAssigneeId, setNewTaskAssigneeId] = useState("");
  const [newTaskProjectId, setNewTaskProjectId] = useState(projectId ?? "");
  // Labels (#276): a project's board filters by that project's labels; the all-tasks board by any.
  const [labelFilter, setLabelFilter] = useState<Set<string>>(() => new Set());
  const allLabels = useLabels();
  const filterLabels = projectId ? labelsInScope(allLabels ?? [], projectId) : (allLabels ?? []);
  useEffect(() => {
    void loadLabels();
  }, []);
  const shownTasks = useMemo(
    () => tasks.filter((task) => matchesLabelFilter(labelsOfTask(task).map((label) => label.id), labelFilter)),
    [tasks, labelFilter],
  );

  const taskCounts = useMemo(() => new Map(STATUS_COLUMNS.map((column) => [column.status, shownTasks.filter((task) => task.status === column.status).length])), [shownTasks]);

  async function moveTask(task: Task, status: TaskStatus) {
    if (!canEdit || task.status === status) return;
    setTasks((current) => current.map((item) => (item.id === task.id ? { ...item, status, updatedAt: new Date().toISOString() } : item)));
    setUpdatingTaskId(task.id);
    setError("");
    try {
      const res = await fetch(`/api/tasks/${task.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: task.title,
          status,
          priority: task.priority,
          dueDate: task.dueDate,
          recurrence: task.recurrence,
          projectId: task.projectId,
          assigneeId: task.assignee?.id ?? "",
        }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => null);
        throw new Error(data?.error || "Failed to update task status.");
      }
      const updatedTask = asListTask((await res.json()) as SavedTask);
      setTasks((current) => current.map((item) => (item.id === task.id ? updatedTask : item)));
      notifyWorkspaceChanged();
    } catch (err) {
      setTasks((current) => current.map((item) => (item.id === task.id ? task : item)));
      setError(err instanceof Error ? err.message : "Could not update task status.");
    } finally {
      setUpdatingTaskId(null);
    }
  }

  async function createTask(status: TaskStatus) {
    if (!canEdit || !newTaskTitle.trim()) return;
    setUpdatingTaskId("new-task");
    setError("");
    try {
      const res = await fetch("/api/tasks", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: newTaskTitle,
          status,
          priority: newTaskPriority,
          dueDate: newTaskDueDate || null,
          projectId: projectId ?? (newTaskProjectId || null),
          assigneeId: newTaskAssigneeId,
        }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => null);
        if (openGuestSignupFor(data)) return;
        throw new Error(data?.error || "Failed to create task.");
      }
      const createdTask = asListTask((await res.json()) as SavedTask);
      setTasks((current) => [createdTask, ...current]);
      notifyWorkspaceChanged();
      setNewTaskTitle("");
      setNewTaskPriority("NONE");
      setNewTaskDueDate("");
      setNewTaskAssigneeId("");
      if (!projectId) setNewTaskProjectId("");
      setCreatingStatus(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not create task.");
    } finally {
      setUpdatingTaskId(null);
    }
  }

  return (
    <div className="space-y-4">
      <section className="flex flex-col gap-3 rounded-2xl border border-line bg-surface p-4 shadow-card sm:p-5 lg:flex-row lg:items-center lg:justify-between">
        <div className="min-w-0">
          <p className="text-xs font-semibold uppercase tracking-[0.2em] text-zinc-500">Kanban View</p>
          <h1 className="mt-1 truncate text-title">{projectName}</h1>
          <p className="mt-1 text-sm text-zinc-500 dark:text-zinc-400">
            Move cards or create new tasks directly on the board.
          </p>
        </div>
        <div className="grid grid-cols-3 gap-2 text-center text-sm sm:min-w-72">
          {STATUS_COLUMNS.map((column) => <div key={column.status} className="rounded-xl border border-line bg-sunken p-3"><p className="font-semibold">{taskCounts.get(column.status) ?? 0}</p><p className="text-xs text-zinc-500">{column.title}</p></div>)}
        </div>
      </section>

      {error && <p className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700 dark:border-red-900/60 dark:bg-red-950/30 dark:text-red-300">{error}</p>}

      {filterLabels.length ? (
        <div className="flex justify-end">
          <LabelFilter
            labels={filterLabels}
            projects={projectId ? [{ id: projectId, name: projectName }] : projects}
            selected={labelFilter}
            onChange={setLabelFilter}
          />
        </div>
      ) : null}

      <div className="grid gap-4 lg:grid-cols-3">
        {STATUS_COLUMNS.map((column) => {
          const columnTasks = shownTasks.filter((task) => task.status === column.status);
          return (
            <section key={column.status} className="flex min-h-96 flex-col rounded-2xl border border-line bg-sunken p-4">
              <div className="mb-4 flex items-start justify-between gap-3">
                <div><h2 className="text-lg font-semibold">{column.title}</h2><p className="text-xs text-zinc-500 dark:text-zinc-400">{column.help}</p></div>
                <span className="rounded-full bg-zinc-200 px-2 py-0.5 text-xs font-medium dark:bg-zinc-700">{columnTasks.length}</span>
              </div>

              {canEdit && (creatingStatus === column.status ? (
                <div className="mb-3 rounded-xl border border-line bg-surface p-3 shadow-card">
                  <input value={newTaskTitle} onChange={(e) => setNewTaskTitle(e.target.value)} placeholder="Task title" className="w-full rounded-lg border border-zinc-300 px-3 py-2 text-sm dark:border-zinc-700 dark:bg-zinc-900" />
                  <div className="mt-2 grid gap-2 sm:grid-cols-2 lg:grid-cols-1 xl:grid-cols-2">
                    <select aria-label="Priority" value={newTaskPriority} onChange={(e) => setNewTaskPriority(e.target.value as Priority)} className="rounded-lg border border-zinc-300 px-3 py-2 text-sm dark:border-zinc-700 dark:bg-zinc-900">{PRIORITY_MENU_ORDER.map((priority) => <option key={priority} value={priority}>{priorityLabels[priority]}</option>)}</select>
                    <input type="date" value={newTaskDueDate} onChange={(e) => setNewTaskDueDate(e.target.value)} className="rounded-lg border border-zinc-300 px-3 py-2 text-sm dark:border-zinc-700 dark:bg-zinc-900" />
                  </div>
                  {!projectId && projects.length > 0 && <select aria-label="Project" value={newTaskProjectId} onChange={(e) => { setNewTaskProjectId(e.target.value); setNewTaskAssigneeId(""); }} className="mt-2 w-full rounded-lg border border-zinc-300 px-3 py-2 text-sm dark:border-zinc-700 dark:bg-zinc-900"><option value="">Personal task</option>{projects.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}</select>}
                  {members.length > 0 && <select aria-label="Assignee" value={newTaskAssigneeId} onChange={(e) => setNewTaskAssigneeId(e.target.value)} className="mt-2 w-full rounded-lg border border-zinc-300 px-3 py-2 text-sm dark:border-zinc-700 dark:bg-zinc-900"><option value="">Unassigned</option>{members.map((member) => <option key={member.id} value={member.id}>{member.name}</option>)}</select>}
                  <div className="mt-3 flex gap-2"><button type="button" onClick={() => void createTask(column.status)} disabled={updatingTaskId === "new-task" || !newTaskTitle.trim()} className={`${uiPrimaryButtonClass} px-3 py-1.5 text-xs`}>Create</button><button type="button" onClick={() => setCreatingStatus(null)} className={`${uiButtonClass} px-3 py-1.5 text-xs`}>Cancel</button></div>
                </div>
              ) : <button type="button" onClick={() => setCreatingStatus(column.status)} className={`${uiButtonClass} mb-3 w-full border-dashed py-2 text-xs`}>+ Add task to {column.title}</button>)}

              {columnTasks.length === 0 ? <p className="rounded-xl border border-dashed border-zinc-300 px-3 py-8 text-center text-sm text-zinc-500 dark:border-zinc-700 dark:text-zinc-400">No tasks in {column.title.toLowerCase()} yet.</p> : <div className="space-y-3">{columnTasks.map((task) => {
                const dueIndicator = getDueIndicator(task, todayKey);
                const progress = subtaskProgress(task.subtasks);
                const blockers = task.status === "DONE" ? [] : openBlockers(task.blockedBy);
                const issue = followedIssue(task.links);
                return <article key={task.id} className="rounded-xl border border-line bg-surface p-4 shadow-card"><div className="flex items-start justify-between gap-3"><h3 className="font-semibold">{task.title}</h3><span className="rounded-full border border-zinc-300 px-2 py-0.5 text-xs dark:border-zinc-700">{formatEnum(task.status)}</span></div>{task.preview ? <p className="mt-2 text-sm text-zinc-600 dark:text-zinc-300">{task.preview}</p> : null}<div className="mt-3 flex flex-wrap gap-2">{task.priority !== "NONE" && <span className="rounded-full border border-blue-200 bg-blue-50 px-2.5 py-1 text-xs font-medium text-blue-700 dark:border-blue-900/60 dark:bg-blue-950/30 dark:text-blue-300">Priority: {priorityLabels[task.priority]}</span>}{task.dueDate && <span className="rounded-full border border-zinc-300 px-2.5 py-1 text-xs font-medium dark:border-zinc-700">Due: {formatTaskDueDate(task.dueDate)}</span>}{task.assignee && <span className="rounded-full border border-zinc-300 px-2.5 py-1 text-xs font-medium dark:border-zinc-700">Assigned: {task.assignee.name}</span>}{dueIndicator && <span className={`rounded-full border px-2.5 py-1 text-xs font-medium ${dueIndicator.className}`}>{dueIndicator.label}</span>}{blockers.length > 0 && <BlockedBadge titles={blockers.map((blocker) => blocker.title)} className="rounded-full px-2.5 py-1 text-xs" />}{progress.total > 0 && <ProgressRing done={progress.done} total={progress.total} className="text-xs" />}<PullRequestBadge links={task.links} className="text-xs" /><LabelChips labels={labelsOfTask(task)} max={3} /></div>{canEdit && issue ? <EditInGithub issue={issue} className="mt-4" /> : canEdit && <div className="mt-4 flex flex-wrap gap-2">{STATUS_COLUMNS.filter((option) => option.status !== task.status).map((option) => <button key={option.status} type="button" disabled={updatingTaskId === task.id} onClick={() => void moveTask(task, option.status)} className={`${uiButtonClass} rounded-lg px-2.5 py-1.5 text-xs`}>Move to {option.title}</button>)}</div>}</article>;
              })}</div>}
            </section>
          );
        })}
      </div>
    </div>
  );
}
