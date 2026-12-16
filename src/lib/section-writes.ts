import "server-only";

// Sections inside a project (#650): creating, renaming, recoloring, ordering, deleting and restoring
// them, shared by the routes under /api/projects/[id]/sections. Everyone in a project sees its
// sections; whoever can edit its tasks changes them. Deleting a section keeps its tasks, which the
// database leaves with no section, and Undo brings the section back with the tasks still in no
// section. The rules without server imports are in src/lib/sections.ts.
import type { Prisma } from "@prisma/client";
import type { Db } from "@/lib/db-client";
import { prisma } from "@/lib/prisma";
import { canEditProjectContent, getProjectAccess, unauthorizedProjectResponse } from "@/lib/project-access";
import {
  cleanSectionName,
  isSectionColor,
  nextSectionColor,
  SECTION_NAME_MAX,
  sectionNameKey,
  SECTIONS_PER_PROJECT_MAX,
  type DeletedSection,
  type Section,
} from "@/lib/sections";
import { refuse, type WriteActor, type WriteRefusal, type WriteResult } from "@/lib/writes";

/** A section's fields as the API returns them. */
export const SECTION_SELECT = { id: true, name: true, color: true, position: true } satisfies Prisma.ProjectSectionSelect;

/** A project's sections in order, as /api/projects includes them. */
export const SECTIONS_INCLUDE = { select: SECTION_SELECT, orderBy: [{ position: "asc" }, { createdAt: "asc" }] } satisfies Prisma.Project$sectionsArgs;

const NAME_ERROR = `Give the section a name of up to ${SECTION_NAME_MAX} characters.`;
const COLOR_ERROR = "Pick one of the section colors.";

function asSection(row: { id: string; name: string; color: string; position: number }): Section {
  return { ...row, color: isSectionColor(row.color) ? row.color : "slate" };
}

/** Null when the person can change the project's sections; otherwise the refusal. */
async function refuseUnlessEditable(projectId: string, actor: WriteActor, db: Db): Promise<WriteRefusal | null> {
  const access = await getProjectAccess(projectId, actor.id, db);
  if (!access) return refuse(404, "Project not found");
  if (!canEditProjectContent(access)) return refuse(403, unauthorizedProjectResponse("change sections").error);
  return null;
}

function sameName(sections: readonly { id: string; name: string }[], name: string, exceptId?: string) {
  const key = sectionNameKey(name);
  return sections.find((section) => section.id !== exceptId && sectionNameKey(section.name) === key);
}

/** Adds a section at the end of the project's, in `color` or the next color the project isn't using. */
export async function createSection(
  actor: WriteActor,
  projectId: string,
  input: { name: unknown; color?: unknown },
  db: Db = prisma,
): Promise<WriteResult<Section>> {
  const refusal = await refuseUnlessEditable(projectId, actor, db);
  if (refusal) return refusal;
  const name = cleanSectionName(input.name);
  if (!name) return refuse(400, NAME_ERROR);
  if (input.color !== undefined && !isSectionColor(input.color)) return refuse(400, COLOR_ERROR);

  const sections = await db.projectSection.findMany({ where: { projectId }, select: { id: true, name: true, color: true, position: true } });
  if (sections.length >= SECTIONS_PER_PROJECT_MAX) {
    return refuse(400, `This project already has ${SECTIONS_PER_PROJECT_MAX} sections. Delete one first.`);
  }
  const taken = sameName(sections, name);
  if (taken) return refuse(409, `“${taken.name}” is already a section in this project.`);

  const section = await db.projectSection.create({
    data: {
      projectId,
      name,
      color: isSectionColor(input.color) ? input.color : nextSectionColor(sections.map((item) => item.color)),
      position: sections.reduce((last, item) => Math.max(last, item.position + 1), 0),
    },
    select: SECTION_SELECT,
  });
  return { ok: true, value: asSection(section), followUp: { live: { projectIds: [projectId] } } };
}

/** Renames a section or changes its color; fields left out stay as they are. */
export async function updateSection(
  actor: WriteActor,
  projectId: string,
  sectionId: string,
  input: { name?: unknown; color?: unknown },
  db: Db = prisma,
): Promise<WriteResult<Section>> {
  const refusal = await refuseUnlessEditable(projectId, actor, db);
  if (refusal) return refusal;
  const sections = await db.projectSection.findMany({ where: { projectId }, select: { id: true, name: true } });
  if (!sections.some((section) => section.id === sectionId)) return refuse(404, "Section not found");

  const data: Prisma.ProjectSectionUpdateInput = {};
  if (input.name !== undefined) {
    const name = cleanSectionName(input.name);
    if (!name) return refuse(400, NAME_ERROR);
    const taken = sameName(sections, name, sectionId);
    if (taken) return refuse(409, `“${taken.name}” is already a section in this project.`);
    data.name = name;
  }
  if (input.color !== undefined) {
    if (!isSectionColor(input.color)) return refuse(400, COLOR_ERROR);
    data.color = input.color;
  }
  if (!Object.keys(data).length) return refuse(400, "Say what to change.");

  const section = await db.projectSection.update({ where: { id: sectionId }, data, select: SECTION_SELECT });
  return { ok: true, value: asSection(section), followUp: { live: { projectIds: [projectId] } } };
}

