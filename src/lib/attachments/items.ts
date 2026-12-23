import "server-only";

// What files can be attached to (#743), and all that differs from one kind of item to another. To attach files to another
// kind, such as a comment or an event:
//
// 1. give it a column in the schema's `Attachment`, and put it in the check `Attachment_one_parent` (a migration);
// 2. add its name to `ATTACHMENT_PARENTS` (core.ts); the type checker then asks for its line in every list below, and a
//    unit test for its place in the workspace stamp (src/lib/workspace-stamp.ts);
// 3. show `<Attachments parent={{ kind, id }} … />` where people edit it, with `attachmentsFor(userId)` in the query that brings it;
// 4. if the Android app syncs it, send its files with its fields to the versions that know them (src/lib/mobile/sync-core.ts),
//    and give it its line in the trigger `sync_record_files_deleted`, in the same migration as 1.
//
// Picking, dropping and pasting, the preview, every device's copy, the cloud and the permissions then work as they do on
// notes and tasks.
import { Prisma } from "@prisma/client";
import { ATTACHMENT_PARENTS, type AttachmentParentKind } from "@/lib/attachments/core";
import { visibleNoteWhere } from "@/lib/note-access";
import { prisma } from "@/lib/prisma";
import { projectAccessWhere } from "@/lib/project-access-core";
import { visibleTaskWhere } from "@/lib/task-include";

type PerKind<Value> = Record<AttachmentParentKind, Value>;

/** An item, with what says who gets its files. */
const ITEM = {
  id: true,
  userId: true,
  projectId: true,
  project: { select: { userId: true, members: { select: { userId: true } } } },
} as const;

export type AttachedTo = {
  id: string;
  userId: string;
  projectId: string | null;
  project: { userId: string; members: { userId: string | null }[] } | null;
};

/** The item an attachment is on, for any query that brings attachments: `itemOf` reads it. */
export const ON_ITEM = { note: { select: ITEM }, task: { select: ITEM } } as const satisfies PerKind<{ select: typeof ITEM }>;

/** The item an attachment is on. The database checks that there's exactly one. */
export function itemOf(attachment: PerKind<AttachedTo | null>): AttachedTo & { kind: AttachmentParentKind } {
  const kind = ATTACHMENT_PARENTS.find((each) => attachment[each] !== null)!;
  return { ...attachment[kind]!, kind };
}

/** Each kind's own ways. */
export const ITEM_KINDS: PerKind<{
  column: `${AttachmentParentKind}Id`;
  /** The item, if the person can open it. */
  find(id: string, userId: string): Promise<AttachedTo | null>;
  /** Marks the item changed, which makes the pages that show it, on this device and others, refresh. */
  touch(id: string): Prisma.PrismaPromise<unknown>;
}> = {
  note: {
    column: "noteId",
    find: (id, userId) => prisma.note.findFirst({ where: { id, ...visibleNoteWhere(userId) }, select: ITEM }),
    touch: (id) => prisma.note.updateMany({ where: { id }, data: { updatedAt: new Date() } }),
  },
  task: {
    column: "taskId",
    find: (id, userId) => prisma.task.findFirst({ where: { id, ...visibleTaskWhere(userId) }, select: ITEM }),
    touch: (id) => prisma.task.updateMany({ where: { id }, data: { updatedAt: new Date() } }),
  },
};

/**
 * Attachments a person gets (`peopleWhoGet` in mailbox-core.ts): those on their own items, and on their projects' items.
 * Someone who made an item in a project and left it since still sees the item, but no longer its files. Items in the trash
 * count, so devices go on keeping their files: what's put back still has them.
 */
export function visibleAttachmentWhere(userId: string) {
  const theirs = { OR: [{ userId, projectId: null }, { project: projectAccessWhere(userId) }] };
  return { OR: Object.values({ note: { note: theirs }, task: { task: theirs } } satisfies PerKind<Prisma.AttachmentWhereInput>) };
}

/** The same without those in the trash, which show nowhere. */
export function openAttachmentWhere(userId: string) {
  const open = { note: { note: { deletedAt: null } }, task: { task: { deletedAt: null } } } satisfies PerKind<Prisma.AttachmentWhereInput>;
  return { AND: [visibleAttachmentWhere(userId), { OR: Object.values(open) }] };
}

const ITEM_JOINS: PerKind<Prisma.Sql> = {
  note: Prisma.sql`"Note" i ON i."id" = a."noteId"`,
  task: Prisma.sql`"Task" i ON i."id" = a."taskId"`,
};

/** `visibleAttachmentWhere` in SQL: each one's ID and when it last changed. */
export function visibleAttachmentsSql(userId: string) {
  const theirs = Prisma.sql`(i."projectId" IS NULL AND i."userId" = ${userId}) OR i."projectId" IN (
    SELECT "id" FROM "Project" WHERE "userId" = ${userId} UNION SELECT "projectId" FROM "ProjectMember" WHERE "userId" = ${userId}
  )`;
  return Prisma.join(
    Object.values(ITEM_JOINS).map((join) => Prisma.sql`SELECT a."id", a."changedAt" FROM "Attachment" a JOIN ${join} WHERE ${theirs}`),
    " UNION ALL ",
  );
}
