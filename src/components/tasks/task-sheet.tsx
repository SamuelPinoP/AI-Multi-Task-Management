"use client";

import { FileText, Tag } from "lucide-react";
import Link from "next/link";
import { useEffect, useState, type FormEvent } from "react";
import { uiButtonClass, uiPrimaryButtonClass } from "@/components/ui";
import { DeleteButton } from "@/components/ui/delete-button";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle, type SheetSide } from "@/components/ui/sheet";
import { labelsOfTask } from "@/lib/labels";
import { PRIORITY_MENU_ORDER } from "@/lib/priority";
import { formatTaskDueDateInput } from "@/lib/task-date-buckets";
import { formatTaskNumber } from "@/lib/task-number";
import { LabelChip } from "./label-chip";
import { LabelPicker } from "./label-picker";
import { scopeKeyFor, useLabels } from "./label-store";
import { loadProjectMembers } from "./load-members";
import { TaskActivity } from "./task-activity";
import { TaskRelationsPanel, type TaskRelations } from "./task-relations-panel";
import {
  priorityLabels,
  recurrenceLabels,
  statusLabels,
  type Member,
  type Priority,
  type Project,
  type Recurrence,
  type Task,
  type TaskInput,
  type TaskStatus,
} from "./types";

const fieldClass =
  "w-full rounded-lg border border-line bg-surface px-3 py-2 text-sm text-ink outline-none transition-colors placeholder:text-muted focus:border-accent focus:ring-2 focus:ring-accent/25 disabled:opacity-60";

const emptyInput: TaskInput = {
  title: "",
  description: "",
  status: "TODO",
  priority: "NONE",
  dueDate: "",
  recurrence: "NONE",
  projectId: "",
  assigneeId: "",
  labelIds: [],
};

function inputFromTask(task: Task): TaskInput {
  return {
    title: task.title,
    description: task.description ?? "",
    status: task.status,
    priority: task.priority,
    dueDate: task.dueDate ? formatTaskDueDateInput(task.dueDate) : "",
    recurrence: task.recurrence,
    projectId: task.projectId ?? "",
    assigneeId: task.assignee?.id ?? task.assigneeId ?? "",
    labelIds: labelsOfTask(task).map((label) => label.id),
  };
}

/** The body the task API takes from the form: no due date is null, and an assignee needs a project. */
/** `statusSeen` is the status shown when something else is saved, so the save leaves the task's own as it is by now (#283). */
export function taskRequestBody(input: TaskInput, statusSeen?: TaskInput["status"]) {
  return {
    title: input.title,
    description: input.description,
    status: input.status,
    priority: input.priority,
    dueDate: input.dueDate || null,
    recurrence: input.recurrence,
    projectId: input.projectId,
    assigneeId: input.projectId ? input.assigneeId : "",
    ...(input.labelIds ? { labelIds: input.labelIds } : {}),
    ...(input.sectionId !== undefined ? { sectionId: input.sectionId || null } : {}),
    ...(statusSeen ? { statusSeen } : {}),
  };
}

/**
 * The full create and edit form for a task, in a side sheet. The list page
 * owns the requests: `onSubmit` returns an error message, or null on success.
 */
