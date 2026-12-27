"use client";

/**
 * Tasks (#520, design 1D): the list fills the width, from the sidebar to the scrollbar, like Linear.
 *
 * - One header row: the title, All / Active / Done, search, Filter (priorities, projects, labels)
 *   and Display (sort, descriptions). The projects start right under it, with no add box between
 *   (#659): tasks are added from the sidebar's New task, the N key, or a project's or section's
 *   "New task in …", which open the New task pop-up. While tasks are selected, the bulk bar floats at
 *   the bottom.
 * - One band per project (#348): tasks with no project first, then projects by priority, ties in the
 *   sidebar's order. A band folds, sets up its project's sections (New section, #650), opens the New
 *   project form, and has "New task in …" and the project's Calendar, notes and page in ⋯; "No
 *   project" moves its tasks into a project.
 * - Inside a band, tasks are grouped into Overdue, Today, Upcoming, No due date and Done; Done
 *   starts folded, except on the Done tab. A project with sections (#650, design B) shows its tasks
 *   in no section first, then each section as a colored tag over its tasks, then Done; on a
 *   computer, tasks drag from one section to another.
 * - Each task is one line (`TaskRow`); Mark done completes it in place, with Undo in its message.
 * - Subtasks live inside their parent; the row shows a progress ring, and "Blocked" while the task
 *   waits on open tasks (SMART-02).
 *
 * Phones (#521, design 2A, below 640px): the title shares its line with a search button and Filter,
 * which opens "Filter and sort" as a sheet; the tabs sit under it. Each task is two lines
 * (`TaskRowPhone`), with a circle to mark it done; pressing and holding selects. The bottom bar's +
 * and a project's or section's "New task in …" open the New task pop-up, a sheet over the keyboard
 * on a phone (#667).
 */

