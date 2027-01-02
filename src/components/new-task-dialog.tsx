"use client";

import { CalendarDays, ChevronDown, ChevronRight, Flag, Repeat, Tag, UserRound } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useEffectEvent, useRef, useState, type FormEvent, type ReactNode } from "react";
import { DictateButton, DictationPanel, DictationStatus, useDictation } from "@/components/dictation";
import { SessionEndedText } from "@/components/session-ended-text";
import { DueDatePicker, dueDayName } from "@/components/tasks/due-date-picker";
import { LabelChip } from "@/components/tasks/label-chip";
import { LabelPicker } from "@/components/tasks/label-picker";
import { loadLabels, scopeKeyFor, useLabels } from "@/components/tasks/label-store";
import { loadProjectMembers } from "@/components/tasks/load-members";
import { MemberAvatar } from "@/components/tasks/member-avatar";
import { PriorityBadge } from "@/components/tasks/priority-badge";
import { PropertyPicker } from "@/components/tasks/property-picker";
import { recurrenceLabels, statusLabels, type Member, type Recurrence, type TaskStatus } from "@/components/tasks/types";
import { uiButtonClass, uiPrimaryButtonClass } from "@/components/ui";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { toast } from "@/components/ui/toaster";
import { cn } from "@/lib/cn";
import { keepAboveKeyboard } from "@/lib/keyboard-inset";
import { dropDraft, keepDraft, readDraft, useDraftClaim } from "@/lib/local-drafts";
import { keptNewTask, NEW_TASK_BOX, type KeptNewTask } from "@/lib/local-drafts-core";
import { PRIORITY_MENU_ORDER, priorityLabels, type Priority } from "@/lib/priority";
import { projectColor } from "@/lib/project-color";
import { sectionColorStyle, sortSections, type Section } from "@/lib/sections";
import { TASK_TITLE_MAX } from "@/lib/task-history";
import { notifyWorkspaceChanged, openGuestSignupFor, TASK_CREATED_EVENT, type NewTaskDraft } from "@/lib/workspace-events";

type ProjectOption = { id: string; name: string; color: string | null; status?: string; sections?: Section[] };

/**
 * The header's Project and Section buttons (#652). On a phone the project's name gives way first
 * (`min-w-0` lets its button shrink below the name's width), so the section and "New task" stay on screen.
 */
const headerButtonClass =
  "inline-flex h-7 min-w-0 items-center gap-1.5 rounded-lg border border-line bg-surface px-2 text-xs font-medium outline-none hover:border-accent focus-visible:ring-2 focus-visible:ring-accent";

/** A property's button, a little taller on a phone, where a thumb taps it (#667). */
const chipClass =
  "inline-flex h-8 items-center gap-1.5 rounded-lg border border-line bg-surface px-2.5 text-[0.8125rem] text-ink outline-none transition-colors hover:border-accent focus-visible:ring-2 focus-visible:ring-accent disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:border-line max-sm:h-9 max-sm:px-3 [&_svg]:h-4 [&_svg]:w-4 [&_svg]:shrink-0";

function Chip({ icon, empty, children, ...props }: { icon: ReactNode; empty: boolean; children: ReactNode } & React.ComponentProps<"button">) {
  return (
    <button type="button" className={cn(chipClass, empty && "text-muted")} {...props}>
      {icon}
      {children}
    </button>
  );
}

function StatusDot({ status }: { status: TaskStatus }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "h-3.5 w-3.5 shrink-0 rounded-full border-[1.5px]",
        status === "DONE" ? "border-success bg-success" : status === "IN_PROGRESS" ? "border-warning" : "border-muted",
      )}
    />
  );
}

/**
 * Creating a task (#362, design 3A, as the owner chose it on November 6): one
 * pop-up for the sidebar's New task, the N shortcut, the command palette, the
 * Tasks page and a phone's +. A title of any length, a description, then a
 * button for each property; every one can stay empty. A first click outside an
 * open menu closes only the menu; another click outside closes the pop-up.
 *
 * On a phone it's a sheet from the bottom of the screen, over the dimmed page
 * (#667). The keyboard pushes it up, so the title, the properties and Create
 * task all stay in sight above it (`keepAboveKeyboard`).
 *
 * What's written stays in the browser until the task is created (#619): a
 * page that goes away with the pop-up open (the tab closed or reloaded, the
 * session ended) opens it again with everything, and closing it with Esc or a
 * click outside keeps it for the next New task. Cancel drops it. One tab of a
 * browser keeps it at a time.
 */
