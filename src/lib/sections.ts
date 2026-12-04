/**
 * Sections inside a project (#650, design B): a project's tasks split into parts people name, such as
 * Security, Design, Engineering and Business. A task sits in one section of its own project, or in
 * none. This file holds the colors, the name rules and the order, with no server imports, so pages,
 * components and API routes share them; `src/lib/section-writes.ts` changes the sections.
 */

/** The colors a section picks from, in the order new sections take them. The theme sets each shade (globals.css). */
export const SECTION_COLORS = [
  { key: "rose", name: "Rose" },
  { key: "violet", name: "Violet" },
  { key: "blue", name: "Blue" },
  { key: "amber", name: "Amber" },
  { key: "teal", name: "Teal" },
  { key: "slate", name: "Slate" },
] as const;

export type SectionColor = (typeof SECTION_COLORS)[number]["key"];

export const SECTION_NAME_MAX = 60;

/** How many sections one project can have. */
export const SECTIONS_PER_PROJECT_MAX = 50;

/** A section as /api/projects returns it, in its project's `sections`. */
export type Section = { id: string; name: string; color: SectionColor; position: number };

export function isSectionColor(value: unknown): value is SectionColor {
  return typeof value === "string" && SECTION_COLORS.some((color) => color.key === value);
}

export function sectionColorName(color: string) {
  return SECTION_COLORS.find((item) => item.key === color)?.name ?? "Slate";
}

/** The section's name color and its tint behind it, as CSS colors that follow the theme. */
export function sectionColorStyle(color: string) {
  const key = isSectionColor(color) ? color : "slate";
  return { color: `var(--section-${key})`, backgroundColor: `var(--section-${key}-soft)` };
}

/** The trimmed name with inner spaces collapsed, or null when it's empty or too long. */
export function cleanSectionName(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const name = value.trim().replace(/\s+/g, " ");
  return name && name.length <= SECTION_NAME_MAX ? name : null;
}

/** Names are unique in a project ignoring case: "Design" and "design" are the same section. */
export function sectionNameKey(name: string) {
  return name.trim().replace(/\s+/g, " ").toLocaleLowerCase("en-US");
}

/** The color for a new section: the first not in use in its project yet, then round the palette again. */
export function nextSectionColor(usedColors: readonly string[]): SectionColor {
  const used = new Set(usedColors);
  const free = SECTION_COLORS.find((color) => !used.has(color.key));
  return (free ?? SECTION_COLORS[usedColors.length % SECTION_COLORS.length]).key;
}

/** Sections in their project's order. */
export function sortSections<T extends { position: number }>(sections: readonly T[]) {
  return [...sections].sort((a, b) => a.position - b.position);
}

/** A new order for a project's sections: every one of `ids` exactly once, or null when the list doesn't match them. */
export function parseSectionOrder(value: unknown, ids: readonly string[]): string[] | null {
  if (!Array.isArray(value) || value.length !== ids.length) return null;
  const known = new Set(ids);
  const seen = new Set<string>();
  for (const id of value) {
    if (typeof id !== "string" || !known.has(id) || seen.has(id)) return null;
    seen.add(id);
  }
  return value as string[];
}

/** `ids` with `id` moved to `index`, for dragging a section or moving it with the keyboard. */
export function moveInOrder(ids: readonly string[], id: string, index: number) {
  const from = ids.indexOf(id);
  if (from < 0) return [...ids];
  const next = ids.filter((item) => item !== id);
  next.splice(Math.max(0, Math.min(index, next.length)), 0, id);
  return next;
}

/**
 * A project's tasks by section, each list in the order given: first the tasks in no section, or in a
 * section that's gone, then each section's tasks, in the sections' order.
 */
export function groupTasksBySection<T extends { sectionId?: string | null }, S extends { id: string }>(tasks: readonly T[], sections: readonly S[]) {
  const known = new Set(sections.map((section) => section.id));
  return {
    loose: tasks.filter((task) => !task.sectionId || !known.has(task.sectionId)),
    sections: sections.map((section) => ({ section, tasks: tasks.filter((task) => task.sectionId === section.id) })),
  };
}

/** A deleted section and the tasks that were in it, as DELETE returns them and Undo sends them back. */
export type DeletedSection = { section: Section; taskIds: string[] };

function isId(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 64;
}

/** Checks Undo's copy of a deleted section; null when anything is off. */
export function parseDeletedSection(value: unknown): DeletedSection | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const raw = value as { section?: unknown; taskIds?: unknown };
  const section = raw.section as Record<string, unknown> | null | undefined;
  if (!section || typeof section !== "object") return null;
  const name = cleanSectionName(section.name);
  if (!isId(section.id) || !name || !isSectionColor(section.color)) return null;
  if (typeof section.position !== "number" || !Number.isInteger(section.position) || section.position < 0) return null;
  if (!Array.isArray(raw.taskIds) || raw.taskIds.length > 5000 || !raw.taskIds.every(isId)) return null;
  return { section: { id: section.id, name, color: section.color, position: section.position }, taskIds: [...new Set(raw.taskIds as string[])] };
}