/** Puts the project's sections in the order of `ids`, which must name each of them once. */
export async function orderSections(actor: WriteActor, projectId: string, ids: unknown, db: Db = prisma): Promise<WriteResult<Section[]>> {
  const refusal = await refuseUnlessEditable(projectId, actor, db);
  if (refusal) return refusal;
  const sections = await db.projectSection.findMany({ where: { projectId }, select: { id: true } });
  const known = new Set(sections.map((section) => section.id));
  if (!Array.isArray(ids) || ids.length !== known.size || new Set(ids).size !== ids.length || !ids.every((id) => typeof id === "string" && known.has(id))) {
    return refuse(409, "The sections changed in the meantime. Reload the page and try again.");
  }
  for (const [position, id] of (ids as string[]).entries()) {
    await db.projectSection.update({ where: { id }, data: { position }, select: { id: true } });
  }
  const ordered = await db.projectSection.findMany({ where: { projectId }, ...SECTIONS_INCLUDE });
  return { ok: true, value: ordered.map(asSection), followUp: { live: { projectIds: [projectId] } } };
}

/**
 * Deletes a section. Its tasks stay in the project with no section (the database clears their
 * `sectionId`), and the answer lists them, so Undo can put them back.
 */
export async function deleteSection(actor: WriteActor, projectId: string, sectionId: string, db: Db = prisma): Promise<WriteResult<DeletedSection>> {
  const refusal = await refuseUnlessEditable(projectId, actor, db);
  if (refusal) return refusal;
  const section = await db.projectSection.findFirst({ where: { id: sectionId, projectId }, select: SECTION_SELECT });
  if (!section) return refuse(404, "Section not found");
  // Trashed tasks too: restoring one later finds it back in the section.
  const tasks = await db.task.findMany({ where: { sectionId }, select: { id: true } });
  await db.projectSection.delete({ where: { id: sectionId } });
  return { ok: true, value: { section: asSection(section), taskIds: tasks.map((task) => task.id) }, followUp: { live: { projectIds: [projectId] } } };
}

/**
 * Undo for deleteSection: the section comes back where it was, with the tasks that are still in the
 * project with no section since. Tasks moved elsewhere in the meantime stay where they are.
 */
export async function restoreSection(actor: WriteActor, projectId: string, deleted: DeletedSection, db: Db = prisma): Promise<WriteResult<Section>> {
  const refusal = await refuseUnlessEditable(projectId, actor, db);
  if (refusal) return refusal;
  const sections = await db.projectSection.findMany({ where: { projectId }, select: { id: true, name: true } });
  if (sections.some((section) => section.id === deleted.section.id)) return refuse(409, "That section is back already.");
  if (await db.projectSection.findUnique({ where: { id: deleted.section.id }, select: { id: true } })) return refuse(400, "Invalid section");
  if (sections.length >= SECTIONS_PER_PROJECT_MAX) {
    return refuse(400, `This project already has ${SECTIONS_PER_PROJECT_MAX} sections. Delete one first.`);
  }
  const taken = sameName(sections, deleted.section.name);
  if (taken) return refuse(409, `“${taken.name}” is a section in this project again, so the old one can't come back.`);

  const section = await db.projectSection.create({ data: { ...deleted.section, projectId }, select: SECTION_SELECT });
  if (deleted.taskIds.length) {
    await db.task.updateMany({ where: { id: { in: deleted.taskIds }, projectId, sectionId: null }, data: { sectionId: section.id } });
  }
  return { ok: true, value: asSection(section), followUp: { live: { projectIds: [projectId] } } };
}

/**
 * Checks that `sectionId` is one of the project's sections: the section, or a refusal. A task can
 * only sit in a section of its own project.
 */
export async function findSectionFor(projectId: string | null, sectionId: string, db: Db = prisma) {
  if (!projectId) return refuse(400, "A task needs a project to be in a section.");
  const section = await db.projectSection.findFirst({ where: { id: sectionId, projectId }, select: { id: true, name: true } });
  return section ?? refuse(400, "Invalid section");
}