export function NewTaskDialog({
  open,
  onOpenChange,
  draft,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  draft?: NewTaskDraft;
}) {
  const router = useRouter();
  const titleRef = useRef<HTMLTextAreaElement>(null);
  const descriptionRef = useRef<HTMLTextAreaElement>(null);
  const [projects, setProjects] = useState<ProjectOption[]>([]);
  const [members, setMembers] = useState<{ projectId: string; list: Member[] } | null>(null);
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [status, setStatus] = useState<TaskStatus>("TODO");
  const [priority, setPriority] = useState<Priority>("NONE");
  const [projectId, setProjectId] = useState("");
  // A section of the project (#652): picked here, or the one its "New task in …" started in.
  const [sectionId, setSectionId] = useState("");
  const [assigneeId, setAssigneeId] = useState("");
  const [labelIds, setLabelIds] = useState<string[]>([]);
  const [dueDate, setDueDate] = useState("");
  const [recurrence, setRecurrence] = useState<Recurrence>("NONE");
  const [createMore, setCreateMore] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Creating failed because the session ended (#619): it says so, with a way to log in again.
  const [sessionEnded, setSessionEnded] = useState(false);
  const [openedWith, setOpenedWith] = useState<string | null>(null);
  const allLabels = useLabels();

  // The browser's copy of what's written (#619): `keeping` once this tab holds it, `restored` while the
  // fields show what it brought back. Cancel and Create task drop it as the pop-up closes.
  const { claim, release } = useDraftClaim(NEW_TASK_BOX);
  const [keeping, setKeeping] = useState(false);
  const [restored, setRestored] = useState(false);
  const dropOnClose = useRef(false);

  function startFrom(start: NewTaskDraft | undefined) {
    setTitle("");
    setDescription("");
    setStatus("TODO");
    setPriority("NONE");
    setProjectId(start?.projectId ?? "");
    setSectionId(start?.projectId ? (start.sectionId ?? "") : "");
    setAssigneeId("");
    setLabelIds([]);
    setDueDate("");
    setRecurrence("NONE");
    setError(null);
    setSessionEnded(false);
    setRestored(false);
  }

  // Each time it opens, it starts from its draft: empty, or in the project it was opened from.
  const openKey = open ? JSON.stringify(draft ?? {}) : null;
  if (openKey !== openedWith) {
    setOpenedWith(openKey);
    if (openKey !== null) startFrom(draft);
  }

  // Unless this browser kept what was written last time, which comes back.
  const restore = useEffectEvent((kept: KeptNewTask) => {
    setTitle(kept.title.slice(0, TASK_TITLE_MAX));
    setDescription(kept.description);
    setStatus(kept.status in statusLabels ? (kept.status as TaskStatus) : "TODO");
    setPriority(kept.priority in priorityLabels ? (kept.priority as Priority) : "NONE");
    setProjectId(kept.projectId);
    setSectionId(kept.projectId ? (kept.sectionId ?? "") : "");
    setAssigneeId(kept.projectId ? kept.assigneeId : "");
    setLabelIds(kept.labelIds);
    setDueDate(kept.dueDate);
    setRecurrence(kept.recurrence in recurrenceLabels ? (kept.recurrence as Recurrence) : "NONE");
    setRestored(true);
  });
  useEffect(() => {
    if (!open) return;
    dropOnClose.current = false;
    let cancelled = false;
    void claim().then((mine) => {
      // Open in another tab of this browser: this one works as before, keeping nothing.
      if (cancelled || !mine) return;
      const kept = readDraft(NEW_TASK_BOX, keptNewTask);
      if (kept) restore(kept);
      setKeeping(true);
    });
    return () => {
      cancelled = true;
      setKeeping(false);
      release();
    };
  }, [open, claim, release]);

  // The page went away with the pop-up open, so this one opens it again (when no other tab has).
  const reopen = useEffectEvent(() => onOpenChange(true));
  useEffect(() => {
    if (!readDraft(NEW_TASK_BOX, keptNewTask)?.open) return;
    let cancelled = false;
    void claim().then((mine) => {
      if (!cancelled && mine) reopen();
    });
    return () => {
      cancelled = true;
    };
  }, [claim]);

  // Every change is kept, with whether the pop-up is open; closing it with Esc or a click outside keeps it.
  useEffect(() => {
    if (!keeping) return;
    if (!open && dropOnClose.current) {
      dropDraft(NEW_TASK_BOX);
      return;
    }
    if (!title.trim() && !description.trim()) {
      dropDraft(NEW_TASK_BOX);
      return;
    }
    const kept: KeptNewTask = { title, description, status, priority, projectId, sectionId, assigneeId, labelIds, dueDate, recurrence, open };
    keepDraft(NEW_TASK_BOX, kept);
  }, [keeping, open, title, description, status, priority, projectId, sectionId, assigneeId, labelIds, dueDate, recurrence]);

  // Its words go in the description (#796).
  const dictation = useDictation([{ box: descriptionRef, change: setDescription }]);
  const stopListening = useEffectEvent(dictation.cancel);
  useEffect(() => {
    if (open) return () => stopListening();
  }, [open]);

  /** Esc or a click outside, which keeps what was written, and what was being said too. */
  function onDialogChange(next: boolean) {
    if (!next) dictation.leave();
    onOpenChange(next);
  }

  /** Discard: what was brought back goes, and the pop-up starts over. */
  function discardRestored() {
    startFrom(draft);
    titleRef.current?.focus();
  }

  /** Cancel, or the task created: nothing to keep. */
  function closeAndDrop() {
    dropOnClose.current = true;
    onOpenChange(false);
  }

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    async function loadOptions() {
      const response = await fetch("/api/projects").catch(() => null);
      if (!cancelled && response?.ok) setProjects((await response.json()) as ProjectOption[]);
      await loadLabels();
    }
    void loadOptions();
    return () => {
      cancelled = true;
    };
  }, [open]);

  useEffect(() => {
    if (!open || !projectId) return;
    let cancelled = false;
    void loadProjectMembers(projectId).then((list) => {
      if (!cancelled) setMembers({ projectId, list });
    });
    return () => {
      cancelled = true;
    };
  }, [open, projectId]);

  const editableProjects = projects.filter((project) => project.status !== "ARCHIVED");
  const project = projects.find((item) => item.id === projectId) ?? null;
  // Once the project has sections (#650), a Section button beside it offers them (#652).
  const projectSections = sortSections(project?.sections ?? []);
  const section = projectSections.find((item) => item.id === sectionId) ?? null;
  const memberList = projectId && members?.projectId === projectId ? members.list : [];
  const assignee = memberList.find((member) => member.id === assigneeId) ?? null;
  const chosenLabels = (allLabels ?? []).filter((label) => labelIds.includes(label.id));

  function chooseProject(next: string) {
    // Sections, assignees and labels belong to a project, so a new project starts without them.
    setProjectId(next);
    setSectionId("");
    setAssigneeId("");
    setLabelIds([]);
  }

  async function submit(event?: FormEvent) {
    event?.preventDefault();
    const name = title.replace(/\s+/g, " ").trim();
    if (!name) {
      setError("Give the task a title.");
      titleRef.current?.focus();
      return;
    }
    if (saving) return;
    // What's being said goes with the task: it's in the box at once, and in `description` only from the next render on.
    dictation.leave();
    const details = descriptionRef.current?.value ?? description;
    setSaving(true);
    setError(null);
    setSessionEnded(false);
    try {
      const response = await fetch("/api/tasks", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: name,
          description: details.trim(),
          status,
          priority,
          dueDate: dueDate || undefined,
          recurrence,
          projectId: projectId || undefined,
          // A section the loaded project no longer has, such as a kept one deleted since, is left out;
          // before the projects load, the server checks it.
          sectionId: projectId && sectionId && (!project || section) ? sectionId : undefined,
          assigneeId: projectId && assigneeId ? assigneeId : undefined,
          labelIds: labelIds.filter((id) => !allLabels || allLabels.some((label) => label.id === id)),
        }),
      });
      const body = (await response.json().catch(() => null)) as { id?: string; error?: string } | null;
      if (response.status === 401) {
        // The browser keeps what's written, and this pop-up opens again after logging in (#619).
        setSessionEnded(true);
        return;
      }
      if (!response.ok || !body?.id) {
        // A guest past their tasks gets the sign-up pop-up in place of this one (#458), which keeps what's written.
        if (openGuestSignupFor(body)) {
          onOpenChange(false);
          return;
        }
        setError(body?.error ?? "Could not create the task. Try again.");
        return;
      }
      notifyWorkspaceChanged();
      window.dispatchEvent(new Event(TASK_CREATED_EVENT));
      const taskId = body.id;
      toast.success("Task created", {
        description: name,
        action: { label: "Open", onClick: () => router.push(`/tasks/${taskId}`) },
      });
      if (createMore) {
        // Keep the properties for the next one; clear what's written.
        setTitle("");
        setDescription("");
        setRestored(false);
        titleRef.current?.focus();
      } else {
        closeAndDrop();
      }
    } catch {
      setError("Could not create the task. Check your connection and try again.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onDialogChange}>
      <DialogContent
        ref={keepAboveKeyboard}
        hideClose
        aria-describedby="new-task-hint"
        onKeyDown={(event) => {
          if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
            event.preventDefault();
            void submit();
          }
        }}
        // One minmax(0, 1fr) column: an auto one would grow to the header's width and push the pop-up off a phone's screen.
        // On a phone, a sheet across the bottom that rides on the keyboard and fits above it (#667); a column, so only
        // the middle scrolls when there's little room.
        className={cn(
          "top-[10vh] max-h-[80vh] max-w-2xl translate-y-0 grid-cols-1 gap-0 p-0",
          "max-sm:inset-x-0 max-sm:top-auto max-sm:bottom-[var(--keyboard-inset,0px)] max-sm:flex max-sm:max-h-[calc(var(--visible-height,100dvh)_-_1rem)] max-sm:w-full max-sm:max-w-full max-sm:translate-x-0 max-sm:flex-col max-sm:overflow-hidden max-sm:rounded-b-none max-sm:border-x-0 max-sm:border-b-0 max-sm:transition-[bottom] max-sm:duration-200 max-sm:ease-out max-sm:data-[state=open]:animate-[ui-slide-in-bottom_220ms_ease-out]",
        )}
      >
        <form onSubmit={submit} className="flex min-h-0 flex-col">
          <span aria-hidden="true" className="mx-auto mt-2 h-1 w-9 shrink-0 rounded-full bg-line sm:hidden" />
          <div className="flex items-center gap-1.5 px-4 pt-4 max-sm:pt-3 sm:px-5">
            <PropertyPicker
              modal
              label="Add to project"
              value={projectId}
              options={[
                { value: "", label: "No project", icon: <span aria-hidden="true" className="h-2.5 w-2.5 shrink-0 rounded-full border-[1.5px] border-dashed border-muted" /> },
                ...editableProjects.map((item) => ({
                  value: item.id,
                  label: item.name,
                  icon: <span aria-hidden="true" className="h-2.5 w-2.5 shrink-0 rounded-[3px]" style={{ backgroundColor: projectColor(item) }} />,
                })),
              ]}
              onSelect={chooseProject}
            >
              <button
                type="button"
                className={cn(headerButtonClass, "max-w-56")}
              >
                <span className="sr-only">Project: </span>
                <span
                  aria-hidden="true"
                  className={cn("h-2.5 w-2.5 shrink-0 rounded-[3px]", !project && "rounded-full border-[1.5px] border-dashed border-muted")}
                  style={project ? { backgroundColor: projectColor(project) } : undefined}
                />
                <span className="truncate">{project?.name ?? "Add project"}</span>
                <ChevronDown aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-muted" />
              </button>
            </PropertyPicker>
            <ChevronRight aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-muted" />
            {projectSections.length ? (
              <>
                <PropertyPicker
                  modal
                  label="Add to section"
                  value={section?.id ?? ""}
                  options={[
                    { value: "", label: "No section", icon: <span aria-hidden="true" className="h-2.5 w-2.5 shrink-0 rounded-[3px] border-[1.5px] border-dashed border-muted" /> },
                    ...projectSections.map((item) => ({
                      value: item.id,
                      label: item.name,
                      icon: <span aria-hidden="true" className="h-2.5 w-2.5 shrink-0 rounded-[3px]" style={{ backgroundColor: sectionColorStyle(item.color).color }} />,
                    })),
                  ]}
                  onSelect={setSectionId}
                >
                  {/* It keeps its size, up to 40% of the row on a phone, and the project's name gives way. */}
                  <button type="button" className={cn(headerButtonClass, "max-w-44 shrink-0 max-sm:max-w-[40%]")}>
                    <span className="sr-only">Section: </span>
                    <span
                      aria-hidden="true"
                      className={cn("h-2.5 w-2.5 shrink-0 rounded-[3px]", !section && "border-[1.5px] border-dashed border-muted")}
                      style={section ? { backgroundColor: sectionColorStyle(section.color).color } : undefined}
                    />
                    <span className={cn("truncate", !section && "text-muted")}>{section?.name ?? "No section"}</span>
                    <ChevronDown aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-muted" />
                  </button>
                </PropertyPicker>
                <ChevronRight aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-muted" />
              </>
            ) : null}
            <DialogTitle className="shrink-0 text-xs font-medium text-muted">New task</DialogTitle>
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto px-4 sm:px-5">
            {restored ? (
              <p className="mt-3 flex flex-wrap items-center gap-x-2 text-[0.8125rem] text-muted">
                Restored the task you were writing.
                <button type="button" onClick={discardRestored} className="font-semibold text-accent underline-offset-2 hover:underline">
                  Discard
                </button>
              </p>
            ) : null}
            <label htmlFor="new-task-title" className="sr-only">
              Title
            </label>
            <textarea
              id="new-task-title"
              ref={titleRef}
              value={title}
              onChange={(event) => {
                setTitle(event.target.value);
                setRestored(false);
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.shiftKey && !event.ctrlKey && !event.metaKey) {
                  event.preventDefault();
                  document.getElementById("new-task-description")?.focus();
                }
              }}
              rows={1}
              maxLength={TASK_TITLE_MAX}
              autoFocus
              // A phone's Enter key says Next: it goes on to the description.
              enterKeyHint="next"
              placeholder="Task title"
              className="mt-3 block w-full resize-none bg-transparent text-xl font-semibold leading-snug text-ink outline-none [field-sizing:content] placeholder:font-medium placeholder:text-muted"
            />
            <label htmlFor="new-task-description" className="sr-only">
              Description
            </label>
            <div className="mt-2 flex items-start max-sm:mt-1">
              <textarea
                id="new-task-description"
                ref={descriptionRef}
                value={description}
                onChange={(event) => {
                  setDescription(event.target.value);
                  setRestored(false);
                }}
                rows={2}
                placeholder="Add a description…"
                // One line to start with on a phone, where the keyboard leaves little room; it grows as it's written.
                className="block min-h-20 min-w-0 flex-1 resize-none bg-transparent text-[0.9375rem] leading-6 text-ink outline-none [field-sizing:content] placeholder:text-muted max-sm:min-h-0 max-sm:text-base"
              />
              {/* Beside the first line, without making it taller: drawn 36 px, and 44 to a finger. It stays in sight while a long description scrolls. */}
              <DictateButton dictation={dictation} className="sticky top-0 -my-1.5 -mr-2 h-9 w-9 after:absolute after:-inset-1" />
            </div>
            <DialogDescription id="new-task-hint" className="sr-only">
              Add a title, then set any of the properties below; every one can stay empty.
            </DialogDescription>

            <div className="flex flex-wrap gap-1.5 pb-4 pt-2" role="group" aria-label="Task details">
              <PropertyPicker
                modal
                label="Change status"
                value={status}
                options={(Object.keys(statusLabels) as TaskStatus[]).map((value) => ({ value, label: statusLabels[value], icon: <StatusDot status={value} /> }))}
                onSelect={setStatus}
              >
                <Chip icon={<StatusDot status={status} />} empty={false} aria-label={`Status: ${statusLabels[status]}`}>
                  {statusLabels[status]}
                </Chip>
              </PropertyPicker>

              <PropertyPicker
                modal
                label="Change priority"
                value={priority}
                options={PRIORITY_MENU_ORDER.map((value) => ({ value, label: priorityLabels[value] }))}
                onSelect={setPriority}
              >
                <Chip icon={<Flag />} empty={priority === "NONE"} aria-label={`Priority: ${priorityLabels[priority]}`}>
                  {priority === "NONE" ? "Priority" : <PriorityBadge priority={priority} full />}
                </Chip>
              </PropertyPicker>

              {/* Without a project the picker says why it's empty, instead of a disabled button. */}
              <PropertyPicker
                modal
                label="Assign to"
                heading={project ? `Members of ${project.name}` : undefined}
                value={assigneeId}
                options={
                  projectId
                    ? [
                        { value: "", label: "Unassigned", icon: <UserRound /> },
                        ...memberList.map((member) => ({ value: member.id, label: member.name, icon: <MemberAvatar id={member.id} name={member.name} /> })),
                      ]
                    : []
                }
                emptyText={projectId ? "No member matches." : "Add a project first: people are assigned within a project."}
                onSelect={setAssigneeId}
              >
                {assignee ? (
                  // Named by its text, not an aria-label: axe counts the avatar's hidden initial as visible text.
                  <Chip icon={<MemberAvatar id={assignee.id} name={assignee.name} />} empty={false}>
                    <span className="sr-only">Assignee: </span>
                    {assignee.name}
                  </Chip>
                ) : (
                  <Chip icon={<UserRound />} empty aria-label="Assignee: Unassigned">
                    Assignee
                  </Chip>
                )}
              </PropertyPicker>

              <LabelPicker modal scope={scopeKeyFor(projectId)} scopeName={project?.name ?? "Personal"} selectedIds={labelIds} onChange={setLabelIds}>
                <Chip icon={<Tag />} empty={!chosenLabels.length}>
                  {chosenLabels.length ? (
                    <span className="flex items-center gap-1">
                      <span className="sr-only">Labels: </span>
                      {chosenLabels.slice(0, 2).map((label) => (
                        <LabelChip key={label.id} label={label} className="h-5 border-0 bg-transparent px-0" />
                      ))}
                      {chosenLabels.length > 2 ? <span className="text-xs text-muted">+{chosenLabels.length - 2}</span> : null}
                    </span>
                  ) : (
                    "Labels"
                  )}
                </Chip>
              </LabelPicker>

              <DueDatePicker modal value={dueDate} onChange={(key) => setDueDate(key ?? "")}>
                <Chip icon={<CalendarDays />} empty={!dueDate} aria-label={`Due date: ${dueDate ? dueDayName(dueDate) : "none"}`}>
                  {dueDate ? dueDayName(dueDate) : "Due date"}
                </Chip>
              </DueDatePicker>

              <PropertyPicker
                modal
                label="Repeat"
                value={recurrence}
                options={(Object.keys(recurrenceLabels) as Recurrence[]).map((value) => ({ value, label: recurrenceLabels[value] }))}
                onSelect={setRecurrence}
              >
                <Chip icon={<Repeat />} empty={recurrence === "NONE"} aria-label={`Repeat: ${recurrenceLabels[recurrence]}`}>
                  {recurrence === "NONE" ? "Repeat" : recurrenceLabels[recurrence]}
                </Chip>
              </PropertyPicker>
            </div>
            {sessionEnded ? (
              <p role="alert" className="pb-3 text-sm text-danger">
                <SessionEndedText action="create the task" />
              </p>
            ) : error ? (
              <p role="alert" className="pb-3 text-sm text-danger">
                {error}
              </p>
            ) : null}
          </div>

          <DictationPanel dictation={dictation} className="mx-3 mb-2 mt-1 sm:mx-5 sm:mb-3" />
          <DictationStatus dictation={dictation} />
          {/* On a phone, room for the home bar unless the keyboard covers it. On the narrowest phones the buttons take a
              row of their own rather than squeeze their words onto two lines. */}
          <div className="flex flex-wrap items-center gap-2 border-t border-line px-4 py-3 max-sm:pb-[max(0.75rem,calc(env(safe-area-inset-bottom)_-_var(--keyboard-inset,0px)))] sm:px-5">
            <label className="inline-flex cursor-pointer items-center gap-2 whitespace-nowrap text-[0.8125rem] text-muted">
              <input type="checkbox" checked={createMore} onChange={(event) => setCreateMore(event.target.checked)} className="peer sr-only" />
              <span
                aria-hidden="true"
                className="relative h-[1.125rem] w-8 rounded-full bg-line transition-colors after:absolute after:left-0.5 after:top-0.5 after:h-3.5 after:w-3.5 after:rounded-full after:bg-white after:transition-[left] peer-checked:bg-accent peer-checked:after:left-4 peer-focus-visible:ring-2 peer-focus-visible:ring-accent"
              />
              Create more
            </label>
            <div className="ml-auto flex items-center gap-2">
              <button type="button" onClick={closeAndDrop} disabled={saving} className={cn(uiButtonClass, "whitespace-nowrap px-3 py-1.5 max-sm:h-10 max-sm:px-4")}>
                Cancel
              </button>
              <button type="submit" disabled={saving} className={cn(uiPrimaryButtonClass, "whitespace-nowrap px-3 py-1.5 max-sm:h-10 max-sm:px-4")}>
                {saving ? "Creating…" : "Create task"}
                {/* Full-strength text: a faded hint on the accent fails contrast. */}
                <kbd aria-hidden="true" className="hidden rounded border border-current/40 px-1 font-mono text-2xs sm:inline">
                  Ctrl ↵
                </kbd>
              </button>
            </div>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