import {
  DndContext,
  DragOverlay,
  MeasuringStrategy,
  PointerSensor,
  pointerWithin,
  useSensor,
  useSensors,
  type Announcements,
  type DragEndEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import { CalendarDays, ChevronDown, FolderOpen, FolderPlus, ListFilter, MoreHorizontal, NotebookText, Plus, Search } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { BulkBar, type BulkNames } from "@/components/tasks/bulk-bar";
import { sendToIssue } from "@/components/tasks/follows-issue";
import { bringLabels, useLabels } from "@/components/tasks/label-store";
import { PriorityBadge } from "@/components/tasks/priority-badge";
import {
  chipAtPointer,
  DraggableTaskRow,
  LooseTasks,
  NewSectionButton,
  SectionBlock,
  TaskDragChip,
  useSectionActions,
  type TaskDropTarget,
} from "@/components/tasks/project-sections";
import { canSendToGithub, SendToGithubDialog } from "@/components/tasks/send-to-github";
import {
  NO_PROJECT,
  noTaskFilters,
  TaskDisplayMenu,
  taskFilterCount,
  TaskFilterMenu,
  TaskFilterSheet,
  type TaskFilters,
  type TaskSort,
} from "@/components/tasks/task-list-menus";
import { TaskRow, TaskRowPhone } from "@/components/tasks/task-row";
import { taskRequestBody } from "@/components/tasks/task-sheet";
import type { ListTask, Project, TaskInput, TaskStatus } from "@/components/tasks/types";
import { uiButtonClass } from "@/components/ui";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { keepToastsAbove, toast } from "@/components/ui/toaster";
import { cn } from "@/lib/cn";
import { daysFrom } from "@/lib/home-summary";
import { labelsOfTask, matchesLabelFilter, type Label } from "@/lib/labels";
import { withLaterChanges } from "@/lib/page-tasks";
import { comparePriority, priorityLabels } from "@/lib/priority";
import { projectColor } from "@/lib/project-color";
import { groupTasksBySection, sortSections, type Section } from "@/lib/sections";
import { describeBulkChange, type BulkTaskChange, type TaskSnapshot } from "@/lib/task-bulk";
import { compareTaskDueDates, formatTaskDueDateInput } from "@/lib/task-date-buckets";
import { parseTaskNumberQuery } from "@/lib/task-number";
import { TASK_ORDER_KEY } from "@/lib/task-order";
import { asListTask } from "@/lib/task-preview";
import { topLevelTasks } from "@/lib/task-relations";
import { useDescriptionSearch } from "@/lib/use-description-search";
import { useHydrated } from "@/lib/use-hydrated";
import { NO_ITEMS, usePageData } from "@/lib/use-page-data";
import { usePhoneLayout } from "@/lib/use-phone-layout";
import { notifyWorkspaceChanged, openNewProject, openNewTask, TASK_CREATED_EVENT } from "@/lib/workspace-events";

/** A project from /api/projects, with the caller's access. */
type ProjectItem = Project & { status?: string; updatedAt?: string };

type StatusFilter = "ALL" | "OPEN" | "DONE";
type DateGroupKey = "OVERDUE" | "TODAY" | "UPCOMING" | "NO_DATE" | "DONE";

const DATE_GROUP_ORDER: DateGroupKey[] = ["OVERDUE", "TODAY", "UPCOMING", "NO_DATE", "DONE"];

/**
 * What a band shows under its bar: groups by due date; or, in a project with sections (#650), its tasks in no
 * section, then each section, then Done (a date group).
 */
type BandPart =
  | { kind: "dates"; key: DateGroupKey; tasks: ListTask[]; shut: boolean }
  | { kind: "loose"; tasks: ListTask[] }
  | { kind: "section"; section: Section; index: number; tasks: ListTask[]; folded: boolean };

/** The tasks being dragged into a section (#650): the one pressed, or every selected open task of its project. */
type TaskDrag = { projectId: string; ids: string[]; title: string; fromSection: boolean };

const statusTabs: [StatusFilter, string][] = [
  ["ALL", "All"],
  ["OPEN", "Active"],
  ["DONE", "Done"],
];

const dateGroupTitles: Record<DateGroupKey, string> = {
  OVERDUE: "Overdue",
  TODAY: "Today",
  UPCOMING: "Upcoming",
  NO_DATE: "No due date",
  DONE: "Done",
};

/** The band's small square buttons: New section, New project and ⋯; thumb-sized on phones. */
const bandButtonClass =
  "grid h-7 w-7 shrink-0 place-items-center rounded-md text-muted outline-none transition-colors hover:bg-surface-hover hover:text-ink focus-visible:ring-2 focus-visible:ring-accent data-[state=open]:bg-surface-hover data-[state=open]:text-ink max-sm:h-11 max-sm:w-11 max-sm:rounded-[0.625rem]";

/** The phone header's search and Filter buttons (#521): 44px, beside the title. */
const phoneHeaderButtonClass =
  "relative grid h-11 w-11 shrink-0 place-items-center rounded-[0.625rem] text-ink outline-none transition-colors hover:bg-surface-hover focus-visible:ring-2 focus-visible:ring-accent sm:hidden [&_svg]:h-5 [&_svg]:w-5";

function dateGroupFor(task: ListTask, now: Date): DateGroupKey {
  if (task.status === "DONE") return "DONE";
  if (!task.dueDate) return "NO_DATE";
  const diff = daysFrom(task.dueDate, now);
  return diff < 0 ? "OVERDUE" : diff === 0 ? "TODAY" : "UPCOMING";
}

/** What a save sends of a task: all but its description, which a list doesn't have, so the task keeps its own (#768). */
function inputFromTask(task: ListTask, overrides: Partial<TaskInput> = {}): TaskInput {
  return {
    title: task.title,
    status: task.status,
    priority: task.priority,
    dueDate: task.dueDate ? formatTaskDueDateInput(task.dueDate) : "",
    recurrence: task.recurrence,
    projectId: task.projectId ?? "",
    assigneeId: task.assignee?.id ?? task.assigneeId ?? "",
    ...overrides,
  };
}

/** Why a change to several tasks failed, and which of them refused it, when only those stand in the way. */
class BulkError extends Error {
  constructor(
    message: string,
    readonly refused: readonly string[] = [],
  ) {
    super(message);
  }
}

async function errorMessage(response: Response, fallback: string) {
  const body = (await response.json().catch(() => null)) as { error?: string } | null;
  return body?.error ?? fallback;
}

/** A set with `key` added, or removed if it was there. */
function toggled(set: ReadonlySet<string>, key: string) {
  const next = new Set(set);
  if (next.has(key)) next.delete(key);
  else next.add(key);
  return next;
}

/** `loadedAt` is when the server read the tasks: a refresh keeps what was changed here after that. */
export function TasksPage(brought: { tasks: ListTask[]; projects: ProjectItem[]; labels: Label[]; loadedAt: string }) {
  const router = useRouter();

  const [tasks, setTasks] = usePageData(brought.tasks, {
    address: "/api/tasks?description=preview",
    loadedAt: brought.loadedAt,
    before: NO_ITEMS,
    merge: (fresh, shown) => withLaterChanges(fresh, shown, brought.loadedAt),
  });
  const [projects, setProjects] = usePageData(brought.projects, { address: "/api/projects", loadedAt: brought.loadedAt, before: NO_ITEMS });
  const fetching = !useHydrated();
  const [loadError, setLoadError] = useState("");
  const [busyIds, setBusyIds] = useState<string[]>([]);

  const [statusFilter, setStatusFilter] = useState<StatusFilter>("ALL");
  const [filters, setFilters] = useState<TaskFilters>(noTaskFilters);
  const labels = useLabels();
  const [sortBy, setSortBy] = useState<TaskSort>("DUE_DATE_ASC");
  const [showDescriptions, setShowDescriptions] = useState(true);
  // Task numbers (#486) show after the titles unless Display → Task ID turns them off.
  const [showTaskIds, setShowTaskIds] = useState(true);
  const [searchQuery, setSearchQuery] = useState("");
  // Folded project bands, the bands whose Done group is open, and folded sections (#650).
  const [folded, setFolded] = useState<ReadonlySet<string>>(() => new Set());
  const [doneOpen, setDoneOpen] = useState<ReadonlySet<string>>(() => new Set());
  const [foldedSections, setFoldedSections] = useState<ReadonlySet<string>>(() => new Set());

  const [confirmDelete, setConfirmDelete] = useState<ListTask | null>(null);
  // The task that "Send to GitHub" (#490) asks about.
  const [sending, setSending] = useState<ListTask | null>(null);
  // Selection for bulk changes (#281): ids, plus the last clicked row for Shift+click ranges.
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [anchorId, setAnchorId] = useState<string | null>(null);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [confirmBulkDelete, setConfirmBulkDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);

  // Phones (#521): the search field opens from its button, and Filter is a sheet.
  const phone = usePhoneLayout();
  const [searchOpen, setSearchOpen] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);
  const [filterSheetOpen, setFilterSheetOpen] = useState(false);

  // A project's "New task in …" and a section's open the New task pop-up in that project and section, on every screen
  // (#659, #667). "" is no project.
  function startTask(projectId: string, sectionId?: string) {
    openNewTask({ projectId: projectId || undefined, sectionId: (projectId && sectionId) || undefined });
  }
  // "New task in …" in a band's ⋯ starts the task once the menu has closed, so the menu doesn't take the keyboard back.
  const pendingAdd = useRef<string | null>(null);

  // Sections (#650): their changes, and dragging tasks into them on a computer.
  const sectionActions = useSectionActions(projects, setProjects, () => void fetchTasks());
  const [taskDrag, setTaskDrag] = useState<TaskDrag | null>(null);
  // A short travel before a drag starts, so a click on the row stays a click.
  const dragSensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }));

  function toggleSearch() {
    // A search that's out of sight would hide tasks for no reason shown, so closing it clears it.
    if (searchOpen) setSearchQuery("");
    setSearchOpen(!searchOpen);
  }
  useEffect(() => {
    if (searchOpen) searchRef.current?.focus();
  }, [searchOpen]);

  async function fetchTasks() {
    try {
      const response = await fetch("/api/tasks?description=preview");
      if (!response.ok) throw new Error();
      setTasks((await response.json()) as ListTask[]);
      setLoadError("");
    } catch {
      setLoadError("Could not load tasks.");
    }
  }

  useEffect(() => bringLabels(brought.labels), [brought.labels]);

  /** Refetch when the app shell's New task dialog adds a task. */
  const onTaskCreated = useEffectEvent(() => void fetchTasks());
  useEffect(() => {
    const refresh = () => onTaskCreated();
    window.addEventListener(TASK_CREATED_EVENT, refresh);
    return () => window.removeEventListener(TASK_CREATED_EVENT, refresh);
  }, []);

  // The page has only the start of each description, so the server looks through the rest (#768).
  const query = searchQuery.trim().toLowerCase();
  const inDescriptions = useDescriptionSearch(query, tasks);

  const visibleTasks = useMemo(() => {
    // "AM-142" or "142" also finds task 142 by its permanent number (#486).
    const queryNumber = parseTaskNumberQuery(query);
    // Subtasks show inside their parent, except when searching.
    const filtered = (query ? tasks : topLevelTasks(tasks)).filter(
      (task) =>
        (!query ||
          task.number === queryNumber ||
          task.title.toLowerCase().includes(query) ||
          task.preview?.toLowerCase().includes(query) ||
          inDescriptions.ids.has(task.id)) &&
        (statusFilter === "ALL" || (statusFilter === "DONE") === (task.status === "DONE")) &&
        (!filters.priorities.size || filters.priorities.has(task.priority)) &&
        (!filters.projects.size || filters.projects.has(task.projectId ?? NO_PROJECT)) &&
        matchesLabelFilter(labelsOfTask(task).map((label) => label.id), filters.labels),
    );
    return filtered.sort((a, b) => {
      if (sortBy === "NEWEST") return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
      if (sortBy === "OLDEST") return new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
      const comparison = compareTaskDueDates(a.dueDate, b.dueDate);
      return sortBy === "DUE_DATE_ASC" ? comparison : -comparison;
    });
  }, [tasks, query, inDescriptions.ids, statusFilter, filters, sortBy]);

  const now = new Date();
  // A search, priorities or labels show only the tasks that match, so a section with none of them hides (#650).
  const narrowed = Boolean(searchQuery.trim()) || filters.priorities.size > 0 || filters.labels.size > 0;
  // One band per project (#348): no project first, then by priority, ties in the sidebar's order.
  const projectOrder = new Map(
    [...projects]
      .sort((a, b) => comparePriority(a.priority ?? "NONE", b.priority ?? "NONE") || (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""))
      .map((project, index) => [project.id, index]),
  );
  const byProject = new Map<string, ListTask[]>();
  for (const task of visibleTasks) byProject.set(task.projectId ?? "", [...(byProject.get(task.projectId ?? "") ?? []), task]);
  // A project with sections keeps its band while none of its tasks show, all done say, so its sections stay in reach.
  if (!narrowed && statusFilter !== "DONE") {
    for (const project of projects) {
      if (!project.sections?.length || project.status === "ARCHIVED" || byProject.has(project.id)) continue;
      if (!filters.projects.size || filters.projects.has(project.id)) byProject.set(project.id, []);
    }
  }
  const projectGroups = [...byProject]
    .map(([projectId, groupTasks]) => {
      const project = projects.find((item) => item.id === projectId) ?? null;
      const key = projectId || NO_PROJECT;
      const sections = projectId ? sortSections(project?.sections ?? []) : [];
      // Done starts folded, so finished work doesn't push the open tasks down; the Done tab shows it all.
      const doneShut = statusFilter !== "DONE" && !doneOpen.has(key);
      // A project with sections (#650): its open tasks in no section, then each section's, then Done. The Done tab
      // keeps its one list.
      const bySection = sections.length > 0 && statusFilter !== "DONE";
      let parts: BandPart[];
      if (bySection) {
        const grouped = groupTasksBySection(
          groupTasks.filter((task) => task.status !== "DONE"),
          sections,
        );
        const done = groupTasks.filter((task) => task.status === "DONE");
        parts = [
          { kind: "loose", tasks: grouped.loose },
          ...grouped.sections.flatMap(({ section, tasks: sectionTasks }, index) =>
            narrowed && !sectionTasks.length ? [] : [{ kind: "section" as const, section, index, tasks: sectionTasks, folded: foldedSections.has(section.id) }],
          ),
          ...(done.length ? [{ kind: "dates" as const, key: "DONE" as const, tasks: done, shut: doneShut }] : []),
        ];
      } else {
        parts = DATE_GROUP_ORDER.map((dateKey) => ({
          kind: "dates" as const,
          key: dateKey,
          tasks: groupTasks.filter((task) => dateGroupFor(task, now) === dateKey),
          shut: dateKey === "DONE" && doneShut,
        })).filter((part) => part.tasks.length);
      }
      return {
        key,
        projectId: projectId || null,
        project,
        name: projectId ? (project?.name ?? groupTasks[0]?.project?.name ?? "Project") : "No project",
        color: projectId ? projectColor(project ?? groupTasks[0]?.project ?? { id: projectId, color: null }) : null,
        active: groupTasks.filter((task) => task.status !== "DONE").length,
        open: !folded.has(key),
        sections,
        bySection,
        parts,
      };
    })
    .sort((a, b) => {
      if (!a.projectId || !b.projectId) return a.projectId ? 1 : b.projectId ? -1 : 0;
      const order = (projectOrder.get(a.projectId) ?? Infinity) - (projectOrder.get(b.projectId) ?? Infinity);
      return order || a.name.localeCompare(b.name);
    });
  // The tasks on screen, in order: folded bands, folded sections and a folded Done hide theirs.
  const shownTasks = projectGroups.flatMap((group) =>
    group.open ? group.parts.flatMap((part) => ((part.kind === "section" ? part.folded : part.kind === "dates" && part.shut) ? [] : part.tasks)) : [],
  );
  // Each section's active tasks, for its row under New section, whatever the filters show.
  const sectionCounts = new Map<string, number>();
  for (const task of tasks) {
    if (task.sectionId && !task.parentId && task.status !== "DONE") sectionCounts.set(task.sectionId, (sectionCounts.get(task.sectionId) ?? 0) + 1);
  }

  const sendingTo = sending ? projects.find((project) => project.id === sending.projectId)?.github : null;

  // Bulk changes apply to the selected tasks still on screen, in the order shown.
  const shownIds = shownTasks.map((task) => task.id);
  const selectedTasks = shownTasks.filter((task) => selected.has(task.id));
  const bulkProjects = projects.filter((project) => project.status !== "ARCHIVED");

  const filtersActive =
    Boolean(searchQuery.trim()) || statusFilter !== "ALL" || filters.priorities.size > 0 || filters.projects.size > 0 || filters.labels.size > 0;

  function selectTask(task: ListTask, range: boolean) {
    setSelected((current) => {
      const next = new Set(current);
      const from = anchorId ? shownIds.indexOf(anchorId) : -1;
      const to = shownIds.indexOf(task.id);
      if (range && from >= 0 && to >= 0) {
        for (const id of shownIds.slice(Math.min(from, to), Math.max(from, to) + 1)) next.add(id);
      } else if (next.has(task.id)) next.delete(task.id);
      else next.add(task.id);
      return next;
    });
    setAnchorId(task.id);
  }

  function clearSelection() {
    setSelected(new Set());
    setAnchorId(null);
  }

  function clearFilters() {
    setSearchQuery("");
    setStatusFilter("ALL");
    setFilters(noTaskFilters);
  }

  // Ctrl+A (Cmd+A on a Mac) selects every task shown; Escape clears the selection. A field, a menu, a picker or a dialog
  // keeps these keys. One that this Escape closed is gone from the page by now, so the key's target tells (#817).
  const onSelectionKey = useEffectEvent((event: KeyboardEvent) => {
    const target = event.target as HTMLElement | null;
    if (target?.closest('input, textarea, select, [contenteditable=true], [role="dialog"], [role="menu"]') || document.querySelector('[role="dialog"], [role="menu"]')) return;
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "a" && shownIds.length) {
      event.preventDefault();
      setSelected(new Set(shownIds));
    } else if (event.key === "Escape" && selected.size && !target?.closest("[data-ai-chat]")) {
      // Not the Escape pressed in the AI's chat: that one closed the chat (#819).
      clearSelection();
    }
  });
  const isDragging = useEffectEvent(() => taskDrag !== null);
  useEffect(() => {
    // The Escape that cancels a drag does only that (#819). dnd-kit hears it on the document, and the page is drawn without
    // the drag before the key is back up at the window, so a drag is looked for on the key's way down. Marking the key as
    // used keeps the AI's chat open when the keyboard is there.
    let cancelsDrag = false;
    const onWayDown = (event: KeyboardEvent) => {
      cancelsDrag = event.key === "Escape" && isDragging();
      if (cancelsDrag) event.preventDefault();
    };
    const listener = (event: KeyboardEvent) => {
      if (!cancelsDrag) onSelectionKey(event);
    };
    window.addEventListener("keydown", onWayDown, true);
    window.addEventListener("keydown", listener);
    return () => {
      window.removeEventListener("keydown", onWayDown, true);
      window.removeEventListener("keydown", listener);
    };
  }, []);

  async function sendBulk(body: unknown, method = "PATCH") {
    const response = await fetch("/api/tasks/bulk", { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const answer = (await response.json().catch(() => null)) as { error?: string; refused?: string[] } | null;
    if (!response.ok) throw new BulkError(answer?.error ?? "Could not change the tasks.", answer?.refused);
    return answer;
  }

  async function undoBulk(previous: TaskSnapshot[]) {
    try {
      await sendBulk({ restore: previous });
      notifyWorkspaceChanged();
      await fetchTasks();
      toast.success("Change undone");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not undo the change.");
    }
  }

  /** Applies one change to the tasks (the selected ones by default), with Undo in its message; false if it failed. */
  async function applyBulk(change: BulkTaskChange, names: BulkNames = {}, ids = selectedTasks.map((task) => task.id)) {
    if (!ids.length || bulkBusy) return false;
    setBulkBusy(true);
    try {
      const result = (await sendBulk({ ids, change })) as { previous: TaskSnapshot[] };
      notifyWorkspaceChanged();
      await fetchTasks();
      toast.success(describeBulkChange(change, ids.length, names), {
        action: { label: "Undo", onClick: () => void undoBulk(result.previous) },
      });
      return true;
    } catch (error) {
      // Some follow GitHub issues (#488), which have their status, labels and assignee: the others can still change.
      const refused = error instanceof BulkError ? error.refused : [];
      const others = ids.filter((id) => !refused.includes(id));
      const goOn = refused.length > 0 && others.length > 0 ? { action: { label: "Change the others", onClick: () => void applyBulk(change, names, others) } } : undefined;
      toast.error(error instanceof Error ? error.message : "Could not change the tasks.", goOn);
      return false;
    } finally {
      setBulkBusy(false);
    }
  }

  /** Puts tasks of one project into one of its sections, or none (#650): on screen at once, then saved, with Undo. */
  function moveToSection(ids: string[], sectionId: string | null, name?: string) {
    const moving = new Set(ids);
    // Sub-tasks go with their parent.
    setTasks((current) => current.map((task) => (moving.has(task.id) || (task.parentId && moving.has(task.parentId)) ? { ...task, sectionId } : task)));
    void applyBulk({ sectionId }, name ? { section: name } : {}, ids).then((saved) => {
      if (!saved) void fetchTasks();
    });
  }

  function startTaskDrag(event: DragStartEvent) {
    const task = tasks.find((item) => item.id === String(event.active.id));
    if (!task?.projectId) return;
    // A selected task brings the other selected open tasks of its project along.
    const ids = selected.has(task.id)
      ? selectedTasks.filter((item) => item.projectId === task.projectId && !item.parentId && item.status !== "DONE").map((item) => item.id)
      : [task.id];
    const fromSection = tasks.some((item) => ids.includes(item.id) && Boolean(item.sectionId));
    setTaskDrag({ projectId: task.projectId, ids, title: task.title, fromSection });
  }

  function endTaskDrag(event: DragEndEvent) {
    const drag = taskDrag;
    setTaskDrag(null);
    const target = event.over?.data.current as TaskDropTarget | undefined;
    if (!drag || !target || target.projectId !== drag.projectId) return;
    const ids = drag.ids.filter((id) => (tasks.find((task) => task.id === id)?.sectionId ?? null) !== target.sectionId);
    if (ids.length) moveToSection(ids, target.sectionId, target.name ?? undefined);
  }

  // What a screen reader hears while a task is dragged with the mouse; the keyboard moves tasks with ⋯ → Move to section.
  const titleOf = (id: string | number) => tasks.find((task) => task.id === String(id))?.title ?? "The task";
  const placeOf = (over: { data: { current?: unknown } } | null) => {
    const target = over?.data.current as TaskDropTarget | undefined;
    return target ? (target.name ?? "No section") : null;
  };
  const dragAnnouncements: Announcements = {
    onDragStart: ({ active }) => `Picked up ${titleOf(active.id)}.`,
    onDragOver: ({ active, over }) => (placeOf(over) ? `${titleOf(active.id)} is over ${placeOf(over)}.` : `${titleOf(active.id)} is not over a section.`),
    onDragEnd: ({ active, over }) => (placeOf(over) ? `${titleOf(active.id)} was dropped in ${placeOf(over)}.` : `${titleOf(active.id)} was dropped.`),
    onDragCancel: ({ active }) => `Moving ${titleOf(active.id)} was cancelled.`,
  };

  async function deleteSelected() {
    const ids = selectedTasks.map((task) => task.id);
    setBulkBusy(true);
    try {
      await sendBulk({ ids }, "DELETE");
      setTasks((current) => current.filter((task) => !ids.includes(task.id)));
      clearSelection();
      notifyWorkspaceChanged();
      toast.success(`${ids.length} task${ids.length === 1 ? "" : "s"} moved to Trash`, {
        action: {
          label: "Undo",
          onClick: () =>
            void (async () => {
              const response = await fetch("/api/trash", {
                method: "PATCH",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ type: "task", ids }),
              });
              if (!response.ok) {
                toast.error(await errorMessage(response, "Could not restore the tasks."));
                return;
              }
              notifyWorkspaceChanged();
              await fetchTasks();
              toast.success("Tasks restored");
            })(),
        },
      });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not delete the tasks.");
    } finally {
      setBulkBusy(false);
      setConfirmBulkDelete(false);
    }
  }

  /** Opens a task as its page, remembering the order shown for its previous and next buttons. */
  function openTask(task: ListTask) {
    try {
      window.sessionStorage.setItem(TASK_ORDER_KEY, JSON.stringify(shownIds));
    } catch {
      // Private windows can refuse storage; the page then hides previous and next.
    }
    router.push(`/tasks/${task.id}`);
  }

  /** Saves a new status; false if it failed, which the message explains. */
  async function setTaskStatus(task: ListTask, status: TaskStatus) {
    setBusyIds((ids) => [...ids, task.id]);
    try {
      const response = await fetch(`/api/tasks/${task.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(taskRequestBody(inputFromTask(task, { status }))),
      });
      if (!response.ok) throw new Error(await errorMessage(response, "Could not update the task."));
      await response.json();
      // Refetch: the parent's progress ring and other tasks' "Blocked" badges may change too.
      await fetchTasks();
      notifyWorkspaceChanged();
      return true;
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not update the task.");
      return false;
    } finally {
      setBusyIds((ids) => ids.filter((id) => id !== task.id));
    }
  }

  async function toggleTask(task: ListTask) {
    if (sendToIssue(task)) return;
    const status: TaskStatus = task.status === "DONE" ? "TODO" : "DONE";
    if (!(await setTaskStatus(task, status)) || status !== "DONE") return;
    // A done task moves into the folded Done section, so its message can bring it back.
    toast.success("Task completed", {
      description: task.title,
      action: { label: "Undo", onClick: () => void setTaskStatus({ ...task, status }, task.status) },
    });
  }

  async function deleteTask(task: ListTask) {
    setDeleting(true);
    try {
      const response = await fetch(`/api/tasks/${task.id}`, { method: "DELETE" });
      if (!response.ok) throw new Error(await errorMessage(response, "Could not delete the task."));
      setTasks((current) => current.filter((item) => item.id !== task.id));
      notifyWorkspaceChanged();
      toast.success("Moved to Trash", {
        description: task.title,
        action: { label: "Open Trash", onClick: () => router.push("/trash") },
      });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not delete the task.");
    } finally {
      setDeleting(false);
      setConfirmDelete(null);
    }
  }

  /** "No project" moves its tasks into a project: the selected ones in the band, or all of them. */
  function moveUnfiled(groupTasks: ListTask[], project: ProjectItem) {
    const chosen = groupTasks.filter((task) => selected.has(task.id));
    const ids = (chosen.length ? chosen : groupTasks).filter((task) => !task.parentId).map((task) => task.id);
    if (!ids.length) {
      toast.error("Sub-tasks stay in their parent's project.");
      return;
    }
    void applyBulk({ projectId: project.id }, { project: project.name }, ids);
  }

  return (
    // No side margins (#520): the bands and rows run from the sidebar to the scrollbar, on the surface color down to
    // the bottom of the page (data-page-surface, read by the app shell's main).
    <div data-page-surface className="flex min-h-full flex-col bg-surface">
      {/* Computers (1D): one row. Phones (2A): the title with the search and Filter buttons, then the search field
          while it's open, then the tabs across the screen. */}
      <header className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-line bg-canvas px-4 py-3 max-sm:gap-x-0 max-sm:pb-3 max-sm:pt-0 sm:pl-6 sm:pr-4">
        <h1 className="text-title">Tasks</h1>
        <span aria-hidden="true" className="flex-1 sm:hidden" />
        <button
          type="button"
          aria-label="Search tasks"
          aria-expanded={searchOpen}
          aria-controls="tasks-search"
          onClick={toggleSearch}
          className={cn(phoneHeaderButtonClass, searchOpen && "bg-surface-hover")}
        >
          <Search aria-hidden="true" />
        </button>
        <button
          type="button"
          aria-label={taskFilterCount(filters) ? `Filter and sort, ${taskFilterCount(filters)} on` : "Filter and sort"}
          aria-haspopup="dialog"
          onClick={() => setFilterSheetOpen(true)}
          className={cn(phoneHeaderButtonClass, "-mr-2")}
        >
          <ListFilter aria-hidden="true" />
          {taskFilterCount(filters) ? (
            <span aria-hidden="true" className="absolute right-1.25 top-1.5 grid h-4 min-w-4 place-items-center rounded-full bg-accent px-1 text-[0.625rem] font-bold text-accent-ink">
              {taskFilterCount(filters)}
            </span>
          ) : null}
        </button>
        <div role="radiogroup" aria-label="Status" className="flex shrink-0 rounded-[0.625rem] bg-sunken p-[0.1875rem] max-sm:order-last max-sm:basis-full">
          {statusTabs.map(([value, label]) => (
            <button
              key={value}
              type="button"
              role="radio"
              aria-checked={statusFilter === value}
              onClick={() => setStatusFilter(value)}
              className={cn(
                "rounded-[0.4375rem] px-3 py-1 text-sm font-medium outline-none transition-colors focus-visible:ring-2 focus-visible:ring-accent max-sm:h-8.5 max-sm:flex-1 max-sm:rounded-lg max-sm:text-[0.9375rem]",
                statusFilter === value ? "bg-surface text-ink shadow-card" : "text-muted hover:text-ink",
              )}
            >
              {label}
            </button>
          ))}
        </div>
        <div
          id="tasks-search"
          role="search"
          aria-label="Filter tasks"
          className={cn("flex min-w-0 flex-1 items-center justify-end gap-2 max-sm:basis-full sm:gap-3", !searchOpen && "max-sm:hidden")}
        >
          <label className="relative flex min-w-30 basis-60 items-center max-sm:flex-1">
            <span className="sr-only">Search tasks</span>
            <Search aria-hidden="true" className="pointer-events-none absolute left-2.5 h-4 w-4 text-muted max-sm:left-3" />
            <input
              ref={searchRef}
              type="search"
              value={searchQuery}
              onChange={(event) => setSearchQuery(event.target.value)}
              placeholder="Search tasks"
              className="h-8.5 w-full min-w-0 rounded-lg border border-line bg-surface pl-8 pr-2.5 text-sm text-ink outline-none placeholder:text-muted focus:border-accent focus:ring-2 focus:ring-accent/25 max-sm:h-10 max-sm:rounded-[0.625rem] max-sm:pl-9"
            />
          </label>
          {/* Phones filter and sort from a sheet instead. */}
          <div className="contents max-sm:hidden">
            <TaskFilterMenu filters={filters} projects={projects} labels={labels ?? []} onChange={setFilters} />
            <TaskDisplayMenu
              sort={sortBy}
              showDescriptions={showDescriptions}
              showTaskIds={showTaskIds}
              onSortChange={setSortBy}
              onShowDescriptionsChange={setShowDescriptions}
              onShowTaskIdsChange={setShowTaskIds}
            />
          </div>
        </div>
      </header>

      {loadError ? (
        <p role="alert" className="border-b border-danger/30 bg-danger-soft px-4 py-3 text-sm text-danger sm:px-6">
          {loadError}{" "}
          <button type="button" onClick={() => void fetchTasks()} className="font-semibold underline">Try again</button>
        </p>
      ) : inDescriptions.failed ? (
        <p role="status" className="border-b border-line px-4 py-3 text-sm text-muted sm:px-6">
          Could not search inside the descriptions, so some tasks may be missing.{" "}
          <button type="button" onClick={() => void fetchTasks()} className="font-semibold underline">Try again</button>
        </p>
      ) : null}

      {fetching ? (
        <div aria-busy="true" aria-label="Loading tasks">
          {Array.from({ length: 6 }, (_, index) => (
            <div key={index} className="flex h-10 items-center border-b border-line/60 px-4 sm:px-6">
              <span className="h-3 animate-pulse rounded bg-sunken" style={{ width: `${[42, 30, 55, 36, 48, 26][index]}%` }} />
            </div>
          ))}
        </div>
      ) : projectGroups.length === 0 && inDescriptions.searching ? (
        <p role="status" className="px-6 py-14 text-center text-sm text-muted">Searching descriptions…</p>
      ) : projectGroups.length === 0 ? (
        <div className="px-6 py-14 text-center">
          <h2 className="text-base font-semibold">{tasks.length === 0 ? "No tasks yet." : "No tasks match these filters."}</h2>
          <p className="mx-auto mt-1 max-w-md text-sm text-muted">
            {tasks.length === 0 ? (
              // Where tasks are added (#659): the bottom bar's + while it shows, below 1024px; the sidebar's New task above.
              <>
                <span className="lg:hidden">Tap + at the bottom of the screen to add one.</span>
                <span className="max-lg:hidden">Click New task in the sidebar, or press N.</span>
              </>
            ) : (
              "Clear the search or switch back to all tasks."
            )}
          </p>
          {tasks.length !== 0 && filtersActive ? (
            <button type="button" onClick={clearFilters} className={cn(uiButtonClass, "mt-4 px-3 py-1.5")}>
              Clear filters
            </button>
          ) : null}
        </div>
      ) : (
        // Dragging tasks between sections (#650) works on a computer; phones move them from the selection's Project menu.
        <DndContext
          sensors={dragSensors}
          collisionDetection={pointerWithin}
          // The "No section" place appears as a drag starts, so the drop places are measured throughout.
          measuring={{ droppable: { strategy: MeasuringStrategy.Always } }}
          autoScroll={{ threshold: { x: 0, y: 0.1 }, acceleration: 6 }}
          accessibility={{ announcements: dragAnnouncements }}
          onDragStart={startTaskDrag}
          onDragEnd={endTaskDrag}
          onDragCancel={() => setTaskDrag(null)}
        >
          {/* While tasks are selected, room to scroll the last ones above the floating bulk bar. */}
          <div className={selectedTasks.length ? "pb-20" : "pb-6"}>
            {projectGroups.map((group, index) => {
              const groupTasks = group.parts.flatMap((part) => part.tasks);
              const scope = group.projectId ?? NO_PROJECT;
              const tasksId = `group-${group.key}-tasks`;
              const dropDisabled = !group.projectId || taskDrag?.projectId !== group.projectId;

              /** One task: two lines on a phone; on a computer one line, which drags into a section of its project. */
              const renderTask = (task: ListTask) => {
                if (phone) {
                  return (
                    <TaskRowPhone
                      key={task.id}
                      task={task}
                      now={now}
                      busy={busyIds.includes(task.id)}
                      showDescription={showDescriptions}
                      showNumber={showTaskIds}
                      onToggle={(item) => void toggleTask(item)}
                      onOpen={openTask}
                      selected={selected.has(task.id)}
                      selecting={selectedTasks.length > 0}
                      onSelect={selectTask}
                    />
                  );
                }
                // Sub-tasks stay in their parent's section.
                const movable = group.sections.length > 0 && !task.parentId;
                const Row = group.bySection && movable && task.status !== "DONE" ? DraggableTaskRow : TaskRow;
                return (
                  <Row
                    key={task.id}
                    task={task}
                    now={now}
                    busy={busyIds.includes(task.id)}
                    showProject={false}
                    showDescription={showDescriptions}
                    showNumber={showTaskIds}
                    onToggle={(item) => void toggleTask(item)}
                    onOpen={openTask}
                    onDelete={setConfirmDelete}
                    onSendToGithub={canSendToGithub(task, group.project?.github) ? setSending : undefined}
                    selected={selected.has(task.id)}
                    selecting={selectedTasks.length > 0}
                    onSelect={selectTask}
                    sections={movable ? group.sections : undefined}
                    onMoveToSection={
                      movable
                        ? (item, sectionId) =>
                            moveToSection([item.id], sectionId, group.sections.find((section) => section.id === sectionId)?.name)
                        : undefined
                    }
                  />
                );
              };

              return (
                <section key={group.key} aria-labelledby={`group-${group.key}`}>
                  {/* One line at any width: a long project name truncates rather than pushing the buttons onto a second row. */}
                  <div className={cn("flex h-10 items-center gap-2 border-b border-line bg-sunken pl-2.5 pr-2 max-sm:h-11 max-sm:pr-1 sm:pr-3", index > 0 && "border-t")}>
                    <button
                      type="button"
                      aria-expanded={group.open}
                      aria-controls={group.open ? tasksId : undefined}
                      aria-label={`${group.open ? "Fold" : "Unfold"} ${group.name}`}
                      title={group.open ? "Fold" : "Unfold"}
                      onClick={() => setFolded((current) => toggled(current, group.key))}
                      className="grid h-6 w-6 shrink-0 place-items-center rounded-md text-muted outline-none transition-colors hover:bg-surface-hover hover:text-ink focus-visible:ring-2 focus-visible:ring-accent max-sm:h-7 max-sm:w-7"
                    >
                      <ChevronDown aria-hidden="true" className={cn("h-3.5 w-3.5 transition-transform", !group.open && "-rotate-90")} />
                    </button>
                    {group.projectId ? (
                      <>
                        <span aria-hidden="true" className="h-2.5 w-2.5 shrink-0 rounded-[3px]" style={{ backgroundColor: group.color ?? undefined }} />
                        <h2 id={`group-${group.key}`} className="min-w-0 truncate text-[0.90625rem] font-semibold max-sm:text-[0.9375rem]">
                          <Link href={`/projects/${group.projectId}`} title={group.name} className="rounded outline-none hover:text-accent focus-visible:ring-2 focus-visible:ring-accent">
                            {group.name}
                          </Link>
                        </h2>
                        <PriorityBadge priority={group.project?.priority ?? "NONE"} className="shrink-0" />
                      </>
                    ) : (
                      <h2 id={`group-${group.key}`} className="min-w-0">
                        {/* "No project" is itself the button that files these tasks into a project. */}
                        <Popover>
                          <PopoverTrigger asChild>
                            <button
                              type="button"
                              title="Move these tasks to a project"
                              className="-ml-1 inline-flex h-7 items-center gap-2 rounded-md px-1.5 text-[0.90625rem] font-semibold outline-none transition-colors hover:bg-surface-hover hover:text-accent focus-visible:ring-2 focus-visible:ring-accent"
                            >
                              <span aria-hidden="true" className="h-2.5 w-2.5 shrink-0 rounded-full border-[1.5px] border-dashed border-muted" />
                              No project
                              <ChevronDown aria-hidden="true" className="h-3.5 w-3.5 text-muted" />
                            </button>
                          </PopoverTrigger>
                          <PopoverContent align="start" className="w-64 p-1">
                            <p className="px-2.5 pb-1.5 pt-2 text-xs text-muted">
                              {(() => {
                                const chosen = groupTasks.filter((task) => selected.has(task.id)).length;
                                const count = chosen || groupTasks.filter((task) => !task.parentId).length;
                                return `Move ${chosen ? "the selected" : count === 1 ? "this" : `these ${count}`} task${count === 1 ? "" : "s"} to…`;
                              })()}
                            </p>
                            {bulkProjects.length ? (
                              bulkProjects.map((project) => (
                                <button
                                  key={project.id}
                                  type="button"
                                  onClick={() => moveUnfiled(groupTasks, project)}
                                  className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-sm outline-none hover:bg-surface-hover focus-visible:ring-2 focus-visible:ring-accent"
                                >
                                  <span aria-hidden="true" className="h-2.5 w-2.5 shrink-0 rounded-[3px]" style={{ backgroundColor: projectColor(project) }} />
                                  <span className="min-w-0 flex-1 truncate">{project.name}</span>
                                  {project.priority && project.priority !== "NONE" ? <span className="text-xs text-muted">{priorityLabels[project.priority]}</span> : null}
                                </button>
                              ))
                            ) : (
                              <p className="px-2.5 py-2 text-sm text-muted">No projects yet. Create one from the sidebar.</p>
                            )}
                          </PopoverContent>
                        </Popover>
                      </h2>
                    )}
                    <span className="shrink-0 text-[0.78125rem] tabular-nums text-muted">
                      {group.active}
                      <span className="sr-only"> active</span>
                    </span>
                    <span aria-hidden="true" className="flex-1" />
                    {/* Design B (#650): New section sets up the project's sections and New project opens the shell's form;
                        "New task in …" moved into ⋯, with the project's Calendar and notes (#520). */}
                    <div className="flex shrink-0 items-center gap-2 max-sm:gap-0">
                      {group.projectId && group.project ? (
                        <NewSectionButton
                          project={{ id: group.projectId, name: group.name, color: group.color ?? "" }}
                          sections={group.sections}
                          counts={sectionCounts}
                          actions={sectionActions}
                          phone={phone}
                          className={bandButtonClass}
                        />
                      ) : null}
                      <button type="button" onClick={() => openNewProject()} aria-label="New project" title="New project" className={bandButtonClass}>
                        <FolderPlus aria-hidden="true" className="h-4 w-4 max-sm:h-5 max-sm:w-5" />
                      </button>
                      <DropdownMenu>
                        <DropdownMenuTrigger aria-label={`More for ${group.name}`} title="More" className={bandButtonClass}>
                          <MoreHorizontal aria-hidden="true" className="h-4 w-4 max-sm:h-5 max-sm:w-5" />
                        </DropdownMenuTrigger>
                        <DropdownMenuContent
                          align="end"
                          onCloseAutoFocus={(event) => {
                            const projectId = pendingAdd.current;
                            if (projectId === null) return;
                            pendingAdd.current = null;
                            event.preventDefault();
                            startTask(projectId);
                          }}
                        >
                          {/* A task in this band's project, in the New task pop-up (#659, #667). */}
                          <DropdownMenuItem
                            onSelect={() => {
                              pendingAdd.current = group.projectId ?? "";
                            }}
                          >
                            <Plus />
                            {group.projectId ? `New task in ${group.name}` : "New task with no project"}
                          </DropdownMenuItem>
                          <DropdownMenuSeparator />
                          <DropdownMenuItem asChild>
                            <Link href={`/events/calendar?project=${scope}`}>
                              <CalendarDays />
                              Open in Calendar
                            </Link>
                          </DropdownMenuItem>
                          <DropdownMenuItem asChild>
                            <Link href={`/notes?project=${scope}`}>
                              <NotebookText />
                              {group.projectId ? "Project notes" : "Notes with no project"}
                            </Link>
                          </DropdownMenuItem>
                          {group.projectId ? (
                            <DropdownMenuItem asChild>
                              <Link href={`/projects/${group.projectId}`}>
                                <FolderOpen />
                                Open project
                              </Link>
                            </DropdownMenuItem>
                          ) : null}
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </div>
                  </div>

                  {group.open ? (
                    <div id={tasksId}>
                      {group.parts.map((part) => {
                        if (part.kind === "loose") {
                          // Tasks in no section, above the sections, with no heading (as in Asana and Things).
                          return (
                            <LooseTasks
                              key="loose"
                              projectId={group.projectId ?? ""}
                              dropDisabled={dropDisabled}
                              placeholder={Boolean(taskDrag?.fromSection) && !dropDisabled && !part.tasks.length}
                            >
                              {part.tasks.length ? <ul className="pt-1">{part.tasks.map(renderTask)}</ul> : null}
                            </LooseTasks>
                          );
                        }
                        if (part.kind === "section") {
                          const allDone = tasks.some((task) => task.sectionId === part.section.id && !task.parentId && task.status === "DONE");
                          return (
                            <SectionBlock
                              key={part.section.id}
                              projectId={group.projectId ?? ""}
                              section={part.section}
                              index={part.index}
                              total={group.sections.length}
                              count={part.tasks.length}
                              folded={part.folded}
                              onToggleFold={() => setFoldedSections((current) => toggled(current, part.section.id))}
                              phone={phone}
                              actions={sectionActions}
                              onNewTask={() => startTask(group.projectId ?? "", part.section.id)}
                              dropDisabled={dropDisabled}
                              emptyText={`${allDone ? "Everything here is done." : "No tasks yet."} ${phone ? "Use ⋯ to add one." : "Drag tasks here, or add one with +."}`}
                            >
                              {part.tasks.length ? <ul>{part.tasks.map(renderTask)}</ul> : undefined}
                            </SectionBlock>
                          );
                        }
                        const headingId = `section-${group.key}-${part.key}`;
                        const partTasksId = `${headingId}-tasks`;
                        return (
                          <section key={part.key} aria-labelledby={headingId}>
                            {/* Indented a little past the task titles; Done's fold arrow sits in front of its name. */}
                            <h3
                              id={headingId}
                              className={cn(
                                "flex h-8 items-end gap-2 pb-1 pl-13 pr-4 text-2xs font-semibold uppercase tracking-wider",
                                part.key === "OVERDUE" ? "text-danger" : "text-muted",
                                group.bySection && "h-10",
                              )}
                            >
                              {/* Done folds, except on the Done tab, which shows it all. */}
                              {part.key === "DONE" && statusFilter !== "DONE" ? (
                                <button
                                  type="button"
                                  aria-expanded={!part.shut}
                                  aria-controls={part.shut ? undefined : partTasksId}
                                  onClick={() => setDoneOpen((current) => toggled(current, group.key))}
                                  className="-ml-5 inline-flex items-center gap-1.5 rounded uppercase tracking-wider outline-none transition-colors hover:text-ink focus-visible:ring-2 focus-visible:ring-accent"
                                >
                                  <ChevronDown aria-hidden="true" className={cn("h-3.5 w-3.5 transition-transform", part.shut && "-rotate-90")} />
                                  {dateGroupTitles[part.key]}
                                  <span className="font-mono tabular-nums">{part.tasks.length}</span>
                                </button>
                              ) : (
                                <>
                                  {dateGroupTitles[part.key]}
                                  <span className="font-mono tabular-nums">{part.tasks.length}</span>
                                </>
                              )}
                            </h3>
                            {part.shut ? null : <ul id={partTasksId}>{part.tasks.map(renderTask)}</ul>}
                          </section>
                        );
                      })}
                    </div>
                  ) : null}
                </section>
              );
            })}
          </div>
          <DragOverlay dropAnimation={null} modifiers={[chipAtPointer]}>
            {taskDrag ? <TaskDragChip title={taskDrag.title} count={taskDrag.ids.length} /> : null}
          </DragOverlay>
        </DndContext>
      )}

      {/* While tasks are selected, the bulk bar floats at the bottom of the list, as in Linear (design 1D). The empty
          strip it hangs from sticks to the bottom as the list scrolls, and takes no room. Sticking keeps clear of
          main's bottom padding, the space for the AI bar and the phone's tabs (--page-end); with none, 1.5rem. */}
      {selectedTasks.length ? (
        <div className="pointer-events-none sticky bottom-[max(0rem,calc(1.5rem-var(--page-end,0rem)))] z-20 mt-auto h-0">
          <div
            ref={keepToastsAbove}
            data-bulk-bar=""
            className="pointer-events-auto absolute bottom-0 left-1/2 w-max max-w-[calc(100%-2rem)] -translate-x-1/2 animate-[ui-pop-in_120ms_ease-out]"
          >
            <BulkBar
              tasks={selectedTasks}
              projects={bulkProjects}
              labels={labels ?? []}
              busy={bulkBusy}
              onClear={clearSelection}
              onChange={(change, names) => void applyBulk(change, names)}
              onDelete={() => setConfirmBulkDelete(true)}
              className="shadow-raised"
            />
          </div>
        </div>
      ) : null}

      {/* Phones (#521): Filter and sort as a sheet of chips. */}
      <TaskFilterSheet
        open={filterSheetOpen}
        onOpenChange={setFilterSheetOpen}
        filters={filters}
        onChange={setFilters}
        sort={sortBy}
        onSortChange={setSortBy}
        showTaskIds={showTaskIds}
        onShowTaskIdsChange={setShowTaskIds}
        projects={projects}
        labels={labels ?? []}
        resultCount={visibleTasks.length}
      />

      <ConfirmDialog
        open={confirmBulkDelete}
        title={`Delete ${selectedTasks.length} task${selectedTasks.length === 1 ? "" : "s"}?`}
        message="They move to Trash, where you can restore them. Undo in the next message puts them all back."
        loading={bulkBusy}
        onCancel={() => setConfirmBulkDelete(false)}
        onConfirm={() => void deleteSelected()}
      />

      <ConfirmDialog
        open={Boolean(confirmDelete)}
        title="Delete this task?"
        message={confirmDelete ? `“${confirmDelete.title}” moves to Trash, where you can restore it.` : ""}
        loading={deleting}
        onCancel={() => setConfirmDelete(null)}
        onConfirm={() => {
          if (confirmDelete) void deleteTask(confirmDelete);
        }}
      />

      {sending && sendingTo ? (
        <SendToGithubDialog
          task={sending}
          repository={sendingTo}
          onClose={() => setSending(null)}
          onSent={(updated) => setTasks((current) => current.map((item) => (item.id === updated.id ? asListTask(updated) : item)))}
        />
      ) : null}
    </div>
  );
}