export function TaskSheet({
  open,
  onOpenChange,
  task,
  draft,
  side,
  projects,
  onSubmit,
  onDelete,
  relations,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The task to edit; leave it out to create one. */
  task?: Task | null;
  /** Starting values for a new task, such as the project it's added from. */
  draft?: Partial<TaskInput>;
  side?: SheetSide;
  projects: Project[];
  onSubmit: (input: TaskInput) => Promise<string | null>;
  onDelete?: (task: Task) => void;
  /** Subtasks and dependencies of the task being edited (SMART-02). */
  relations?: TaskRelations;
}) {
  const [input, setInput] = useState<TaskInput>(emptyInput);
  const [members, setMembers] = useState<Member[]>([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loadedFor, setLoadedFor] = useState<string | null>(null);

  // Reset the form whenever the sheet opens for a different task (or for a new one).
  const formKey = open ? (task?.id ?? "new") : null;
  if (formKey !== loadedFor) {
    setLoadedFor(formKey);
    setInput(task ? inputFromTask(task) : { ...emptyInput, ...draft });
    setError(null);
  }

  useEffect(() => {
    if (!open || !input.projectId) return;
    let cancelled = false;
    void loadProjectMembers(input.projectId).then((list) => {
      if (!cancelled) setMembers(list);
    });
    return () => {
      cancelled = true;
    };
  }, [open, input.projectId]);

  const set = <K extends keyof TaskInput>(key: K, value: TaskInput[K]) => setInput((current) => ({ ...current, [key]: value }));

  // The chosen labels in the picker's order; a label deleted meanwhile drops out.
  const allLabels = useLabels();
  const selectedLabels = (allLabels ?? []).filter((label) => input.labelIds?.includes(label.id));

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (!input.title.trim()) {
      setError("Give the task a title.");
      return;
    }
    setSaving(true);
    setError(null);
    // A label deleted while the form was open is left out rather than refused.
    const labelIds = allLabels && input.labelIds ? input.labelIds.filter((id) => allLabels.some((label) => label.id === id)) : input.labelIds;
    const message = await onSubmit({ ...input, title: input.title.trim(), labelIds });
    setSaving(false);
    if (message) setError(message);
    else onOpenChange(false);
  }

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side={side}>
        <SheetHeader>
          <SheetTitle>
            {task ? (
              <>
                {/* The number after the title (#486, design 5B). */}
                Edit task <span className="font-normal text-muted">{formatTaskNumber(task.number)}</span>
              </>
            ) : (
              "New task"
            )}
          </SheetTitle>
          <SheetDescription>{task ? "Change any detail, then save." : "Add the details now or later."}</SheetDescription>
          {task?.noteId ? (
            <Link href={`/notes?openNote=${task.noteId}&focus=content`} className="inline-flex w-fit items-center gap-1.5 text-sm font-medium text-accent hover:underline">
              <FileText aria-hidden="true" className="h-4 w-4" />
              Open the note this task came from
            </Link>
          ) : null}
        </SheetHeader>
        <form className="grid gap-4" onSubmit={handleSubmit}>
          <label className="grid gap-1.5 text-sm font-medium">
            Title
            <input value={input.title} onChange={(event) => set("title", event.target.value)} maxLength={200} autoFocus className={fieldClass} />
          </label>
          <label className="grid gap-1.5 text-sm font-medium">
            Description
            <textarea
              value={input.description}
              onChange={(event) => set("description", event.target.value)}
              rows={4}
              placeholder="Optional"
              className={fieldClass}
            />
          </label>
          <div className="grid gap-4 sm:grid-cols-2">
            <label className="grid gap-1.5 text-sm font-medium">
              Status
              <select value={input.status} onChange={(event) => set("status", event.target.value as TaskStatus)} className={fieldClass}>
                {(Object.keys(statusLabels) as TaskStatus[]).map((value) => (
                  <option key={value} value={value}>{statusLabels[value]}</option>
                ))}
              </select>
            </label>
            <label className="grid gap-1.5 text-sm font-medium">
              Priority
              <select value={input.priority} onChange={(event) => set("priority", event.target.value as Priority)} className={fieldClass}>
                {PRIORITY_MENU_ORDER.map((value) => (
                  <option key={value} value={value}>{priorityLabels[value]}</option>
                ))}
              </select>
            </label>
            <label className="grid gap-1.5 text-sm font-medium">
              Due date
              <input type="date" value={input.dueDate} onChange={(event) => set("dueDate", event.target.value)} className={fieldClass} />
            </label>
            <label className="grid gap-1.5 text-sm font-medium">
              Repeats
              <select value={input.recurrence} onChange={(event) => set("recurrence", event.target.value as Recurrence)} className={fieldClass}>
                {(Object.keys(recurrenceLabels) as Recurrence[]).map((value) => (
                  <option key={value} value={value}>{recurrenceLabels[value]}</option>
                ))}
              </select>
            </label>
            <label className="grid gap-1.5 text-sm font-medium">
              Project
              <select
                value={input.projectId}
                onChange={(event) => setInput((current) => ({ ...current, projectId: event.target.value, assigneeId: "", labelIds: [] }))}
                // A subtask stays in its parent's project.
                disabled={Boolean(task?.parentId)}
                title={task?.parentId ? "A subtask stays in its parent's project" : undefined}
                className={fieldClass}
              >
                <option value="">No project</option>
                {projects.map((project) => (
                  <option key={project.id} value={project.id}>{project.name}</option>
                ))}
              </select>
            </label>
            <label className="grid gap-1.5 text-sm font-medium">
              Assignee
              <select
                value={input.assigneeId}
                onChange={(event) => set("assigneeId", event.target.value)}
                disabled={!input.projectId}
                className={fieldClass}
              >
                <option value="">{input.projectId ? "Unassigned" : "Pick a project first"}</option>
                {(input.projectId ? members : []).map((member) => (
                  <option key={member.id} value={member.id}>{member.name}</option>
                ))}
              </select>
            </label>
          </div>
          <div className="grid gap-1.5 text-sm font-medium">
            <span id="task-labels-heading">Labels</span>
            <div className="flex flex-wrap items-center gap-1.5" role="group" aria-labelledby="task-labels-heading">
              {selectedLabels.map((label) => (
                <LabelChip key={label.id} label={label} />
              ))}
              <LabelPicker
                scope={scopeKeyFor(input.projectId)}
                scopeName={projects.find((project) => project.id === input.projectId)?.name ?? "Personal"}
                selectedIds={input.labelIds ?? []}
                onChange={(ids) => set("labelIds", ids)}
              >
                <button
                  type="button"
                  className="inline-flex h-7 items-center gap-1.5 rounded-full border border-dashed border-line px-2.5 text-xs font-medium text-muted outline-none transition-colors hover:border-accent hover:text-accent focus-visible:ring-2 focus-visible:ring-accent"
                >
                  <Tag aria-hidden="true" className="h-3.5 w-3.5" />
                  {selectedLabels.length ? "Change labels" : "Add labels"}
                </button>
              </LabelPicker>
            </div>
          </div>
          {error ? <p role="alert" className="text-sm text-danger">{error}</p> : null}
          <div className="flex flex-wrap items-center gap-2 pt-1">
            <button type="submit" disabled={saving} className={uiPrimaryButtonClass}>
              {saving ? "Saving..." : task ? "Save changes" : "Create task"}
            </button>
            <button type="button" onClick={() => onOpenChange(false)} disabled={saving} className={uiButtonClass}>
              Cancel
            </button>
            {task && onDelete ? (
              <DeleteButton onClick={() => onDelete(task)} disabled={saving} className="ml-auto" />
            ) : null}
          </div>
        </form>
        {task && relations ? <TaskRelationsPanel key={task.id} task={task} relations={relations} /> : null}
        {/* Comments and history (#279); they reload after each saved change. */}
        {task ? <TaskActivity key={task.id} taskId={task.id} refreshKey={task.updatedAt} /> : null}
      </SheetContent>
    </Sheet>
  );
}
