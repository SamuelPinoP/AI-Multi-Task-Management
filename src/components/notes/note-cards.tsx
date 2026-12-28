"use client";

import { Check, FileText, Plus } from "lucide-react";
import Link from "next/link";
import { useId, useState, type ReactNode } from "react";
import { toast } from "@/components/ui/toaster";
import { cn } from "@/lib/cn";
import { dueLabel, dueTone } from "@/lib/home-summary";
import { projectColor } from "@/lib/project-color";
import { notifyWorkspaceChanged } from "@/lib/workspace-events";
import type { NoteConnections, NoteTask } from "./use-note-links";

/** Each due date's color, by how pressing it is. */
const DUE_CLASS = { late: "font-[550] text-danger", today: "font-[550] text-success", soon: "font-[550] text-warning", later: "text-muted" } as const;

/** A row's line starts at its words, after the circle or the icon. */
const rowClass = "relative flex items-center gap-3 pl-4 pr-3.5 before:absolute before:left-12.5 before:right-0 before:top-0 before:h-px before:bg-line first:before:hidden";

/** The words of a row are its link, which reaches over all of it but its own button. */
const rowLinkClass =
  "block max-w-full truncate text-left text-[0.96875rem] leading-5.25 text-ink outline-none after:absolute after:inset-0 focus-visible:after:rounded-2xl focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-accent";

function Card({ title, children }: { title: string; children: ReactNode }) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="rounded-2xl border border-line bg-surface shadow-card">
      <h2 id={id} className="px-4 pb-1.5 pt-3 text-[0.9375rem] font-semibold leading-5.5">
        {title}
      </h2>
      <ul>{children}</ul>
    </section>
  );
}

function TaskRow({ task, now, onStatus }: { task: NoteTask; now: Date; onStatus: (status: NoteTask["status"]) => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const done = task.status === "DONE";

  async function toggle() {
    setBusy(true);
    await onStatus(done ? "TODO" : "DONE");
    setBusy(false);
  }

  return (
    <li className={cn(rowClass, "min-h-12.5 py-2.25")}>
      {/* 22 px as drawn, and 44 to a finger. The name starts with the words a sighted person would say, as in the list of tasks. */}
      <button
        type="button"
        aria-pressed={done}
        aria-label={`${done ? "Done" : "Mark done"}: ${task.title}`}
        disabled={busy}
        onClick={() => void toggle()}
        className="group/done relative z-10 -m-2.75 grid h-11 w-11 shrink-0 place-items-center rounded-full outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-60"
      >
        <span
          aria-hidden="true"
          className={cn(
            "grid h-5.5 w-5.5 place-items-center rounded-full border-[1.75px] transition-colors",
            done
              ? "border-success bg-success text-success-ink"
              : "border-muted text-transparent group-hover/done:border-success group-hover/done:bg-success-soft group-hover/done:text-success",
          )}
        >
          <Check className="h-3.25 w-3.25" strokeWidth={3.2} />
        </span>
      </button>
      <div className="min-w-0 flex-1">
        <Link href={`/tasks?task=${task.id}`} className={cn(rowLinkClass, done && "text-muted line-through")}>
          {task.title}
        </Link>
        {task.dueDate || task.project ? (
          <span className="mt-px flex min-w-0 items-center gap-1.5 text-[0.8125rem] leading-4.5 text-muted">
            {task.dueDate ? <span className={cn("shrink-0", !done && DUE_CLASS[dueTone(task.dueDate, now)])}>{dueLabel(task.dueDate, now)}</span> : null}
            {task.project ? (
              <span className="flex min-w-0 items-center gap-1.25">
                <span aria-hidden="true" className="h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: projectColor(task.project) }} />
                <span className="truncate">{task.project.name}</span>
              </span>
            ) : null}
          </span>
        ) : null}
      </div>
    </li>
  );
}

function NoteRow({ children }: { children: ReactNode }) {
  return (
    <li className={cn(rowClass, "min-h-12.5 py-2.25")}>
      <FileText aria-hidden="true" className="h-4.5 w-5.5 shrink-0 text-muted" />
      {children}
    </li>
  );
}

async function saveTaskStatus(id: string, status: NoteTask["status"]) {
  const response = await fetch("/api/tasks/bulk", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ids: [id], change: { status } }),
  });
  if (response.ok) return;
  const body = (await response.json().catch(() => null)) as { error?: string } | null;
  throw new Error(body?.error ?? "Could not change the task.");
}

/** Under the text of a note's page (#782): the tasks made from it, the notes it links to, and the ones that link to it. */
export function NoteCards({ connections, onOpenNote, onMakeNote }: { connections: NoteConnections; onOpenNote: (id: string) => void; onMakeNote: (title: string) => void }) {
  const { links, setTaskStatus } = connections;
  if (!links) return null;
  const now = new Date();

  /** Shows the change at once, and takes it back if it can't be saved. */
  async function change(task: NoteTask, status: NoteTask["status"], withUndo = true) {
    setTaskStatus(task.id, status);
    try {
      await saveTaskStatus(task.id, status);
      notifyWorkspaceChanged();
      if (status === "DONE" && withUndo) {
        toast.success("Task completed", { description: task.title, action: { label: "Undo", onClick: () => void change({ ...task, status }, task.status, false) } });
      }
    } catch (error) {
      setTaskStatus(task.id, task.status);
      toast.error(error instanceof Error && !(error instanceof TypeError) ? error.message : "Could not change the task.");
    }
  }

  return (
    <>
      {links.tasks.length ? (
        <Card title="Tasks from this note">
          {links.tasks.map((task) => (
            <TaskRow key={task.id} task={task} now={now} onStatus={(status) => change(task, status)} />
          ))}
        </Card>
      ) : null}
      {links.links.length ? (
        <Card title="Links">
          {links.links.map(({ title, note }) => (
            <NoteRow key={title}>
              {note ? (
                <button type="button" onClick={() => onOpenNote(note.id)} className={rowLinkClass}>
                  {note.title}
                </button>
              ) : (
                <>
                  <span className="min-w-0 flex-1 truncate text-[0.96875rem] leading-5.25 text-muted">{title}</span>
                  <button
                    type="button"
                    onClick={() => onMakeNote(title)}
                    aria-label={`Create the note ${title}`}
                    className="-my-1.5 inline-flex h-11 shrink-0 items-center gap-1 rounded-lg px-2 text-[0.875rem] font-[550] text-accent outline-none hover:bg-accent-soft focus-visible:ring-2 focus-visible:ring-accent"
                  >
                    <Plus aria-hidden="true" className="h-4 w-4" />
                    Create
                  </button>
                </>
              )}
            </NoteRow>
          ))}
        </Card>
      ) : null}
      {links.backlinks.length ? (
        <Card title="Linked from">
          {links.backlinks.map((note) => (
            <NoteRow key={note.id}>
              <button type="button" onClick={() => onOpenNote(note.id)} className={rowLinkClass}>
                {note.title.trim() || "Untitled note"}
              </button>
            </NoteRow>
          ))}
        </Card>
      ) : null}
    </>
  );
}
