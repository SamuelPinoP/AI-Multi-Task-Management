"use client";

import { CalendarDays, Flag, FolderInput, Info, Plus, Tag, UserRound, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useEffectEvent, useRef, useState, type FormEvent, type ReactNode } from "react";
import { DueDatePicker } from "@/components/tasks/due-date-picker";
import { LabelPicker } from "@/components/tasks/label-picker";
import { loadLabels, scopeKeyFor, useLabels } from "@/components/tasks/label-store";
import { loadProjectMembers } from "@/components/tasks/load-members";
import { MemberAvatar } from "@/components/tasks/member-avatar";
import { PropertyPicker } from "@/components/tasks/property-picker";
import type { Member } from "@/components/tasks/types";
import { uiPrimaryButtonClass } from "@/components/ui";
import { toast } from "@/components/ui/toaster";
import { cn } from "@/lib/cn";
import { isPressingPriority, PRIORITY_MENU_ORDER, priorityLabels, type Priority } from "@/lib/priority";
import { projectColor } from "@/lib/project-color";
import { parseQuickAdd, type QuickAddKind, type QuickAddResult } from "@/lib/quick-add-parse";
import { TASK_TITLE_MAX } from "@/lib/task-history";
import { sectionColorStyle, type Section } from "@/lib/sections";
import { notifyWorkspaceChanged, openGuestSignupFor, openNewTask, QUICK_ADD_IN_PROJECT_EVENT, type NewTaskDraft, type QuickAddTarget } from "@/lib/workspace-events";

export const QUICK_ADD_INPUT_ID = "quick-add-input";

type QuickAddProps = {
  /** Called with the new item's id and the typed text, for pages that hold their own list. */
  onAdded?: (id: string, text: string) => void;
  /** Skip the success toast (for pages that open the new item right away). */
  quiet?: boolean;
  placeholder?: string;
  /** The input's accessible name. */
  label?: string;
  /** Where to POST; the typed text is sent as `field`. */
  endpoint?: string;
  field?: string;
  successMessage?: string;
  /** Where the toast's Edit action goes for the new item. */
  editHref?: (id: string) => string;
  /**
   * "box" (default) is a rounded box with icon buttons. "row" is the Tasks page's full-width row
   * (#520), whose buttons say what they are from 640px, so "Due date" isn't mistaken for a calendar.
   * "sheet" fills the phone's add sheet (#521, design 2A): a big field, the buttons as named chips,
   * then More details and Add task.
   */
  variant?: "box" | "row" | "sheet";
  /** The field's id; a page with two quick adds (the Tasks page's row and its phone sheet) gives each its own. */
  inputId?: string;
  /** A project picked from the start, as a project's + picks it: "" for no project. */
  initialProjectId?: string;
  /** A section of that project picked from the start, as a section's "New task in …" picks it (#650). */
  initialSectionId?: string;
  /** The sheet's More details handed what was typed to the full New task form, so the sheet can close. */
  onMoreDetails?: () => void;
};

type ProjectOption = { id: string; name: string; color: string | null; sections?: Section[] };
type ProjectListItem = ProjectOption & { status?: string };

const TASKS_ENDPOINT = "/api/tasks";

/** Values picked with the quick add's buttons (#362); they win over typed codes. An empty string means "none". */
type Picked = { dueDate?: string; projectId?: string; sectionId?: string; priority?: Priority; assigneeId?: string; labelIds?: string[] };

const pickerClass =
  "grid h-8 w-8 shrink-0 place-items-center rounded-lg text-muted outline-none transition-colors hover:bg-surface-hover hover:text-ink focus-visible:ring-2 focus-visible:ring-accent disabled:cursor-not-allowed disabled:opacity-40 [&_svg]:h-4 [&_svg]:w-4";

/** The row's buttons: an icon on phones, the icon and its name from 640px. */
const namedPickerClass =
  "inline-flex h-8 shrink-0 items-center justify-center gap-1.5 rounded-lg px-2 text-[0.8125rem] font-medium text-muted outline-none transition-colors hover:bg-surface-hover hover:text-ink focus-visible:ring-2 focus-visible:ring-accent max-sm:w-8 max-sm:px-0 [&_svg]:h-4 [&_svg]:w-4 [&_svg]:shrink-0";

