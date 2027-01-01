import "server-only";

// Imports (#489) in the database: how far each got, written down together with the tasks of each page. What a source has
// to do itself is to read its pages and to save its items as tasks, each of them once: a page that's asked for twice, a
// second tab or an import that's started over must find what's there. The rules without a database are in core.ts.
import type { Prisma, ProjectImport } from "@prisma/client";
import { after } from "next/server";
import { createActivity } from "@/lib/activity";
import type { Db } from "@/lib/db-client";
import { IMPORT_FAILURES_KEPT, readImportFailures, saveInParts, type ImportFailure, type ImportRun } from "@/lib/import/core";
import { appCaller } from "@/lib/mobile/app-caller";
import { prisma } from "@/lib/prisma";
import { notifyLive } from "@/lib/realtime-server";

type Tx = Prisma.TransactionClient;
/** Which import: a project has one at most from each source, such as "github". */
type ImportKey = { projectId: string; source: string };

const toRun = ({ id, scope, position, total, created, skipped, failed, failures, finishedAt }: ProjectImport): ImportRun => ({
  id,
  scope,
  position,
  total,
  created,
  skipped,
  failed,
  failures: readImportFailures(failures),
  finished: finishedAt !== null,
});

/** The project's import from `source`: unfinished, or the last one that finished. */
export async function loadImport({ projectId, source }: ImportKey, db: Db = prisma): Promise<ImportRun | null> {
  const row = await db.projectImport.findUnique({ where: { projectId_source: { projectId, source } } });
  return row && toRun(row);
}

/** Starts an import, in place of the one before it. */
export async function startImport(key: ImportKey, { scope, total }: { scope: string; total: number }, tx: Tx): Promise<ImportRun> {
  await forgetImport(key, tx);
  return toRun(await tx.projectImport.create({ data: { ...key, scope, total } }));
}

/** Forgets how far an import got. The tasks it made stay. */
export async function forgetImport({ projectId, source }: ImportKey, db: Db = prisma) {
  await db.projectImport.deleteMany({ where: { projectId, source } });
}

/** A page of a source's items. */
export type ImportPage<Item> = {
  items: readonly Item[];
  /** What was on it but can't be read. */
  unreadable: readonly ImportFailure[];
  /** Where the next page starts; null after the last one. */
  next: string | null;
};

type SaveItems<Item> = {
  /** Makes a task of each item that isn't one here yet, and gives how many it made. */
  save: (items: readonly Item[], tx: Tx) => Promise<number>;
  /** What people call an item, such as "#12". */
  nameOf: (item: Item) => string;
  /** Who imports, and what Activity says of it, such as "Imported issues from acme/plans". */
  userId: string;
  activity: string;
};

/**
 * Makes tasks of a page's items and writes down how far that brings the import, in a transaction that holds the project
 * locked: both happen, or neither. `run` is the import as it was when the page was read. If it's somewhere else by now, say
 * because another tab was faster, nothing changes. Gives the import as it is then, or null when it was started over.
 */
export async function saveImportPage<Item>(key: ImportKey, run: ImportRun, page: ImportPage<Item>, { save, nameOf, userId, activity }: SaveItems<Item>, tx: Tx): Promise<ImportRun | null> {
  const now = await loadImport(key, tx);
  if (now?.id !== run.id) return null;
  if (now.finished || now.position !== run.position) return now;

  // Each part in a savepoint, so one the database refuses is undone alone.
  const { added, refused } = await saveInParts(page.items, (items) => tx.$transaction((part) => save(items, part)));
  for (const { error } of refused) {
    // Only which error it was: its message can quote the item, which can be private.
    const { name, code } = error as { name?: string; code?: string };
    console.error("import_item_refused", { source: key.source, error: name, code });
  }
  const failures = [...page.unreadable, ...refused.map(({ item }) => ({ item: nameOf(item), reason: "It couldn't be saved here." }))];
  // One entry says it for the whole import.
  if (added > 0 && now.created === 0) {
    await createActivity({ userId, action: "IMPORTED_TASKS", message: activity, entityType: "PROJECT", entityId: key.projectId, projectId: key.projectId }, tx);
  }
  const saved = await tx.projectImport.update({
    where: { id: run.id },
    data: {
      position: page.next,
      created: { increment: added },
      skipped: { increment: page.items.length - refused.length - added },
      failed: { increment: failures.length },
      failures: [...now.failures, ...failures].slice(0, IMPORT_FAILURES_KEPT),
      finishedAt: page.next === null ? new Date() : null,
    },
  });
  return toRun(saved);
}

/** How long after a page an import counts as paused. The next page mostly comes within 2 seconds. */
const PAUSE_MS = 4_000;

/**
 * Tells the project's people about an import's tasks once, when it's finished or nobody asks for the next page, since someone
 * cancelled it or left: telling them with every page would draw what they have open again up to twenty times. `run` is the
 * import as this request left it. Imported tasks have no due date, so the calendar feeds stay as they are.
 */
export function tellWhenImportPauses(key: ImportKey, run: ImportRun) {
  if (run.created === 0) return;
  // No page of the person's own shows what they import on their phone (#786).
  const fromPhone = appCaller() !== null;
  after(async () => {
    if (!run.finished) {
      await new Promise((resolve) => setTimeout(resolve, PAUSE_MS));
      const now = await loadImport(key).catch(() => null);
      // The page after this one tells them.
      if (now && now.position !== run.position) return;
    }
    notifyLive({ projectIds: [key.projectId] }, "change", {}, { fromPhone });
  });
}
