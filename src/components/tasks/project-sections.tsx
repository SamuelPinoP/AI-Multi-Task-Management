"use client";

/**
 * Sections inside a project on the Tasks page (#650, design B). The New section button in a project's band opens
 * the project's sections, a popover on a computer and a sheet on a phone: add one with a name and a color, drag
 * them into order, and rename, recolor, move or delete each from its ⋯. In the band, each section is a colored
 * tag over its tasks with its own fold arrow, + (a new task in it; on a phone that's in its ⋯) and ⋯, and on a
 * computer tasks drag between sections. `useSectionActions` saves the changes; the rules are in
 * src/lib/sections.ts.
 */

import { closestCenter, DndContext, useDraggable, useDroppable, useSensor, useSensors, type Announcements, type Modifier } from "@dnd-kit/core";
import { ArrowDown, ArrowUp, ChevronDown, GripVertical, ListPlus, MoreHorizontal, Palette, Pencil, Plus, Trash2, X } from "lucide-react";
import { useEffect, useId, useRef, useState, type ComponentProps, type Dispatch, type FormEvent, type ReactNode, type Ref, type RefObject, type SetStateAction } from "react";
import { logInAgainAction, SESSION_ENDED_CHANGE } from "@/components/session-ended-text";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Sheet, SheetClose, SheetContent, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { toast } from "@/components/ui/toaster";
import { cn } from "@/lib/cn";
import { DragSensor } from "@/lib/drag-sensor";
import {
  isSectionColor,
  moveInOrder,
  nextSectionColor,
  SECTION_COLORS,
  SECTION_NAME_MAX,
  sectionColorStyle,
  sortSections,
  type DeletedSection,
  type Section,
  type SectionColor,
} from "@/lib/sections";
import { TaskRow } from "./task-row";

/* ----------------------------------------------------------------------------------------------------------------
 * Saving
 * ------------------------------------------------------------------------------------------------------------- */

/** A change the server refused because the session ended: its message says so, with Log in again. */
class SessionEnded extends Error {}