/** The sheet's buttons (#521): named chips a thumb can hit, 36px tall. */
const sheetPickerClass =
  "inline-flex h-9 shrink-0 items-center gap-1.5 rounded-full border border-line bg-surface px-3.5 text-sm font-semibold text-muted outline-none transition-colors hover:text-ink focus-visible:ring-2 focus-visible:ring-accent [&_svg]:h-3.75 [&_svg]:w-3.75 [&_svg]:shrink-0";

/** A button that puts the cursor in the page's quick add, for empty states that say "Add a task". */
export function QuickAddFocusButton({ className, children }: { className?: string; children: ReactNode }) {
  return (
    <button type="button" onClick={() => document.getElementById(QUICK_ADD_INPUT_ID)?.focus()} className={className}>
      {children}
    </button>
  );
}

/** Projects the user can add tasks to (not archived, not view-only). */
async function fetchTaskProjects(): Promise<ProjectOption[]> {
  try {
    const response = await fetch("/api/projects");
    if (!response.ok) return [];
    const projects = (await response.json()) as ProjectListItem[];
    return projects
      .filter((project) => project.status !== "ARCHIVED")
      .map(({ id, name, color, sections }) => ({ id, name, color, sections }));
  } catch {
    return [];
  }
}

function formatDueChip(value: string) {
  const [year, month, day] = value.split("-").map(Number);
  return new Date(year, month - 1, day).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });
}

/**
 * One-line capture (Home, Tasks, Projects, Notes): type and press Enter. Creates a task by default.
 *
 * For tasks it reads natural language (SMART-01): "Draft slides fri #Capstone !high @Dana"
 * shows chips for the due date, project, priority and assignee before saving.
 */