async function sendSection<T>(url: string, method: string, body: unknown, fallback: string): Promise<T> {
  const response = await fetch(url, {
    method,
    ...(body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
  });
  if (response.status === 401) throw new SessionEnded(SESSION_ENDED_CHANGE);
  const data = (await response.json().catch(() => null)) as (T & { error?: string }) | null;
  if (!response.ok || data === null) throw new Error(data?.error || fallback);
  return data;
}

function reportError(error: unknown, fallback: string) {
  if (error instanceof SessionEnded) toast.error(SESSION_ENDED_CHANGE, { action: logInAgainAction });
  else toast.error(error instanceof Error && error.message ? error.message : fallback);
}

export type SectionActions = {
  /** True once it's added; otherwise what to show under the name field ("" when a message said it already). */
  create: (projectId: string, name: string, color: SectionColor) => Promise<true | string>;
  rename: (projectId: string, section: Section, name: string) => Promise<boolean>;
  recolor: (projectId: string, section: Section, color: SectionColor) => void;
  /** Puts the section at `index` in its project's order. */
  move: (projectId: string, sectionId: string, index: number) => void;
  /** Deletes it, keeping its tasks in no section; the message's Undo brings it back. */
  remove: (projectId: string, section: Section) => void;
};

type WithSections = { id: string; sections?: Section[] };

/**
 * The section changes for a page that holds the projects (from /api/projects) in state: each one shows at once
 * where it's safe to, and goes back with a message when the server refuses it. `onTasksChanged` refetches the
 * tasks after a delete or its Undo, which move them out of the section and back.
 */
export function useSectionActions<P extends WithSections>(
  projects: readonly P[],
  setProjects: Dispatch<SetStateAction<P[]>>,
  onTasksChanged: () => void,
): SectionActions {
  const url = (projectId: string, sectionId?: string) =>
    `/api/projects/${encodeURIComponent(projectId)}/sections${sectionId ? `/${encodeURIComponent(sectionId)}` : ""}`;

  function update(projectId: string, change: (sections: Section[]) => Section[]) {
    setProjects((current) =>
      current.map((project) => (project.id === projectId ? { ...project, sections: sortSections(change(project.sections ?? [])) } : project)),
    );
  }
  const put = (section: Section) => (sections: Section[]) => [...sections.filter((item) => item.id !== section.id), section];
  const replace = (section: Section) => (sections: Section[]) => sections.map((item) => (item.id === section.id ? section : item));

  async function restore(projectId: string, deleted: DeletedSection) {
    try {
      const section = await sendSection<Section>(url(projectId), "POST", { restore: deleted }, "Could not bring the section back.");
      update(projectId, put(section));
      onTasksChanged();
      toast.success("Section restored", { description: section.name });
    } catch (error) {
      reportError(error, "Could not bring the section back.");
    }
  }

  return {
    async create(projectId, name, color) {
      try {
        update(projectId, put(await sendSection<Section>(url(projectId), "POST", { name, color }, "Could not add the section.")));
        return true;
      } catch (error) {
        if (!(error instanceof SessionEnded)) return error instanceof Error && error.message ? error.message : "Could not add the section.";
        reportError(error, "");
        return "";
      }
    },
    async rename(projectId, section, name) {
      try {
        update(projectId, replace(await sendSection<Section>(url(projectId, section.id), "PATCH", { name }, "Could not rename the section.")));
        return true;
      } catch (error) {
        reportError(error, "Could not rename the section.");
        return false;
      }
    },
    recolor(projectId, section, color) {
      if (section.color === color) return;
      update(projectId, replace({ ...section, color }));
      sendSection<Section>(url(projectId, section.id), "PATCH", { color }, "Could not change the color.").then(
        (saved) => update(projectId, replace(saved)),
        (error: unknown) => {
          update(projectId, replace(section));
          reportError(error, "Could not change the color.");
        },
      );
    },
    move(projectId, sectionId, index) {
      const before = sortSections(projects.find((project) => project.id === projectId)?.sections ?? []);
      const order = moveInOrder(
        before.map((section) => section.id),
        sectionId,
        index,
      );
      if (order.every((id, position) => before[position]?.id === id)) return;
      update(projectId, (sections) => sections.map((section) => ({ ...section, position: order.indexOf(section.id) })));
      sendSection<Section[]>(url(projectId), "PATCH", { order }, "Could not move the section.").then(
        (saved) => update(projectId, () => saved),
        (error: unknown) => {
          update(projectId, () => before);
          reportError(error, "Could not move the section.");
        },
      );
    },
    remove(projectId, section) {
      sendSection<DeletedSection>(url(projectId, section.id), "DELETE", undefined, "Could not delete the section.").then(
        (deleted) => {
          update(projectId, (sections) => sections.filter((item) => item.id !== section.id));
          onTasksChanged();
          toast.success(`Deleted the “${section.name}” section`, {
            description: deleted.taskIds.length ? "Its tasks stay in the project, in no section." : undefined,
            action: { label: "Undo", onClick: () => void restore(projectId, deleted) },
          });
        },
        (error: unknown) => reportError(error, "Could not delete the section."),
      );
    },
  };
}

/* ----------------------------------------------------------------------------------------------------------------
 * Small pieces
 * ------------------------------------------------------------------------------------------------------------- */

/** A square in the section's color, as in its list and in menus. */
export function SectionSwatch({ color, className }: { color: string; className?: string }) {
  return <span aria-hidden="true" className={cn("h-2.5 w-2.5 shrink-0 rounded-[3px]", className)} style={{ backgroundColor: sectionColorStyle(color).color }} />;
}

/** A section's name as a tag in its color, over its tasks. */
export function SectionTag({ section }: { section: Pick<Section, "name" | "color"> }) {
  return (
    <span
      className="block min-w-0 max-w-full truncate rounded-md px-2 text-[0.8125rem] font-semibold leading-6 max-sm:rounded-[0.4375rem] max-sm:px-2.25 max-sm:text-sm max-sm:leading-6.5"
      style={sectionColorStyle(section.color)}
    >
      {section.name}
    </span>
  );
}

/** The six colors as round swatches, a radio group; `large` makes each a 44px target, for phones. */
export function SectionColorChoices({ value, onChange, large = false }: { value: SectionColor; onChange: (color: SectionColor) => void; large?: boolean }) {
  const name = useId();
  return (
    <div role="radiogroup" aria-label="Section color" className={cn("flex items-center", large ? "justify-between px-0.5" : "gap-2.5 px-1")}>
      {SECTION_COLORS.map((color) => (
        <label key={color.key} title={color.name} className={cn("relative grid cursor-pointer place-items-center", large ? "h-11 w-11" : "h-6 w-6")}>
          <input
            type="radio"
            name={name}
            value={color.key}
            checked={value === color.key}
            onChange={() => onChange(color.key)}
            aria-label={color.name}
            className="peer sr-only"
          />
          <span
            aria-hidden="true"
            className={cn(
              "rounded-full bg-current transition-shadow peer-checked:shadow-[0_0_0_2px_var(--color-raised),0_0_0_4px_currentColor] peer-focus-visible:outline-2 peer-focus-visible:outline-offset-4 peer-focus-visible:outline-accent",
              large ? "h-6.5 w-6.5" : "h-5 w-5",
            )}
            style={{ color: sectionColorStyle(color.key).color }}
          />
        </label>
      ))}
    </div>
  );
}

/** Renaming in place: Enter or leaving the field saves, Escape keeps the old name. `onDone` gets the new name or null. */
function SectionNameField({ initial, onDone, className }: { initial: string; onDone: (name: string | null) => void; className?: string }) {
  const [value, setValue] = useState(initial);
  const input = useRef<HTMLInputElement>(null);
  const finished = useRef(false);
  useEffect(() => {
    // After the menu that asked for it has closed.
    const timer = window.setTimeout(() => {
      input.current?.focus();
      input.current?.select();
    });
    return () => window.clearTimeout(timer);
  }, []);

  function finish(save: boolean) {
    if (finished.current) return;
    finished.current = true;
    const name = value.trim().replace(/\s+/g, " ");
    onDone(save && name && name !== initial ? name : null);
  }

  return (
    <input
      ref={input}
      value={value}
      aria-label={`Rename ${initial}`}
      maxLength={SECTION_NAME_MAX}
      autoComplete="off"
      onChange={(event) => setValue(event.target.value)}
      onKeyDown={(event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          finish(true);
        } else if (event.key === "Escape") {
          event.preventDefault();
          finish(false);
        }
      }}
      onBlur={() => finish(true)}
      className={cn("min-w-0 rounded-md border border-accent bg-surface px-2 text-sm text-ink outline-none ring-[3px] ring-accent/25", className)}
    />
  );
}

/** A section's ⋯: on a phone, New task in it first; then Rename, Color, Move up and down, and Delete section. */
function SectionMenu({
  section,
  index,
  total,
  onNewTask,
  onRename,
  onRecolor,
  onMove,
  onDelete,
  className,
  iconClassName = "h-4 w-4",
}: {
  section: Section;
  index: number;
  total: number;
  onNewTask?: () => void;
  onRename: () => void;
  onRecolor: (color: SectionColor) => void;
  onMove: (index: number) => void;
  onDelete: () => void;
  className: string;
  iconClassName?: string;
}) {
  // New task and Rename put the keyboard somewhere else (the New task pop-up, the name field), so they run once the
  // menu has closed and given up the keyboard, instead of the menu then taking it back to ⋯.
  const afterClose = useRef<(() => void) | null>(null);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger aria-label={`More for ${section.name}`} title="More" className={className}>
        <MoreHorizontal aria-hidden="true" className={iconClassName} />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        onCloseAutoFocus={(event) => {
          const run = afterClose.current;
          if (!run) return;
          afterClose.current = null;
          event.preventDefault();
          run();
        }}
      >
        {onNewTask ? (
          <>
            <DropdownMenuItem
              onSelect={() => {
                afterClose.current = onNewTask;
              }}
            >
              <Plus />
              New task in {section.name}
            </DropdownMenuItem>
            <DropdownMenuSeparator />
          </>
        ) : null}
        <DropdownMenuItem
          onSelect={() => {
            afterClose.current = onRename;
          }}
        >
          <Pencil />
          Rename
        </DropdownMenuItem>
        <DropdownMenuSub>
          <DropdownMenuSubTrigger>
            <Palette />
            Color
          </DropdownMenuSubTrigger>
          <DropdownMenuSubContent>
            <DropdownMenuRadioGroup value={section.color} onValueChange={(value) => {
                if (isSectionColor(value)) onRecolor(value);
              }}>
              {SECTION_COLORS.map((color) => (
                <DropdownMenuRadioItem key={color.key} value={color.key}>
                  <SectionSwatch color={color.key} />
                  {color.name}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </DropdownMenuSubContent>
        </DropdownMenuSub>
        <DropdownMenuItem disabled={index <= 0} onSelect={() => onMove(index - 1)}>
          <ArrowUp />
          Move up
        </DropdownMenuItem>
        <DropdownMenuItem disabled={index >= total - 1} onSelect={() => onMove(index + 1)}>
          <ArrowDown />
          Move down
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={onDelete} className="text-danger [&_svg]:text-danger">
          <Trash2 />
          Delete section
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** A section's small square buttons (+ and ⋯); 44px on phones. */
const sectionButtonClass =
  "grid h-7 w-7 shrink-0 place-items-center rounded-md text-muted outline-none transition-colors hover:bg-surface-hover hover:text-ink focus-visible:ring-2 focus-visible:ring-accent data-[state=open]:bg-surface-hover data-[state=open]:text-ink max-sm:h-11 max-sm:w-11 max-sm:rounded-[0.625rem]";

/* ----------------------------------------------------------------------------------------------------------------
 * New section: the project's sections in a popover (computers) or a sheet (phones)
 * ------------------------------------------------------------------------------------------------------------- */

type PanelProps = {
  projectId: string;
  sections: readonly Section[];
  /** Each section's active tasks. */
  counts: ReadonlyMap<string, number>;
  actions: SectionActions;
  /** The phone's sheet: 48px rows and 44px controls. */
  large: boolean;
  renamingId: string | null;
  onRenamingChange: (id: string | null) => void;
  inputRef: RefObject<HTMLInputElement | null>;
};

/** Keeps a dragged row in its column. */
const verticalOnly: Modifier = ({ transform }) => ({ ...transform, x: 0 });

function SectionRow({
  projectId,
  section,
  index,
  total,
  count,
  actions,
  large,
  renaming,
  onRenamingChange,
  dropLine,
}: Pick<PanelProps, "projectId" | "actions" | "large" | "onRenamingChange"> & {
  section: Section;
  index: number;
  total: number;
  count: number;
  renaming: boolean;
  /** Where the dragged section would land, when it's over this one. */
  dropLine: "above" | "below" | null;
}) {
  const { listeners, setNodeRef: setHandleRef, transform, isDragging } = useDraggable({ id: section.id, disabled: renaming });
  const { setNodeRef: setRowRef } = useDroppable({ id: section.id });
  return (
    <li
      ref={setRowRef}
      className={cn(
        "relative flex items-center bg-raised",
        large ? "h-12 gap-2.5 border-b border-line" : "h-9 gap-2 rounded-lg pl-1 pr-1",
        isDragging && "z-10 rounded-lg shadow-raised",
      )}
      style={transform ? { transform: `translate3d(0, ${transform.y}px, 0)` } : undefined}
    >
      {/* Drag to reorder; the keyboard moves a section with Move up and Move down in its ⋯. */}
      <span
        ref={setHandleRef}
        {...listeners}
        aria-hidden="true"
        title="Drag to reorder"
        className={cn("grid shrink-0 cursor-grab touch-none place-items-center text-muted active:cursor-grabbing", large ? "h-11 w-6" : "h-7 w-5")}
      >
        <GripVertical className={large ? "h-4 w-4" : "h-3.5 w-3.5"} />
      </span>
      <SectionSwatch color={section.color} className={large ? "h-3 w-3" : undefined} />
      {renaming ? (
        <SectionNameField
          initial={section.name}
          onDone={(name) => {
            onRenamingChange(null);
            if (name) void actions.rename(projectId, section, name);
          }}
          className={cn("flex-1", large ? "h-10 text-base" : "h-7")}
        />
      ) : (
        <span className={cn("min-w-0 flex-1 truncate", large ? "text-base" : "text-sm")}>{section.name}</span>
      )}
      <span className="shrink-0 font-mono text-[0.78125rem] tabular-nums text-muted">
        {count}
        <span className="sr-only"> active</span>
      </span>
      <SectionMenu
        section={section}
        index={index}
        total={total}
        onRename={() => onRenamingChange(section.id)}
        onRecolor={(color) => actions.recolor(projectId, section, color)}
        onMove={(to) => actions.move(projectId, section.id, to)}
        onDelete={() => actions.remove(projectId, section)}
        className={cn(sectionButtonClass, large && "-mr-2.5")}
        iconClassName={large ? "h-5 w-5" : "h-4 w-4"}
      />
      {dropLine ? (
        <span
          aria-hidden="true"
          className={cn("pointer-events-none absolute inset-x-1 h-0.5 rounded-full bg-accent", dropLine === "above" ? "-top-px" : "-bottom-px")}
        />
      ) : null}
    </li>
  );
}

function SectionRows({ projectId, sections, counts, actions, large, renamingId, onRenamingChange }: Omit<PanelProps, "inputRef">) {
  const sensors = useSensors(useSensor(DragSensor, { activationConstraint: { distance: 4 } }));
  const [drag, setDrag] = useState<{ id: string; overId: string | null } | null>(null);
  const ids = sections.map((section) => section.id);
  const nameOf = (id: string | number) => sections.find((section) => section.id === String(id))?.name ?? "the section";
  const announcements: Announcements = {
    onDragStart: ({ active }) => `Picked up ${nameOf(active.id)}.`,
    onDragOver: ({ active, over }) => (over ? `${nameOf(active.id)} is over ${nameOf(over.id)}.` : `${nameOf(active.id)} is not over a section.`),
    onDragEnd: ({ active, over }) => (over ? `${nameOf(active.id)} was dropped at ${nameOf(over.id)}.` : `${nameOf(active.id)} was dropped.`),
    onDragCancel: ({ active }) => `Moving ${nameOf(active.id)} was cancelled.`,
  };

  if (!sections.length) {
    return (
      <p className={cn("text-muted", large ? "py-3 text-[0.9375rem]" : "px-2.5 py-2 text-sm")}>No sections yet. Name the first one below, such as Design.</p>
    );
  }
  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCenter}
      modifiers={[verticalOnly]}
      accessibility={{ announcements }}
      onDragStart={({ active }) => setDrag({ id: String(active.id), overId: null })}
      onDragOver={({ over }) => setDrag((current) => (current ? { ...current, overId: over ? String(over.id) : null } : current))}
      onDragEnd={({ active, over }) => {
        setDrag(null);
        if (over && over.id !== active.id) actions.move(projectId, String(active.id), ids.indexOf(String(over.id)));
      }}
      onDragCancel={() => setDrag(null)}
    >
      <ul aria-label="Sections" className={cn("relative", !large && "max-h-[min(20rem,50dvh)] overflow-y-auto")}>
        {sections.map((section, index) => (
          <SectionRow
            key={section.id}
            projectId={projectId}
            section={section}
            index={index}
            total={sections.length}
            count={counts.get(section.id) ?? 0}
            actions={actions}
            large={large}
            renaming={renamingId === section.id}
            onRenamingChange={onRenamingChange}
            dropLine={drag && drag.overId === section.id && drag.id !== section.id ? (ids.indexOf(drag.id) < index ? "below" : "above") : null}
          />
        ))}
      </ul>
    </DndContext>
  );
}

function SectionsPanel(props: PanelProps) {
  const { projectId, sections, actions, large, inputRef } = props;
  const inputId = useId();
  const errorId = useId();
  const [name, setName] = useState("");
  // The color picked for the next section; until someone picks one, the first color the project isn't using.
  const [picked, setPicked] = useState<SectionColor | null>(null);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [announcement, setAnnouncement] = useState("");
  const color = picked ?? nextSectionColor(sections.map((section) => section.color));

  async function add(event: FormEvent) {
    event.preventDefault();
    const clean = name.trim().replace(/\s+/g, " ");
    if (!clean || saving) return;
    setSaving(true);
    const result = await actions.create(projectId, clean, color);
    setSaving(false);
    if (result === true) {
      setName("");
      setPicked(null);
      setError("");
      setAnnouncement(`Added ${clean}.`);
    } else {
      setError(result);
    }
    inputRef.current?.focus();
  }

  return (
    <>
      <SectionRows {...props} />
      {large ? null : <div aria-hidden="true" className="mx-1.5 my-1 h-px bg-line" />}
      <form onSubmit={(event) => void add(event)} className={cn("grid", large ? "gap-2 pt-3.5" : "gap-2.5 px-1.5 pb-1.5 pt-2")}>
        <div className={cn("flex", large ? "gap-2" : "gap-1.5")}>
          <label htmlFor={inputId} className="sr-only">
            New section name
          </label>
          <input
            ref={inputRef}
            id={inputId}
            value={name}
            onChange={(event) => {
              setName(event.target.value);
              setError("");
            }}
            placeholder="New section"
            maxLength={SECTION_NAME_MAX}
            autoComplete="off"
            enterKeyHint="done"
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? errorId : undefined}
            className={cn(
              "min-w-0 flex-1 border border-line bg-surface text-ink outline-none placeholder:text-muted focus:border-accent focus:ring-[3px] focus:ring-accent/25",
              large ? "h-11 rounded-[0.625rem] px-3 text-base" : "h-8 rounded-lg px-2.5 text-sm",
            )}
          />
          <button
            type="submit"
            disabled={saving || !name.trim()}
            className={cn(
              "shrink-0 bg-accent font-semibold text-accent-ink outline-none transition-colors hover:bg-accent-hover focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-raised disabled:cursor-not-allowed disabled:opacity-60",
              large ? "h-11 rounded-[0.625rem] px-4 text-[0.9375rem]" : "h-8 rounded-lg px-3 text-[0.8125rem]",
            )}
          >
            Add
          </button>
        </div>
        {error ? (
          <p id={errorId} role="alert" className="px-0.5 text-xs text-danger">
            {error}
          </p>
        ) : null}
        <SectionColorChoices value={color} onChange={setPicked} large={large} />
      </form>
      <p aria-live="polite" className="sr-only">
        {announcement}
      </p>
    </>
  );
}

/**
 * The band's New section button (#650, design B): the project's sections with their counts, and a field to add one
 * with a color. A popover on a computer; a sheet on a phone, with thumb-sized rows and controls.
 */
export function NewSectionButton({
  project,
  sections,
  counts,
  actions,
  phone,
  className,
}: {
  project: { id: string; name: string; color: string };
  sections: readonly Section[];
  counts: ReadonlyMap<string, number>;
  actions: SectionActions;
  phone: boolean;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const titleId = useId();

  function changeOpen(next: boolean) {
    setOpen(next);
    if (!next) setRenamingId(null);
  }
  // Opening it is for adding a section, so the name field takes the keyboard.
  function focusName(event: Event) {
    event.preventDefault();
    inputRef.current?.focus();
  }
  // Escape in a name being changed keeps the old name and leaves the list open.
  function keepOpenWhileRenaming(event: KeyboardEvent) {
    if (renamingId) event.preventDefault();
  }

  const panel = (
    <SectionsPanel
      projectId={project.id}
      sections={sections}
      counts={counts}
      actions={actions}
      large={phone}
      renamingId={renamingId}
      onRenamingChange={setRenamingId}
      inputRef={inputRef}
    />
  );
  const trigger = (
    <button type="button" aria-label="New section" title="New section" className={className}>
      <ListPlus aria-hidden="true" className="h-4 w-4 max-sm:h-5 max-sm:w-5" />
    </button>
  );

  if (phone) {
    return (
      <Sheet open={open} onOpenChange={changeOpen}>
        <SheetTrigger asChild>{trigger}</SheetTrigger>
        <SheetContent
          side="bottom"
          hideClose
          aria-describedby={undefined}
          onOpenAutoFocus={focusName}
          onEscapeKeyDown={keepOpenWhileRenaming}
          className="gap-0 px-4 pb-[max(1.25rem,env(safe-area-inset-bottom))] pt-2"
        >
          <span aria-hidden="true" className="mx-auto mb-1 h-1 w-9 shrink-0 rounded-full bg-line" />
          <div className="flex h-11 shrink-0 items-center gap-2">
            <SheetTitle className="text-[1.0625rem] leading-6">
              Sections<span className="sr-only"> in {project.name}</span>
            </SheetTitle>
            <span aria-hidden="true" className="ml-1 h-2 w-2 shrink-0 rounded-[2px]" style={{ backgroundColor: project.color }} />
            <span aria-hidden="true" className="min-w-0 truncate text-[0.8125rem] text-muted">
              {project.name}
            </span>
            <span aria-hidden="true" className="flex-1" />
            <SheetClose
              aria-label="Close"
              className="-mr-2.5 grid h-11 w-11 shrink-0 place-items-center rounded-[0.625rem] text-muted outline-none transition-colors hover:bg-surface-hover hover:text-ink focus-visible:ring-2 focus-visible:ring-accent"
            >
              <X aria-hidden="true" className="h-5 w-5" />
            </SheetClose>
          </div>
          {panel}
        </SheetContent>
      </Sheet>
    );
  }
  return (
    <Popover open={open} onOpenChange={changeOpen}>
      <PopoverTrigger asChild>{trigger}</PopoverTrigger>
      <PopoverContent
        align="end"
        aria-labelledby={titleId}
        onOpenAutoFocus={focusName}
        onEscapeKeyDown={keepOpenWhileRenaming}
        className="w-80 p-1"
      >
        <p id={titleId} className="px-2.5 pb-1.5 pt-2 text-[0.78125rem] leading-4.5 text-muted">
          Sections in {project.name}
        </p>
        {panel}
      </PopoverContent>
    </Popover>
  );
}

/* ----------------------------------------------------------------------------------------------------------------
 * In the band: sections over their tasks, and dragging tasks between them (computers)
 * ------------------------------------------------------------------------------------------------------------- */

/** Where dragged tasks land: a section of their project, or none (the band's tasks above its sections). */
export type TaskDropTarget = { projectId: string; sectionId: string | null; name: string | null };

/**
 * One section in a project's band: its header (fold arrow, colored tag, count, + and ⋯) over its tasks, passed as
 * `children`, or `emptyText` when it has none. On a computer the whole of it takes dropped tasks.
 */
export function SectionBlock({
  projectId,
  section,
  index,
  total,
  count,
  folded,
  onToggleFold,
  phone,
  actions,
  onNewTask,
  dropDisabled,
  emptyText,
  children,
}: {
  projectId: string;
  section: Section;
  index: number;
  total: number;
  /** Its active tasks shown. */
  count: number;
  folded: boolean;
  onToggleFold: () => void;
  phone: boolean;
  actions: SectionActions;
  /** The New task pop-up with this project and section picked (#667). */
  onNewTask: () => void;
  dropDisabled: boolean;
  emptyText: string;
  children?: ReactNode;
}) {
  const headingId = `project-section-${section.id}`;
  const tasksId = `${headingId}-tasks`;
  const [renaming, setRenaming] = useState(false);
  const { setNodeRef, isOver } = useDroppable({
    id: `section:${section.id}`,
    data: { projectId, sectionId: section.id, name: section.name } satisfies TaskDropTarget,
    disabled: dropDisabled,
  });

  return (
    <section ref={setNodeRef} aria-labelledby={headingId} className={cn("transition-colors", isOver && "bg-accent-soft/50")}>
      {/* The fold arrow sits in the tasks' select-box column, and the tag starts where their titles do. */}
      <div className="flex h-11 items-center gap-2.5 pl-2 pr-2.5 pt-2 max-sm:h-12 max-sm:gap-2 max-sm:pl-3.5 max-sm:pr-1 max-sm:pt-1">
        <button
          type="button"
          aria-expanded={!folded}
          aria-controls={folded ? undefined : tasksId}
          aria-label={`${folded ? "Unfold" : "Fold"} ${section.name}`}
          title={folded ? "Unfold" : "Fold"}
          onClick={onToggleFold}
          className="grid h-7 w-7 shrink-0 place-items-center rounded-md text-muted outline-none transition-colors hover:bg-surface-hover hover:text-ink focus-visible:ring-2 focus-visible:ring-accent"
        >
          <ChevronDown aria-hidden="true" className={cn("h-3.5 w-3.5 transition-transform", folded && "-rotate-90")} />
        </button>
        <h3 id={headingId} className="flex min-w-0">
          {renaming ? (
            <SectionNameField
              initial={section.name}
              onDone={(name) => {
                setRenaming(false);
                if (name) void actions.rename(projectId, section, name);
              }}
              className="h-7 w-56 max-w-full max-sm:h-8 max-sm:text-base"
            />
          ) : (
            <SectionTag section={section} />
          )}
        </h3>
        <span className="shrink-0 font-mono text-[0.78125rem] tabular-nums text-muted">
          {count}
          <span className="sr-only"> active</span>
        </span>
        <span aria-hidden="true" className="flex-1" />
        {phone ? null : (
          <button type="button" aria-label={`New task in ${section.name}`} title={`New task in ${section.name}`} onClick={onNewTask} className={sectionButtonClass}>
            <Plus aria-hidden="true" className="h-4 w-4" />
          </button>
        )}
        <SectionMenu
          section={section}
          index={index}
          total={total}
          onNewTask={phone ? onNewTask : undefined}
          onRename={() => setRenaming(true)}
          onRecolor={(color) => actions.recolor(projectId, section, color)}
          onMove={(to) => actions.move(projectId, section.id, to)}
          onDelete={() => actions.remove(projectId, section)}
          className={sectionButtonClass}
          iconClassName="h-4 w-4 max-sm:h-5 max-sm:w-5"
        />
      </div>
      {folded ? null : (
        <div id={tasksId}>
          {children ?? <p className="py-2 pl-11.5 pr-3 text-[0.8125rem] text-muted max-sm:py-2.5 max-sm:pl-12.5 max-sm:pr-3.5">{emptyText}</p>}
        </div>
      )}
    </section>
  );
}

/**
 * A band's tasks in no section, above its sections, which take tasks dropped out of a section. While a task in a
 * section is dragged and none are here, `placeholder` shows where to drop it.
 */
export function LooseTasks({ projectId, dropDisabled, placeholder, children }: { projectId: string; dropDisabled: boolean; placeholder: boolean; children?: ReactNode }) {
  const { setNodeRef, isOver } = useDroppable({
    id: `loose:${projectId}`,
    data: { projectId, sectionId: null, name: null } satisfies TaskDropTarget,
    disabled: dropDisabled,
  });
  return (
    <div ref={setNodeRef} className={cn("transition-colors", isOver && "bg-accent-soft/50")}>
      {children}
      {placeholder ? (
        <p className="mx-2 my-1 flex h-9 items-center rounded-lg border border-dashed border-line pl-9.5 text-[0.8125rem] text-muted">No section</p>
      ) : null}
    </div>
  );
}

function assignRef<T>(ref: Ref<T> | undefined, value: T | null) {
  if (typeof ref === "function") ref(value);
  else if (ref) ref.current = value;
}

/** A task row that drags into another section of its project (computers). */
export function DraggableTaskRow({ ref, ...props }: ComponentProps<typeof TaskRow>) {
  const { listeners, setNodeRef, isDragging } = useDraggable({ id: props.task.id });
  return (
    <TaskRow
      {...props}
      ref={(node) => {
        setNodeRef(node);
        assignRef(ref, node);
      }}
      dragListeners={listeners}
      dragging={isDragging}
    />
  );
}

/**
 * Keeps the dragged tasks' chip at the pointer, wherever on the row the drag started. The row is measured once the
 * drag has started, after "No section" may have pushed it down, so the chip is placed from the pointer, not the row.
 */
export const chipAtPointer: Modifier = ({ activatorEvent, activeNodeRect, transform }) => {
  if (!activeNodeRect || !(activatorEvent instanceof MouseEvent)) return transform;
  return {
    ...transform,
    x: transform.x + activatorEvent.clientX - activeNodeRect.left - 12,
    y: transform.y + activatorEvent.clientY - activeNodeRect.top - activeNodeRect.height / 2,
  };
};

/** What follows the pointer while tasks are dragged: the task's title, and how many more come along. */
export function TaskDragChip({ title, count }: { title: string; count: number }) {
  return (
    <div className="flex h-full items-center">
      <div className="flex max-w-80 items-center gap-2 rounded-lg border border-line bg-raised px-3 py-1.5 text-sm text-ink shadow-raised">
        <span className="truncate">{title}</span>
        {count > 1 ? <span className="shrink-0 rounded-full bg-accent px-1.5 text-2xs font-bold text-accent-ink">+{count - 1}</span> : null}
      </div>
    </div>
  );
}