export function QuickAdd({
  onAdded,
  placeholder,
  label = "Add a task",
  endpoint = TASKS_ENDPOINT,
  field = "title",
  successMessage = "Task added",
  editHref = (id) => `/tasks/${id}`,
  quiet = false,
  variant = "box",
  inputId = QUICK_ADD_INPUT_ID,
  initialProjectId,
  initialSectionId,
  onMoreDetails,
}: QuickAddProps = {}) {
  const router = useRouter();
  const smart = endpoint === TASKS_ENDPOINT && field === "title";
  const named = variant === "row";
  const sheet = variant === "sheet";
  const detailsId = inputId + "-details";
  const inputRef = useRef<HTMLInputElement>(null);
  const [text, setText] = useState("");
  const [saving, setSaving] = useState(false);
  const [ignore, setIgnore] = useState<ReadonlySet<QuickAddKind>>(new Set());
  const [projects, setProjects] = useState<ProjectOption[] | undefined>(undefined);
  const [members, setMembers] = useState<{ projectId: string; list: Member[] } | null>(null);
  const [picked, setPicked] = useState<Picked>(() =>
    initialProjectId !== undefined ? { projectId: initialProjectId, ...(initialProjectId && initialSectionId ? { sectionId: initialSectionId } : {}) } : {},
  );
  const allLabels = useLabels();
  const projectsRequest = useRef<Promise<ProjectOption[]> | null>(null);

  function loadProjects() {
    if (!smart) return Promise.resolve([]);
    projectsRequest.current ??= fetchTaskProjects().then((list) => {
      setProjects(list);
      return list;
    });
    return projectsRequest.current;
  }

  function parse(value: string, projectList = projects, memberList?: Member[]): QuickAddResult {
    return parseQuickAdd(value, { projects: projectList, members: memberList, ignore });
  }

  const first = smart ? parse(text) : null;
  const parsedProjectId = first?.project?.id ?? null;
  // A picked project wins over a typed #project (#362).
  const projectId = picked.projectId !== undefined ? picked.projectId : (parsedProjectId ?? "");
  const loadedMembers = parsedProjectId && members?.projectId === parsedProjectId ? members.list : undefined;
  const parsed = first && loadedMembers ? parse(text, projects, loadedMembers) : first;
  const memberList = projectId && members?.projectId === projectId ? members.list : [];

  useEffect(() => {
    if (!projectId || members?.projectId === projectId) return;
    let cancelled = false;
    void loadProjectMembers(projectId).then((list) => {
      if (!cancelled) setMembers({ projectId, list });
    });
    return () => {
      cancelled = true;
    };
  }, [projectId, members?.projectId]);

  /** The final reading of the text, waiting for projects and members if they're still loading. */
  async function resolve(value: string) {
    const projectList = projects ?? (value.includes("#") ? await loadProjects() : undefined);
    const firstPass = parse(value, projectList);
    if (!firstPass.project || !/(^|\s)@/.test(value)) return firstPass;
    return parse(value, projectList, await loadProjectMembers(firstPass.project.id));
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmed = text.trim();
    if (!trimmed || saving) return;

    setSaving(true);
    try {
      const result = smart ? await resolve(trimmed) : null;
      const title = result?.title ?? trimmed;
      // Picked values win over typed codes; the assignee only counts in the project it belongs to.
      const dueDate = picked.dueDate !== undefined ? picked.dueDate : result?.dueDate;
      const project = picked.projectId !== undefined ? picked.projectId : result?.project?.id;
      const assignee = picked.assigneeId ?? (project && project === result?.project?.id ? result?.assignee?.id : undefined);
      const payload = result
        ? {
            title,
            ...(dueDate ? { dueDate } : {}),
            ...((picked.priority ?? result.priority) ? { priority: picked.priority ?? result.priority } : {}),
            ...(project ? { projectId: project } : {}),
            // A section's + picked it (#650); it only counts in its own project.
            ...(project && picked.sectionId && project === picked.projectId ? { sectionId: picked.sectionId } : {}),
            ...(project && assignee ? { assigneeId: assignee } : {}),
            ...(picked.labelIds?.length ? { labelIds: picked.labelIds } : {}),
          }
        : { [field]: trimmed };
      const response = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const body = (await response.json().catch(() => null)) as { id?: string; error?: string } | null;
      if (!response.ok || !body?.id) {
        // A guest past a limit gets the sign-up pop-up instead (#458).
        if (openGuestSignupFor(body)) return;
        toast.error(body?.error ?? "Could not add it. Try again.");
        return;
      }
      const id = body.id;
      setText("");
      setIgnore(new Set());
      setPicked({});
      notifyWorkspaceChanged();
      onAdded?.(id, title);
      router.refresh();
      if (quiet) return;
      toast.success(successMessage, {
        description: title,
        action: { label: "Edit", onClick: () => router.push(editHref(id)) },
      });
    } catch {
      toast.error("Could not add it. Check your connection and try again.");
    } finally {
      setSaving(false);
    }
  }

  // A project's "New task in …" on the Tasks page picks that project here, and a section's + its section too (#650),
  // and puts the cursor in the box (#520). A box that's hidden, as the Tasks page's row is on phones, where the page
  // opens its sheet instead (#521), leaves it alone.
  const startInProject = useEffectEvent((target: QuickAddTarget | undefined) => {
    const input = inputRef.current;
    if (!input?.checkVisibility()) return;
    // A section added since the projects loaded needs them again, for its name on the chip.
    const sectionId = target?.sectionId;
    if (sectionId && projects && !projects.some((project) => project.sections?.some((section) => section.id === sectionId))) {
      projectsRequest.current = null;
    }
    void loadProjects();
    const projectId = target?.projectId;
    if (projectId !== undefined) {
      setPicked((current) => ({ ...current, projectId, sectionId: (projectId && target?.sectionId) || undefined, assigneeId: undefined, labelIds: undefined }));
    }
    input.focus();
  });
  useEffect(() => {
    if (!smart) return;
    const listener = (event: Event) => startInProject((event as CustomEvent<QuickAddTarget>).detail);
    window.addEventListener(QUICK_ADD_IN_PROJECT_EVENT, listener);
    return () => window.removeEventListener(QUICK_ADD_IN_PROJECT_EVENT, listener);
  }, [smart]);

  // Opened in a project, the sheet names it as soon as the projects load.
  const loadOnOpen = useEffectEvent(() => {
    if (initialProjectId) void loadProjects();
  });
  useEffect(() => loadOnOpen(), []);

  /** The sheet's More details: the full New task form, starting from what's typed and picked here (#521), the section too (#652). */
  function moreDetails() {
    const result = smart ? parse(text.trim()) : null;
    const project = picked.projectId !== undefined ? picked.projectId : result?.project?.id;
    const draft: NewTaskDraft = {
      title: result?.title ?? text.trim(),
      dueDate: (picked.dueDate !== undefined ? picked.dueDate : result?.dueDate) || undefined,
      priority: picked.priority ?? result?.priority ?? undefined,
      projectId: project || undefined,
      sectionId: project && picked.sectionId && project === picked.projectId ? picked.sectionId : undefined,
      assigneeId: project ? (picked.assigneeId ?? (project === result?.project?.id ? result?.assignee?.id : undefined)) : undefined,
      labelIds: picked.labelIds,
    };
    setText("");
    setIgnore(new Set());
    setPicked({});
    onMoreDetails?.();
    openNewTask(draft);
  }

  /** A picker button: an icon with a tooltip in the box, the icon and its name in the row, a named chip in the sheet. */
  function pickerButton(name: string, active: unknown) {
    if (sheet) return { className: cn(sheetPickerClass, Boolean(active) && "border-accent bg-accent-soft text-accent") };
    return named
      ? { className: cn(namedPickerClass, Boolean(active) && "text-accent") }
      : { "aria-label": name, title: name, className: cn(pickerClass, Boolean(active) && "text-accent") };
  }
  const pickerName = (name: string) => (sheet ? <span>{name}</span> : named ? <span className="max-sm:sr-only">{name}</span> : null);

  function keepAsText(kind: QuickAddKind) {
    setIgnore((current) => new Set(current).add(kind));
  }

  function pick(change: Picked) {
    setPicked((current) => ({ ...current, ...change }));
  }

  // What the buttons picked, as chips with a way to clear each.
  const pickedProject = projects?.find((project) => project.id === picked.projectId);
  const pickedMember = memberList.find((member) => member.id === picked.assigneeId);
  const pickedLabels = (allLabels ?? []).filter((label) => picked.labelIds?.includes(label.id));
  const pickedChips: { key: keyof Picked; name: string; value: string; icon: ReactNode }[] = [];
  if (picked.dueDate !== undefined) {
    pickedChips.push({ key: "dueDate", name: "Due", value: picked.dueDate ? formatDueChip(picked.dueDate) : "No due date", icon: <CalendarDays aria-hidden="true" className="h-3.5 w-3.5 text-muted" /> });
  }
  if (picked.projectId !== undefined) {
    pickedChips.push({
      key: "projectId",
      name: "Project",
      // An id whose project hasn't loaded yet shows "…", not "No project".
      value: pickedProject?.name ?? (picked.projectId ? "…" : "No project"),
      icon: <span aria-hidden="true" className="h-2 w-2 rounded-[3px]" style={{ backgroundColor: pickedProject ? projectColor(pickedProject) : "transparent" }} />,
    });
  }
  const pickedSection = picked.sectionId ? pickedProject?.sections?.find((section) => section.id === picked.sectionId) : undefined;
  if (picked.sectionId && picked.projectId) {
    pickedChips.push({
      key: "sectionId",
      name: "Section",
      value: pickedSection?.name ?? "…",
      icon: <span aria-hidden="true" className="h-2 w-2 rounded-full" style={{ backgroundColor: pickedSection ? sectionColorStyle(pickedSection.color).color : "transparent" }} />,
    });
  }
  if (picked.priority) {
    pickedChips.push({ key: "priority", name: "Priority", value: priorityLabels[picked.priority], icon: <Flag aria-hidden="true" className={cn("h-3.5 w-3.5", isPressingPriority(picked.priority) ? "text-danger" : "text-muted")} /> });
  }
  if (picked.assigneeId && pickedMember) {
    pickedChips.push({ key: "assigneeId", name: "Assignee", value: pickedMember.name, icon: <UserRound aria-hidden="true" className="h-3.5 w-3.5 text-muted" /> });
  }
  if (pickedLabels.length) {
    pickedChips.push({ key: "labelIds", name: "Labels", value: pickedLabels.map((label) => label.name).join(", "), icon: <Tag aria-hidden="true" className="h-3.5 w-3.5 text-muted" /> });
  }
  const overridden = new Set<QuickAddKind>([
    ...(picked.dueDate !== undefined ? (["date"] as const) : []),
    ...(picked.projectId !== undefined ? (["project", "assignee"] as const) : []),
    ...(picked.priority ? (["priority"] as const) : []),
    ...(picked.assigneeId ? (["assignee"] as const) : []),
  ]);

  const chips: { kind: QuickAddKind; name: string; source: string; icon: ReactNode; value: string; tone?: string }[] = [];
  if (parsed?.dueDate && parsed.dueText) {
    chips.push({
      kind: "date",
      name: "Due",
      source: parsed.dueText,
      icon: <CalendarDays aria-hidden="true" className="h-3.5 w-3.5 text-muted" />,
      value: formatDueChip(parsed.dueDate),
    });
  }
  if (parsed?.project && parsed.projectText) {
    const color = projectColor(projects?.find((project) => project.id === parsed.project?.id) ?? { id: parsed.project.id, color: null });
    chips.push({
      kind: "project",
      name: "Project",
      source: parsed.projectText,
      icon: <span aria-hidden="true" className="h-2 w-2 rounded-[3px]" style={{ backgroundColor: color }} />,
      value: parsed.project.name,
    });
  }
  if (parsed?.priority && parsed.priorityText) {
    chips.push({
      kind: "priority",
      name: "Priority",
      source: parsed.priorityText,
      icon: <Flag aria-hidden="true" className={cn("h-3.5 w-3.5", isPressingPriority(parsed.priority) ? "text-danger" : "text-muted")} />,
      value: priorityLabels[parsed.priority],
      tone: isPressingPriority(parsed.priority) ? "border-danger/35 text-danger" : undefined,
    });
  }
  if (parsed?.assignee && parsed.assigneeText) {
    chips.push({
      kind: "assignee",
      name: "Assignee",
      source: parsed.assigneeText,
      icon: <UserRound aria-hidden="true" className="h-3.5 w-3.5 text-muted" />,
      value: parsed.assignee.name,
    });
  }
  const typedChips = chips.filter((chip) => !overridden.has(chip.kind));
  const hints = parsed?.hints ?? [];
  const showDetails = smart && ((text.trim() !== "" && (typedChips.length > 0 || hints.length > 0)) || pickedChips.length > 0);

  return (
    <form
      onSubmit={handleSubmit}
      // One minmax(0, 1fr) column: an auto column would grow to the row's one-line width and widen the page on phones (#288).
      className={cn(
        "grid grid-cols-[minmax(0,1fr)] transition-colors",
        sheet
          ? "gap-3"
          : named
            ? "gap-1.5 border-b border-line bg-surface px-4 py-2 focus-within:border-b-accent/60 sm:px-6"
            : "gap-2 rounded-xl border border-line bg-surface px-3 py-2 focus-within:border-accent focus-within:ring-4 focus-within:ring-accent-soft",
      )}
    >
      {/* On phones the buttons take a row of their own, so the text keeps the full width. The sheet stacks them. */}
      <div className={sheet ? "grid grid-cols-[minmax(0,1fr)] gap-3" : "flex flex-wrap items-center gap-x-2.5 gap-y-1"}>
        {sheet ? null : <Plus aria-hidden="true" className="h-4 w-4 shrink-0 text-accent" />}
        <label htmlFor={inputId} className="sr-only">
          {label}
        </label>
        <input
          ref={inputRef}
          id={inputId}
          value={text}
          onChange={(event) => {
            setText(event.target.value);
            if (!event.target.value.trim()) setIgnore(new Set());
          }}
          onFocus={() => void loadProjects()}
          placeholder={placeholder ?? (smart ? "Add a task: Draft slides fri #project !high" : "Add a task and press Enter")}
          maxLength={TASK_TITLE_MAX}
          autoComplete="off"
          aria-describedby={smart ? detailsId : undefined}
          className={cn(
            "min-w-0 bg-transparent text-ink outline-none placeholder:text-muted",
            sheet ? "h-11 w-full px-0.5 text-[1.0625rem]" : "flex-1 py-1 text-sm",
          )}
        />
        {smart ? (
          // Buttons that open the same pickers as the task page (#362, design 1B); typed codes keep working.
          <div
            role="group"
            aria-label="Task details"
            className={cn(
              sheet ? "-mx-4 flex gap-2 overflow-x-auto px-4 [scrollbar-width:none]" : "flex shrink-0 items-center max-sm:w-full max-sm:pl-4.5",
              named && "gap-0.5",
            )}
            onFocus={() => void loadProjects()}
          >
            <DueDatePicker value={picked.dueDate ?? parsed?.dueDate ?? ""} onChange={(key) => pick({ dueDate: key ?? "" })}>
              <button type="button" {...pickerButton("Due date", picked.dueDate)}>
                <CalendarDays aria-hidden="true" />
                {pickerName("Due date")}
              </button>
            </DueDatePicker>
            <PropertyPicker
              label="Add to project"
              align="end"
              value={projectId}
              options={[
                { value: "", label: "No project", icon: <span aria-hidden="true" className="h-2.5 w-2.5 shrink-0 rounded-full border-[1.5px] border-dashed border-muted" /> },
                ...(projects ?? []).map((project) => ({
                  value: project.id,
                  label: project.name,
                  icon: <span aria-hidden="true" className="h-2.5 w-2.5 shrink-0 rounded-[3px]" style={{ backgroundColor: projectColor(project) }} />,
                })),
              ]}
              emptyText={projects ? "No project matches." : "Loading projects…"}
              onSelect={(id) => pick({ projectId: id, sectionId: undefined, assigneeId: undefined, labelIds: undefined })}
            >
              <button type="button" onClick={() => void loadProjects()} {...pickerButton("Project", picked.projectId)}>
                <FolderInput aria-hidden="true" />
                {pickerName("Project")}
              </button>
            </PropertyPicker>
            <PropertyPicker
              label="Change priority"
              align="end"
              value={picked.priority ?? parsed?.priority ?? "NONE"}
              options={PRIORITY_MENU_ORDER.map((priority) => ({ value: priority, label: priorityLabels[priority] }))}
              onSelect={(priority) => pick({ priority })}
            >
              <button type="button" {...pickerButton("Priority", picked.priority)}>
                <Flag aria-hidden="true" />
                {pickerName("Priority")}
              </button>
            </PropertyPicker>
            <PropertyPicker
              label="Assign to"
              align="end"
              value={picked.assigneeId ?? (projectId && projectId === parsed?.project?.id ? parsed.assignee?.id : undefined) ?? ""}
              options={
                projectId
                  ? [
                      { value: "", label: "Unassigned", icon: <UserRound /> },
                      ...memberList.map((member) => ({ value: member.id, label: member.name, icon: <MemberAvatar id={member.id} name={member.name} /> })),
                    ]
                  : []
              }
              emptyText={projectId ? "No member matches." : "Add a project first: people are assigned within a project."}
              onSelect={(id) => pick({ assigneeId: id || undefined })}
            >
              <button type="button" {...pickerButton("Assignee", picked.assigneeId)}>
                <UserRound aria-hidden="true" />
                {pickerName("Assignee")}
              </button>
            </PropertyPicker>
            <LabelPicker
              scope={scopeKeyFor(projectId)}
              scopeName={projects?.find((project) => project.id === projectId)?.name ?? "Personal"}
              selectedIds={picked.labelIds ?? []}
              onChange={(ids) => pick({ labelIds: ids })}
            >
              <button type="button" onClick={() => void loadLabels()} {...pickerButton("Labels", picked.labelIds?.length)}>
                <Tag aria-hidden="true" />
                {pickerName("Labels")}
              </button>
            </LabelPicker>
          </div>
        ) : null}
        {sheet ? null : <kbd className="hidden rounded border border-line px-1.5 font-mono text-2xs text-muted sm:inline">Enter</kbd>}
      </div>
      {smart ? (
        <div id={detailsId} aria-live="polite" className={cn("flex flex-wrap items-center gap-1.5", !sheet && "pl-6", !showDetails && "hidden")}>
          {showDetails ? (
            <>
              {pickedChips.length ? (
                <ul aria-label="Details you picked" className="flex flex-wrap gap-1.5">
                  {pickedChips.map((chip) => (
                    <li key={chip.key} className="inline-flex items-center gap-1.5 rounded-full border border-accent/40 bg-accent-soft py-0.5 pl-2 pr-0.5 text-xs text-ink">
                      {chip.icon}
                      <span>
                        <span className="sr-only">{chip.name}: </span>
                        {chip.value}
                      </span>
                      <button
                        type="button"
                        // A section belongs to its project, so clearing the project clears it too (#650).
                        onClick={() => setPicked((current) => ({ ...current, [chip.key]: undefined, ...(chip.key === "projectId" ? { sectionId: undefined } : {}) }))}
                        aria-label={`Clear ${chip.name.toLowerCase()}`}
                        title={`Clear ${chip.name.toLowerCase()}`}
                        className="rounded-full p-1 text-muted hover:bg-surface-hover hover:text-ink focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
                      >
                        <X aria-hidden="true" className="h-3 w-3" />
                      </button>
                    </li>
                  ))}
                </ul>
              ) : null}
              {typedChips.length ? (
                <ul aria-label="Details from your text" className="flex flex-wrap gap-1.5">
                  {typedChips.map((chip) => (
                    <li
                      key={chip.kind}
                      className={cn(
                        "inline-flex items-center gap-1.5 rounded-full border border-line bg-canvas py-0.5 pl-2 pr-0.5 text-xs text-ink",
                        chip.tone,
                      )}
                    >
                      {chip.icon}
                      <span>
                        <span className="sr-only">{chip.name}: </span>
                        {chip.value}
                      </span>
                      <button
                        type="button"
                        onClick={() => keepAsText(chip.kind)}
                        aria-label={`Keep “${chip.source}” as text`}
                        title={`Keep “${chip.source}” as text`}
                        className="rounded-full p-1 text-muted hover:bg-surface-hover hover:text-ink focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
                      >
                        <X aria-hidden="true" className="h-3 w-3" />
                      </button>
                    </li>
                  ))}
                </ul>
              ) : null}
              {hints.map((hint) => (
                <span key={hint.token} className="inline-flex items-center gap-1 text-xs text-muted">
                  <Info aria-hidden="true" className="h-3.5 w-3.5" />
                  {hint.message}
                </span>
              ))}
            </>
          ) : null}
        </div>
      ) : null}
      {sheet ? (
        <div className="flex items-center gap-2.5">
          <button
            type="button"
            onClick={moreDetails}
            className="-ml-1 rounded-lg px-1 py-2.5 text-[0.9375rem] font-semibold text-accent outline-none hover:underline focus-visible:ring-2 focus-visible:ring-accent"
          >
            More details
          </button>
          <span aria-hidden="true" className="flex-1" />
          <button type="submit" disabled={!text.trim() || saving} className={cn(uiPrimaryButtonClass, "h-11 px-4.5 text-[0.9375rem]")}>
            Add task
          </button>
        </div>
      ) : null}
    </form>
  );
}
