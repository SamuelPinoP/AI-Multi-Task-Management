// Sync with the Android app (#688), against the database: saves the changes a phone sends, then reads what
// changed for the person since the phone's cursor. The rules without the database are in sync-core.ts; the
// route (src/app/api/mobile/sync/route.ts) checks the token, the rate limits and the request's shape first.
import "server-only";
import { Prisma, type PrismaClient } from "@prisma/client";
import { attachmentsFor, phoneFilesVersion } from "@/lib/attachments/reads";
import { calendarFeedUserIds } from "@/lib/calendar-feed-store";
import { followsIssueText } from "@/lib/github-links";
import { LABELS_PER_OWNER_MAX, labelNameKey, nextLabelColor } from "@/lib/labels";
import { dropLabelsOutsideScope, labelScopeFor } from "@/lib/labels-server";
import { READ_ONLY_MESSAGE, type MobileCaller } from "@/lib/mobile/access";
import { keepPushAddress } from "@/lib/mobile/push-server";
import {
  NOT_IN_PROJECT,
  RECORDS,
  SYNC_KINDS,
  SYNC_PAGE_BYTES,
  SYNC_PAGE_ITEMS,
  UNREADABLE,
  changedWithIt,
  changesOwnerFields,
  checkParent,
  circularBlockers,
  createdAtFrom,
  decodeCursor,
  encodeCursor,
  eventFields,
  eventValues,
  gotAssigneesUntold,
  isCursorExpired,
  isPhoneId,
  isRefusal,
  itemSize,
  knowsToo,
  labelFields,
  labelValues,
  mayGoBack,
  mergeStreams,
  nextCursor,
  noteFields,
  noteValues,
  projectFields,
  projectValues,
  savedDifferently,
  sentBlockers,
  sentId,
  sentParent,
  startCursor,
  syncItem,
  taskAssignee,
  taskDetailValues,
  taskFields,
  taskLabelIds,
  taskNote,
  taskValues,
  trashedAt,
  versionOf,
  withoutAssignee,
  withoutPreviews,
  type BlockerChange,
  type Fields,
  type Knows,
  type ParsedChange,
  type StreamEntry,
  type StreamKey,
  type SyncAnswer,
  type SyncChange,
  type SyncCursor,
  type SyncItem,
  type SyncKind,
  type SyncMember,
  type SyncRequest,
  type SyncResult,
  type SyncStatus,
} from "@/lib/mobile/sync-core";
import { notifyTasksAssigned } from "@/lib/notifications";
import { prisma } from "@/lib/prisma";
import { projectAccessWhere } from "@/lib/project-access";
import { deleteProjectChatAttachments } from "@/lib/project-chat-storage";
import { liveAudience } from "@/lib/realtime-server";
import { loadHistoryStates, recordTaskChanges } from "@/lib/task-history-server";

type Db = PrismaClient;

/** A deleted project's or label's `version` in its `saved` result: there is nothing left to have a version. */
export const DELETED_VERSION = "gone";
const TWICE = "This change came twice in one sync.";
/** As the web says it (src/app/api/tasks/[id]/dependencies/route.ts). */
const IN_A_CIRCLE = "These tasks would end up waiting on each other.";

const PROJECT_SELECT = {
  id: true,
  name: true,
  description: true,
  color: true,
  status: true,
  priority: true,
  createdAt: true,
  updatedAt: true,
  userId: true,
} satisfies Prisma.ProjectSelect;
/** The people a project's tasks can be assigned to, in the order its page lists them, for apps that know assignees. */
const MEMBERS_SELECT = { orderBy: [{ createdAt: "asc" }, { id: "asc" }], select: { id: true, name: true } } satisfies Prisma.Project$membersArgs;
const LABEL_SELECT = { id: true, name: true, color: true, projectId: true, userId: true, createdAt: true, updatedAt: true } satisfies Prisma.LabelSelect;
const TASK_SELECT = {
  id: true,
  title: true,
  description: true,
  status: true,
  completedAt: true,
  priority: true,
  dueDate: true,
  projectId: true,
  createdAt: true,
  updatedAt: true,
  deletedAt: true,
  deletedById: true,
  userId: true,
  parentId: true,
  assigneeId: true,
  sectionId: true,
  number: true,
  recurrence: true,
  goalId: true,
  noteId: true,
  labels: { select: { labelId: true } },
} satisfies Prisma.TaskSelect;
/** What says whether the person sees a task. */
const SEEN_SELECT = { id: true, userId: true, projectId: true, parentId: true } satisfies Prisma.TaskSelect;
/** For apps that know the rest of a task (#787): whose goal it has, and what blocks it. */
const DETAILS_SELECT = { goal: { select: { userId: true } }, blockedBy: { select: { blockedBy: { select: SEEN_SELECT } } } } satisfies Prisma.TaskSelect;
const NOTE_SELECT = {
  id: true,
  title: true,
  content: true,
  createdAt: true,
  updatedAt: true,
  deletedAt: true,
  deletedById: true,
  userId: true,
  projectId: true,
} satisfies Prisma.NoteSelect;
/** A task's or a note's files, for apps that know them (#748), with what makes some of them recordings (#783). */
const ATTACHMENT_SELECT = {
  id: true,
  name: true,
  type: true,
  size: true,
  checksum: true,
  previewType: true,
  preview: true,
  createdAt: true,
  recordingSeconds: true,
  recordingWords: true,
} satisfies Prisma.AttachmentSelect;
const EVENT_SELECT = {
  id: true,
  title: true,
  description: true,
  location: true,
  startTime: true,
  endTime: true,
  hasStartTime: true,
  recurrence: true,
  repeatUntil: true,
  createdAt: true,
  updatedAt: true,
  deletedAt: true,
  deletedById: true,
  userId: true,
  projectId: true,
} satisfies Prisma.EventSelect;

type ProjectRow = Prisma.ProjectGetPayload<{ select: typeof PROJECT_SELECT }> & { members?: SyncMember[] };
type LabelRow = Prisma.LabelGetPayload<{ select: typeof LABEL_SELECT }>;
type Files = { attachments?: Prisma.AttachmentGetPayload<{ select: typeof ATTACHMENT_SELECT }>[] };
type SeenRow = Prisma.TaskGetPayload<{ select: typeof SEEN_SELECT }>;
type TaskRow = Prisma.TaskGetPayload<{ select: typeof TASK_SELECT }> & Files & Partial<Prisma.TaskGetPayload<{ select: typeof DETAILS_SELECT }>>;
type NoteRow = Prisma.NoteGetPayload<{ select: typeof NOTE_SELECT }> & Files;
type EventRow = Prisma.EventGetPayload<{ select: typeof EVENT_SELECT }>;
type Rows = { project: ProjectRow; label: LabelRow; task: TaskRow; note: NoteRow; event: EventRow };
type AnyRow = Rows[SyncKind];

/** Whom the request is for, the projects they can open (their own and those they're a member of), and what their app knows. */
type View = { userId: string; projects: Set<string>; knows: Knows };

async function loadRows<K extends SyncKind>(db: Db, kind: K, ids: readonly string[], { userId, knows }: View): Promise<Map<string, Rows[K]>> {
  if (!ids.length) return new Map();
  const where = { id: { in: [...new Set(ids)] } };
  const files = knows.attachments ? { attachments: { ...attachmentsFor(userId), select: ATTACHMENT_SELECT } } : {};
  let rows: AnyRow[];
  if (kind === "project") rows = await db.project.findMany({ where, select: { ...PROJECT_SELECT, ...(knows.assignees ? { members: MEMBERS_SELECT } : {}) } });
  else if (kind === "label") rows = await db.label.findMany({ where, select: LABEL_SELECT });
  else if (kind === "task") rows = await db.task.findMany({ where, select: knows.taskDetails ? { ...TASK_SELECT, ...files, ...DETAILS_SELECT } : { ...TASK_SELECT, ...files } });
  else if (kind === "note") rows = await db.note.findMany({ where, select: { ...NOTE_SELECT, ...files } });
  else rows = await db.event.findMany({ where, select: EVENT_SELECT });
  return new Map(rows.map((row) => [row.id, row as Rows[K]]));
}

/** The tasks that block this one, those in the trash and those the person can't see too. */
const blockersOf = (task: TaskRow | undefined) => (task?.blockedBy ?? []).map((dependency) => dependency.blockedBy);

/** What of a task depends on who looks at it (#787): goals are personal, and a task someone can't open doesn't show as a blocker either. */
const seenBy = (view: View, task: TaskRow) => ({
  goalId: task.goal?.userId === view.userId ? task.goalId : null,
  blockedBy: blockersOf(task).flatMap((blocker) => (seesTask(view, blocker) ? [blocker.id] : [])),
});

function fieldsOf(kind: SyncKind, row: AnyRow, view: View): Fields {
  const { knows } = view;
  // A project the phone just made has no members yet.
  if (kind === "project") return projectFields(row as ProjectRow, knows.assignees ? ((row as ProjectRow).members ?? []) : undefined);
  if (kind === "label") return labelFields(row as LabelRow);
  if (kind === "task") return taskFields({ ...(row as TaskRow), ...seenBy(view, row as TaskRow) }, (row as TaskRow).labels.map((label) => label.labelId), knows);
  if (kind === "note") return noteFields(row as NoteRow, knows);
  return eventFields(row as EventRow);
}

const deletedAtOf = (row: AnyRow) => ("deletedAt" in row ? row.deletedAt : null);

/** The person's own tasks, and those of the projects they can open. A subtask syncs only with an app that knows them. */
const seesTask = (view: View, task: SeenRow) =>
  (!task.parentId || view.knows.subtasks) && (task.userId === view.userId || (task.projectId !== null && view.projects.has(task.projectId)));

/** What the person sees on AI Multi: projects they can open, their own labels and their projects', and items of either. */
function canSee(kind: SyncKind, row: AnyRow, view: View) {
  if (kind === "project") return view.projects.has(row.id);
  if (kind === "label") {
    const label = row as LabelRow;
    return label.projectId ? view.projects.has(label.projectId) : label.userId === view.userId;
  }
  if (kind === "task") return seesTask(view, row as TaskRow);
  const item = row as NoteRow | EventRow;
  return item.userId === view.userId || (item.projectId !== null && view.projects.has(item.projectId));
}

/** The item as the phone gets it; `changedAt` is a later change its row doesn't show, such as its labels. */
function itemOf(kind: SyncKind, id: string, row: AnyRow | undefined, view: View, changedAt?: Date): SyncItem {
  if (!row || !canSee(kind, row, view)) return syncItem(kind, id, null, changedAt ?? row?.updatedAt ?? new Date(), null);
  const updatedAt = changedAt && changedAt > row.updatedAt ? changedAt : row.updatedAt;
  return syncItem(kind, id, fieldsOf(kind, row, view), updatedAt, deletedAtOf(row));
}

/** Runs `work` on every value, a few at a time, so one sync doesn't take all of the database's connections. */
async function inChunks<T>(values: readonly T[], work: (value: T) => Promise<void>, size = 8) {
  for (let start = 0; start < values.length; start += size) await Promise.all(values.slice(start, start + size).map(work));
}

const sameTime = (a: Date | null, b: Date | null) => (a?.getTime() ?? null) === (b?.getTime() ?? null);
const sameSet = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((value) => b.includes(value));

/** A change waiting for its result. `had` is the item at the version the phone changed. */
type Pending = { index: number; change: SyncChange; had?: AnyRow };
/** What a request makes of the tasks that block others, by the task they block, and what blocked each before, as far as it can matter. */
type BlockerPlan = { changes: Map<string, BlockerChange>; edges: Map<string, string[]> };

/** Saves one request's changes. Each change gets its own result; one AI Multi can't have doesn't stop the others. */
class ChangeWriter {
  readonly results: SyncResult[];
  /** The version each item saved has now, so the page doesn't send it back. */
  readonly saved = new Map<string, string>();
  readonly feeds = { userIds: new Set<string>(), projectIds: new Set<string>() };
  readonly live = { userIds: new Set<string>(), projectIds: new Set<string>() };
  /** The tasks that got someone new to do them, who hears of it. */
  readonly assigned: string[] = [];
  /** Where each task is that this request moved to another project or section. Its subtasks went with it. */
  private readonly moved = new Map<string, { projectId: string | null; sectionId: string | null }>();
  /** The labels the person sees, kept up to date as this request changes them; loaded when needed. */
  private labels: Map<string, LabelRow> | null = null;
  /** Whether the app knows more than the first versions, which get the answers they always got. */
  private readonly knowsMore: boolean;
  /** The bytes of the items answered with `conflict` so far. */
  private conflictBytes = 0;

  constructor(
    private readonly db: Db,
    private readonly caller: MobileCaller,
    private readonly view: View,
    private readonly now: Date,
    count: number,
  ) {
    this.results = new Array<SyncResult>(count);
    this.knowsMore = Object.values(view.knows).some(Boolean);
  }

  async apply(parsed: readonly ParsedChange[]) {
    const byKind = new Map<SyncKind, Pending[]>();
    const seen = new Set<string>();
    parsed.forEach((entry, index) => {
      if (!entry.ok) {
        this.results[index] = { kind: entry.kind, id: entry.id, status: "refused", reason: entry.reason };
        return;
      }
      const { change } = entry;
      const key = `${change.kind}:${change.id}`;
      if (seen.has(key)) return this.answer({ index, change }, "refused", { reason: TWICE });
      seen.add(key);
      if (!this.caller.scopes.includes("write")) return this.answer({ index, change }, "refused", { reason: READ_ONLY_MESSAGE });
      byKind.set(change.kind, [...(byKind.get(change.kind) ?? []), { index, change }]);
    });
    // In this order, so a new task can be in a project, have labels and come from a note that are new in the same request.
    for (const kind of ["project", "label", "note", "task", "event"] as const satisfies readonly SyncKind[]) {
      const pending = byKind.get(kind);
      if (!pending) continue;
      if (kind === "project") await this.projects(pending);
      else if (kind === "label") await this.labelChanges(pending);
      else if (kind === "task") await this.tasks(pending);
      else if (kind === "note") await this.notes(pending);
      else await this.events(pending);
    }
    // Every change gets an answer: the phone can't read a list with a gap, and would send the same request forever.
    parsed.forEach((entry, index) => {
      if (this.results[index]) return;
      const { kind, id } = entry.ok ? entry.change : entry;
      console.error("mobile_sync_unanswered", { kind });
      this.results[index] = { kind, id, status: "refused", reason: "AI Multi couldn't save this change." };
    });
  }

  private answer(entry: Pending, status: SyncStatus, extra: Partial<SyncResult> = {}) {
    this.results[entry.index] = { kind: entry.change.kind, id: entry.change.id, status, ...extra };
  }

  /**
   * Answers a change to an item that has another version, which comes with it. Once these take as much as a page, their
   * files come without previews: an answer over 4.5 MB never leaves Vercel, and the phone would send the same request forever.
   */
  private conflict(entry: Pending, item: SyncItem) {
    this.conflictBytes += itemSize(item);
    this.answer(entry, "conflict", { item: this.conflictBytes > SYNC_PAGE_BYTES ? withoutPreviews(item) : item });
  }

  private savedAs(entry: Pending, row: AnyRow) {
    const { kind, id, fields: sent } = entry.change;
    const fields = fieldsOf(kind, row, this.view);
    const version = versionOf(fields, deletedAtOf(row));
    this.saved.set(`${kind}:${id}`, version);
    const different = this.knowsMore ? changedWithIt(entry.had ? fieldsOf(kind, entry.had, this.view) : null, sent, fields) : savedDifferently(sent, fields);
    this.answer(entry, "saved", { version, ...(Object.keys(different).length ? { fields: different } : {}) });
  }

  private deleted(entry: Pending) {
    this.saved.set(`${entry.change.kind}:${entry.change.id}`, DELETED_VERSION);
    this.answer(entry, "saved", { version: DELETED_VERSION });
  }

  private touch(userIds: (string | null)[], projectIds: (string | null)[], feeds = true) {
    for (const scope of feeds ? [this.feeds, this.live] : [this.live]) {
      userIds.forEach((id) => id && scope.userIds.add(id));
      projectIds.forEach((id) => id && scope.projectIds.add(id));
    }
  }

  /**
   * Splits changes into new items and changes to items the person sees, answering the rest: `gone` for a change
   * to an item AI Multi doesn't have (or they can't see), `conflict` when the item has another version, which a
   * new item already here has too (the phone sent it again), so nothing is ever made twice.
   */
  private async sort<K extends SyncKind>(kind: K, pending: readonly Pending[], rows: Map<string, Rows[K]>, newMayBeDeleted: boolean) {
    const goingBack = await this.goingBack(kind, pending);
    const creates: Pending[] = [];
    const updates: { entry: Pending; row: Rows[K] }[] = [];
    for (const entry of pending) {
      const { change } = entry;
      const row = rows.get(change.id);
      if (!row || !canSee(kind, row, this.view)) {
        if (change.version !== null || (change.deletedAt && !newMayBeDeleted)) this.answer(entry, "gone");
        // Someone else's item has this ID, or it isn't one this person can give a new item. The answer doesn't say which.
        else if (row || !(isPhoneId(change.id) || goingBack.has(change.id))) this.answer(entry, "refused", { reason: UNREADABLE });
        else creates.push(entry);
        continue;
      }
      const item = itemOf(kind, change.id, row, this.view);
      if (change.version !== item.version) this.conflict(entry, item);
      else updates.push({ entry: { ...entry, had: entry.had ?? row }, row });
    }
    return { creates, updates };
  }

  /**
   * The IDs AI Multi made that these changes may give a new item: those of items deleted for good here, which the app
   * sends back when the phone has changed them or restored them from its trash (#750).
   */
  private async goingBack(kind: SyncKind, pending: readonly Pending[]) {
    const ids = pending.flatMap(({ change }) => (change.version === null && !isPhoneId(change.id) ? [change.id] : []));
    if (!ids.length) return new Set<string>();
    const records = await this.db.syncRecord.findMany({
      // Subtasks have records of a kind of their own (#742).
      where: { kind: { in: kind === "task" ? ["task", "subtask"] : [kind] }, itemId: { in: ids } },
      orderBy: { id: "asc" },
      select: { itemId: true, userId: true, projectId: true },
    });
    const owners = await this.db.user.findMany({ where: { id: { in: records.flatMap(({ userId }) => userId ?? []) } }, select: { id: true } });
    return mayGoBack(records, new Set(owners.map(({ id }) => id)), this.view);
  }

  /** Answers a change whose write found the item changed (or made) by someone else meanwhile. */
  private async lost(entry: Pending) {
    const { kind, id } = entry.change;
    const row = (await loadRows(this.db, kind, [id], this.view)).get(id);
    if (row && canSee(kind, row, this.view)) this.conflict(entry, itemOf(kind, id, row, this.view));
    else if (row && entry.change.version === null) this.answer(entry, "refused", { reason: UNREADABLE });
    else this.answer(entry, "gone");
  }

  /** Answers the changes that were saved, from their rows as they are now. */
  private async reread(kind: SyncKind, entries: readonly Pending[]) {
    const rows = await loadRows(this.db, kind, entries.map((entry) => entry.change.id), this.view);
    for (const entry of entries) {
      const row = rows.get(entry.change.id);
      if (row) this.savedAs(entry, row);
      else await this.lost(entry);
    }
  }

  // ---- Projects

  private async projects(pending: readonly Pending[]) {
    const { userId } = this.view;
    const rows = await loadRows(this.db, "project", pending.map((entry) => entry.change.id), this.view);
    const { creates, updates } = await this.sort("project", pending, rows, false);

    const made: { entry: Pending; data: Prisma.ProjectCreateManyInput }[] = [];
    for (const entry of creates) {
      const values = projectValues(entry.change.fields, null);
      if (isRefusal(values)) {
        this.answer(entry, "refused", { reason: values.refused });
        continue;
      }
      made.push({ entry, data: { id: entry.change.id, ...values, userId, createdAt: createdAtFrom(entry.change.fields, this.now) } });
    }
    if (made.length) {
      const created = await this.db.project.createManyAndReturn({ data: made.map(({ data }) => data), skipDuplicates: true, select: PROJECT_SELECT });
      const byId = new Map(created.map((row) => [row.id, row]));
      for (const { entry } of made) {
        const row = byId.get(entry.change.id);
        if (!row) {
          await this.lost(entry);
          continue;
        }
        this.view.projects.add(row.id);
        // Nobody else is in it yet: only the person's own open pages (#744) and other phones show it.
        this.touch([userId], [], false);
        this.savedAs(entry, row);
      }
    }

    const changed: Pending[] = [];
    await inChunks(updates, async ({ entry, row }) => {
      const isOwner = row.userId === userId;
      if (entry.change.deletedAt) {
        if (!isOwner) return this.answer(entry, "refused", { reason: "Only the project's owner can delete it." });
        return this.deleteProject(entry, row);
      }
      const current = { name: row.name, description: row.description, color: row.color, status: row.status, priority: row.priority };
      const values = projectValues(entry.change.fields, current);
      if (isRefusal(values)) return this.answer(entry, "refused", { reason: values.refused });
      if (!isOwner && changesOwnerFields(values, current)) {
        return this.answer(entry, "refused", { reason: "Only the project's owner can change its name, description, color or status." });
      }
      if (!changesOwnerFields(values, current) && values.priority === current.priority) return this.savedAs(entry, row);
      const updated = await this.db.project.updateMany({ where: { id: row.id, updatedAt: row.updatedAt }, data: values });
      if (!updated.count) return this.lost(entry);
      this.touch([], [row.id]);
      changed.push(entry);
    });
    await this.reread("project", changed);
  }

  /** As the Projects page deletes one (src/app/api/projects/[id]/route.ts): its chat's files first. */
  private async deleteProject(entry: Pending, row: ProjectRow) {
    const project = await this.db.project.findFirst({
      where: { id: row.id, userId: this.view.userId },
      select: { comments: { select: { attachments: { select: { storageProvider: true, storageKey: true, fileType: true, url: true } } } } },
    });
    if (!project) return this.lost(entry);
    await deleteProjectChatAttachments(project.comments.flatMap((comment) => comment.attachments));
    // Found before the project and its member list go: members lose its items, and the owner's lose its name.
    const feedUserIds = await calendarFeedUserIds({ projectIds: [row.id] });
    const liveUserIds = await liveAudience({ projectIds: [row.id] });
    const deleted = await this.db.project.deleteMany({ where: { id: row.id, userId: this.view.userId, updatedAt: row.updatedAt } });
    if (!deleted.count) return this.lost(entry);
    this.view.projects.delete(row.id);
    feedUserIds.forEach((id) => this.feeds.userIds.add(id));
    liveUserIds.forEach((id) => this.live.userIds.add(id));
    this.deleted(entry);
  }

  // ---- Labels

  /** The labels the person sees: their own and those of the projects they can open. */
  private async visibleLabels() {
    if (!this.labels) {
      const rows = await this.db.label.findMany({
        where: { OR: [{ userId: this.view.userId, projectId: null }, { projectId: { in: [...this.view.projects] } }] },
        select: LABEL_SELECT,
      });
      this.labels = new Map(rows.map((row) => [row.id, row]));
    }
    return this.labels;
  }

  /** The labels of a project, or the person's own without one. */
  private labelsIn(labels: Map<string, LabelRow>, projectId: string | null) {
    return [...labels.values()].filter((label) => (projectId ? label.projectId === projectId : label.projectId === null && label.userId === this.view.userId));
  }

  private taken(labels: Map<string, LabelRow>, projectId: string | null, name: string, id: string) {
    return this.labelsIn(labels, projectId).find((label) => label.id !== id && labelNameKey(label.name) === labelNameKey(name));
  }

  private nameTaken(entry: Pending, taken: LabelRow) {
    this.answer(entry, "refused", { reason: `“${taken.name}” already exists.`, item: itemOf("label", taken.id, taken, this.view) });
  }

  /** The label with this name in the database now: one made meanwhile, which the labels loaded before don't have. */
  private takenNow(projectId: string | null, name: string, id: string) {
    return this.db.label.findFirst({
      where: { ...(projectId ? { projectId } : { userId: this.view.userId, projectId: null }), name: { equals: name, mode: "insensitive" }, id: { not: id } },
      select: LABEL_SELECT,
    });
  }

  private async labelChanges(pending: readonly Pending[]) {
    const labels = await this.visibleLabels();
    const ids = pending.map((entry) => entry.change.id);
    const others = await loadRows(this.db, "label", ids.filter((id) => !labels.has(id)), this.view);
    const rows = new Map<string, LabelRow>(ids.flatMap((id) => {
      const row = labels.get(id) ?? others.get(id);
      return row ? [[id, row] as const] : [];
    }));
    const { creates, updates } = await this.sort("label", pending, rows, false);

    // One at a time, so two new labels with one name, or the hundredth, are told apart.
    const made: { entry: Pending; data: Prisma.LabelCreateManyInput }[] = [];
    for (const entry of creates) {
      const { fields } = entry.change;
      const projectId = typeof fields.projectId === "string" ? fields.projectId : null;
      if (projectId && !this.view.projects.has(projectId)) {
        this.answer(entry, "refused", { reason: "Its project isn't on AI Multi." });
        continue;
      }
      const siblings = this.labelsIn(labels, projectId);
      const values = labelValues(fields, null, nextLabelColor(siblings.map((label) => label.color)));
      if (isRefusal(values)) {
        this.answer(entry, "refused", { reason: values.refused });
        continue;
      }
      const taken = this.taken(labels, projectId, values.name, entry.change.id);
      if (taken) {
        this.nameTaken(entry, taken);
        continue;
      }
      if (siblings.length >= LABELS_PER_OWNER_MAX) {
        this.answer(entry, "refused", { reason: `There are already ${LABELS_PER_OWNER_MAX} labels here. Delete one first.` });
        continue;
      }
      const createdAt = createdAtFrom(fields, this.now);
      const data = { id: entry.change.id, ...values, projectId, userId: projectId ? null : this.view.userId, createdAt };
      made.push({ entry, data });
      labels.set(data.id, { ...data, updatedAt: this.now });
    }
    if (made.length) {
      // A label made meanwhile with the same name is skipped as well (unique per owner), and told apart below.
      const created = await this.db.label.createManyAndReturn({ data: made.map(({ data }) => data), skipDuplicates: true, select: LABEL_SELECT });
      const byId = new Map(created.map((row) => [row.id, row]));
      for (const { entry, data } of made) {
        const row = byId.get(entry.change.id);
        if (row) {
          labels.set(row.id, row);
          this.savedAs(entry, row);
          this.touch([this.view.userId], [row.projectId], false);
          continue;
        }
        labels.delete(entry.change.id);
        const taken = await this.takenNow(data.projectId ?? null, data.name, entry.change.id);
        if (taken) this.nameTaken(entry, taken);
        else await this.lost(entry);
      }
    }

    const changed: Pending[] = [];
    for (const { entry, row } of updates) {
      if (entry.change.deletedAt) {
        const deleted = await this.db.label.deleteMany({ where: { id: row.id, updatedAt: row.updatedAt } });
        if (!deleted.count) {
          await this.lost(entry);
          continue;
        }
        labels.delete(row.id);
        // Its tasks lose it; the database records them for everyone's next sync.
        this.touch([this.view.userId], [row.projectId], false);
        this.deleted(entry);
        continue;
      }
      const values = labelValues(entry.change.fields, { name: row.name, color: row.color });
      if (isRefusal(values)) {
        this.answer(entry, "refused", { reason: values.refused });
        continue;
      }
      const taken = this.taken(labels, row.projectId, values.name, row.id);
      if (taken) {
        this.nameTaken(entry, taken);
        continue;
      }
      if (values.name === row.name && values.color === row.color) {
        this.savedAs(entry, row);
        continue;
      }
      try {
        const updated = await this.db.label.updateMany({ where: { id: row.id, updatedAt: row.updatedAt }, data: values });
        if (!updated.count) {
          await this.lost(entry);
          continue;
        }
      } catch (error) {
        // Another label got the name meanwhile.
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
          const taken = await this.takenNow(row.projectId, values.name, row.id);
          if (taken) this.nameTaken(entry, taken);
          else this.answer(entry, "refused", { reason: `“${values.name}” already exists.` });
          continue;
        }
        throw error;
      }
      labels.set(row.id, { ...row, ...values });
      this.touch([this.view.userId], [row.projectId], false);
      changed.push(entry);
    }
    await this.reread("label", changed);
  }

  /** The labels a task can have: its project's, or its owner's own without one (only the person's are known here). */
  private labelIdsFor(labels: Map<string, LabelRow>, projectId: string | null, ownerId: string) {
    if (!projectId && ownerId !== this.view.userId) return new Set<string>();
    return new Set(this.labelsIn(labels, projectId).map((label) => label.id));
  }

  // ---- Tasks

  private async tasks(pending: readonly Pending[]) {
    const { knows } = this.view;
    const rows = await loadRows(this.db, "task", pending.map((entry) => entry.change.id), this.view);
    const blockers = await this.planBlockers(pending, rows);
    const open = pending.filter((entry) => !this.results[entry.index]);
    // The parent a change's task has, or is to go under.
    const parentOf = ({ change }: Pending) => {
      const row = rows.get(change.id);
      return row ? row.parentId : sentParent(change.fields);
    };
    const subtasks = knows.subtasks ? open.filter(parentOf) : [];
    const saved = await this.saveTasks(knows.subtasks ? open.filter((entry) => !parentOf(entry)) : open, rows, blockers);
    if (subtasks.length) {
      // Subtasks follow, whatever the order the phone sent them in: a new one needs its parent, which can be new too, and
      // the project its parent is in by now.
      const parents = await loadRows(this.db, "task", subtasks.map((entry) => parentOf(entry)!), this.view);
      const after = await loadRows(this.db, "task", subtasks.map((entry) => entry.change.id), this.view);
      const moved = subtasks.map((entry) => this.afterMove(entry, rows.get(entry.change.id), after.get(entry.change.id)));
      saved.push(...(await this.saveTasks(moved, after, blockers, parents)));
    }
    await this.saveBlockers(saved, blockers);
    await this.reread("task", saved);
  }

  /**
   * What the changes make of the tasks that block each task (#787), for those made to the version it has, and refuses the
   * ones that would have tasks wait for each other in a circle. A blocker is a task the person sees, which this request may
   * make; one AI Multi doesn't have is left out, as a label is. Blockers they can't see stay: the phone doesn't know of them.
   */
  private async planBlockers(pending: readonly Pending[], rows: Map<string, TaskRow>): Promise<BlockerPlan> {
    const changes = new Map<string, BlockerChange>();
    const edges = new Map<string, string[]>();
    const sent = (this.view.knows.taskDetails ? pending : []).flatMap((entry) => {
      const { id, version, fields } = entry.change;
      const row = rows.get(id);
      const blockers = sentBlockers(fields);
      // The ID of a task they can't see tells them nothing: saving the change answers that.
      const isCurrent = row ? seesTask(this.view, row) && version === itemOf("task", id, row, this.view).version : version === null;
      return blockers && isCurrent ? [{ entry, blockers, current: blockersOf(row) }] : [];
    });
    if (!sent.length) return { changes, edges };

    const made = pending.flatMap(({ change }) => (change.version === null && !rows.has(change.id) ? [change.id] : []));
    const named = await this.db.task.findMany({ where: { id: { in: sent.flatMap(({ blockers }) => blockers) } }, select: SEEN_SELECT });
    const usable = new Set([...made, ...named.filter((task) => seesTask(this.view, task)).map((task) => task.id)]);
    for (const { entry, blockers, current } of sent) {
      const before = current.map((blocker) => blocker.id);
      const hidden = current.filter((blocker) => !seesTask(this.view, blocker)).map((blocker) => blocker.id);
      const after = [...hidden, ...blockers.filter((id) => usable.has(id))];
      if (!sameSet(before, after)) changes.set(entry.change.id, { id: entry.change.id, before, after });
    }

    // What blocks the new blockers, and what blocks that, as far as it goes.
    let next = [...changes.values()].flatMap(({ before, after }) => after.filter((id) => !before.includes(id)));
    while (next.length) {
      next.forEach((id) => edges.set(id, []));
      const dependencies = await this.db.taskDependency.findMany({ where: { taskId: { in: [...new Set(next)] } }, select: { taskId: true, blockedById: true } });
      dependencies.forEach(({ taskId, blockedById }) => edges.get(taskId)!.push(blockedById));
      next = dependencies.map(({ blockedById }) => blockedById).filter((id) => !edges.has(id));
    }
    const circular = circularBlockers(edges, [...changes.values()]);
    for (const { entry } of sent) {
      if (!circular.has(entry.change.id)) continue;
      this.answer(entry, "refused", { reason: IN_A_CIRCLE });
      changes.delete(entry.change.id);
    }
    return { changes, edges };
  }

  /** Writes what blocks the tasks this request saved (#787), once it has saved them all: a blocker can be one of them. */
  private async saveBlockers(saved: readonly Pending[], { changes, edges }: BlockerPlan) {
    const written = saved.flatMap(({ change }) => changes.get(change.id) ?? []);
    if (!written.length) return;
    const removed = written.map(({ id, before, after }) => ({ taskId: id, blockedById: { in: before.filter((blocker) => !after.includes(blocker)) } }));
    if (removed.some(({ blockedById }) => blockedById.in.length)) await this.db.taskDependency.deleteMany({ where: { OR: removed } });
    // A change refused for another reason made no task, and took no blocker off that would have closed a circle.
    const circular = circularBlockers(edges, written);
    const added = written.flatMap(({ id, before, after }) => (circular.has(id) ? [] : after.filter((blocker) => !before.includes(blocker)).map((blockedById) => ({ taskId: id, blockedById }))));
    if (!added.length) return;
    const there = await this.db.task.findMany({ where: { id: { in: added.map(({ blockedById }) => blockedById) } }, select: { id: true } });
    const ids = new Set(there.map(({ id }) => id));
    await this.db.taskDependency.createMany({ data: added.filter(({ blockedById }) => ids.has(blockedById)), skipDuplicates: true });
  }

  /**
   * A change to a subtask whose parent this request moved. The phone made it to the subtask from before the move
   * (`had`), so it goes on from the subtask as the move left it (`row`), unless someone else changed that as well.
   */
  private afterMove(entry: Pending, had: TaskRow | undefined, row: TaskRow | undefined): Pending {
    const place = had?.parentId ? this.moved.get(had.parentId) : undefined;
    if (!had || !row || !place) return entry;
    const version = (task: TaskRow) => versionOf(fieldsOf("task", task, this.view), task.deletedAt);
    const taken = { ...had, ...place, ...(place.projectId === had.projectId ? {} : { assigneeId: null, labels: [] }) };
    if (entry.change.version !== version(had) || version(row) !== version(taken)) return entry;
    return { ...entry, change: { ...entry.change, version: version(row) }, had };
  }

  /** The project of each member the changes name as an assignee. */
  private async namedMembers(pending: readonly Pending[]) {
    const ids = this.view.knows.assignees ? pending.flatMap(({ change }) => (typeof change.fields.assigneeId === "string" ? [change.fields.assigneeId] : [])) : [];
    const rows = ids.length ? await this.db.projectMember.findMany({ where: { id: { in: ids } }, select: { id: true, projectId: true } }) : [];
    return new Map(rows.map((row) => [row.id, row.projectId]));
  }

  /** What the changes name that a task can have (#787): each section's project, the person's own goals, and the project of each note they see. */
  private async namedDetails(pending: readonly Pending[]) {
    const { userId, projects, knows } = this.view;
    const ids = (field: string) => (knows.taskDetails ? pending.flatMap(({ change }) => sentId(change.fields, field) ?? []) : []);
    const [sectionIds, goalIds, noteIds] = [ids("sectionId"), ids("goalId"), ids("noteId")];
    const [sections, goals, notes] = await Promise.all([
      sectionIds.length ? this.db.projectSection.findMany({ where: { id: { in: sectionIds } }, select: { id: true, projectId: true } }) : [],
      goalIds.length ? this.db.weeklyGoal.findMany({ where: { id: { in: goalIds }, userId }, select: { id: true } }) : [],
      noteIds.length ? this.db.note.findMany({ where: { id: { in: noteIds }, OR: [{ userId }, { projectId: { in: [...projects] } }] }, select: { id: true, projectId: true } }) : [],
    ]);
    return {
      sections: new Map(sections.map((section) => [section.id, section.projectId])),
      goals: new Set(goals.map((goal) => goal.id)),
      notes: new Map(notes.map((note) => [note.id, note.projectId])),
    };
  }

  /** The number of the GitHub issue each of these tasks follows, for those that do (#488). */
  private async followedIssues(ids: readonly string[]) {
    const links = ids.length ? await this.db.taskLink.findMany({ where: { taskId: { in: [...ids] }, follows: true }, select: { taskId: true, number: true } }) : [];
    return new Map(links.map((link) => [link.taskId, link.number]));
  }

  /**
   * Saves new tasks and changes to others, but for what blocks them, and returns those that still need an answer. The
   * `parents` of new subtasks are there when those are among them.
   */
  private async saveTasks(pending: readonly Pending[], rows: Map<string, TaskRow>, blockers: BlockerPlan, parents = new Map<string, TaskRow>()) {
    const { userId, knows } = this.view;
    const { creates, updates } = await this.sort("task", pending, rows, true);
    const labels = await this.visibleLabels();
    const members = await this.namedMembers(pending);
    const named = await this.namedDetails(pending);
    const saved: Pending[] = [];

    const made: { entry: Pending; data: Prisma.TaskCreateManyInput; labelIds: string[] }[] = [];
    for (const entry of creates) {
      const { fields, deletedAt } = entry.change;
      const parentId = knows.subtasks ? sentParent(fields) : null;
      const parent = parentId ? parents.get(parentId) : undefined;
      const refusal = parentId ? checkParent(parent && canSee("task", parent, this.view) ? parent : undefined, this.view.projects) : null;
      const values = refusal ?? taskValues(fields, null, this.view.projects, this.now);
      if (isRefusal(values)) {
        this.answer(entry, "refused", { reason: values.refused });
        continue;
      }
      const note = taskNote(fields, values.projectId, named.notes, this.view.projects);
      // A subtask goes in its parent's project and section, as on the web.
      values.projectId = parent ? parent.projectId : note.projectId;
      const assignee = knows.assignees ? taskAssignee(fields, null, values.projectId, members) : { assigneeId: null };
      if (isRefusal(assignee)) {
        this.answer(entry, "refused", { reason: assignee.refused });
        continue;
      }
      const labelIds = taskLabelIds(fields.labelIds, [], this.labelIdsFor(labels, values.projectId, userId));
      const trashed = deletedAt ? trashedAt(deletedAt, this.now) : null;
      made.push({
        entry,
        labelIds,
        data: {
          id: entry.change.id,
          ...values,
          ...assignee,
          ...taskDetailValues(knows.taskDetails ? fields : {}, null, values.projectId, named),
          ...(parent ? { sectionId: parent.sectionId } : {}),
          noteId: note.noteId,
          parentId,
          userId,
          deletedAt: trashed,
          deletedById: trashed ? userId : null,
          createdAt: createdAtFrom(fields, this.now),
        },
      });
    }
    if (made.length) {
      const created = new Set(
        (await this.db.task.createManyAndReturn({ data: made.map(({ data }) => data), skipDuplicates: true, select: { id: true } })).map((row) => row.id),
      );
      const mine = made.filter(({ entry }) => created.has(entry.change.id));
      const taskLabels = mine.flatMap(({ entry, labelIds }) => labelIds.map((labelId) => ({ taskId: entry.change.id, labelId })));
      if (taskLabels.length) await this.db.taskLabel.createMany({ data: taskLabels, skipDuplicates: true });
      if (mine.length) {
        await this.db.taskEvent.createMany({
          data: mine.map(({ entry }) => ({ taskId: entry.change.id, actorId: userId, via: this.caller.actor.via ?? null, kind: "CREATED" as const })),
        });
      }
      for (const { data } of mine) {
        this.touch([userId], [data.projectId ?? null]);
        if (data.assigneeId) this.assigned.push(data.id!);
      }
      for (const { entry } of made) if (!created.has(entry.change.id)) await this.lost(entry);
      saved.push(...mine.map(({ entry }) => entry));
    }

    type Plan = { entry: Pending; row: TaskRow; data: Prisma.TaskUncheckedUpdateManyInput; labelIds: string[]; labelsChanged: boolean; moved: boolean; sectionId: string | null };
    const plans: Plan[] = [];
    const issues = await this.followedIssues(updates.map(({ row }) => row.id));
    for (const { entry, row } of updates) {
      const { fields, deletedAt } = entry.change;
      // As on the web, where a task in a project the person left is only for them to see. The first versions may still
      // change one, as before.
      if (this.knowsMore && row.projectId && !this.view.projects.has(row.projectId)) {
        this.answer(entry, "refused", { reason: NOT_IN_PROJECT });
        continue;
      }
      const current = {
        title: row.title,
        description: row.description,
        status: row.status,
        completedAt: row.completedAt,
        priority: row.priority,
        dueDate: row.dueDate,
        projectId: row.projectId,
      };
      // A subtask stays in its parent's project: only moving its parent moves it.
      const values = taskValues(row.parentId ? { ...fields, projectId: row.projectId } : fields, current, this.view.projects, this.now);
      if (isRefusal(values)) {
        this.answer(entry, "refused", { reason: values.refused });
        continue;
      }
      const moved = values.projectId !== row.projectId;
      // Its assignee and section were the old project's, as when the task's page moves it (task-writes.ts).
      const assignee = knows.assignees ? taskAssignee(fields, row, values.projectId, members) : { assigneeId: moved ? null : row.assigneeId };
      if (isRefusal(assignee)) {
        this.answer(entry, "refused", { reason: assignee.refused });
        continue;
      }
      const reassigned = assignee.assigneeId !== row.assigneeId;
      const details = taskDetailValues(
        // As its project, a subtask's section is its parent's.
        knows.taskDetails ? (row.parentId ? { ...fields, sectionId: row.sectionId } : fields) : {},
        { ...row, isOwnGoal: row.goal?.userId === userId },
        values.projectId,
        named,
      );
      const changedDetails = {
        ...(details.recurrence !== row.recurrence ? { recurrence: details.recurrence } : {}),
        ...(details.sectionId !== row.sectionId ? { sectionId: details.sectionId } : {}),
        ...(details.goalId !== row.goalId ? { goalId: details.goalId } : {}),
      };
      const currentLabels = row.labels.map((label) => label.labelId);
      const labelIds = taskLabelIds(Object.hasOwn(fields, "labelIds") ? fields.labelIds : undefined, currentLabels, this.labelIdsFor(labels, values.projectId, row.userId));
      const trashed = deletedAt ? (row.deletedAt ?? trashedAt(deletedAt, this.now)) : null;
      const labelsChanged = !sameSet(labelIds, currentLabels);
      // Until it leaves the project, a task that follows an issue changes with it, as on the web (task-writes.ts).
      const issue = moved ? null : issues.get(row.id);
      if (issue && (values.title !== current.title || values.description !== current.description || values.status !== current.status || reassigned || labelsChanged)) {
        this.answer(entry, "refused", { reason: followsIssueText(row.title, issue) });
        continue;
      }
      const same =
        values.title === current.title &&
        values.description === current.description &&
        values.status === current.status &&
        sameTime(values.completedAt, current.completedAt) &&
        values.priority === current.priority &&
        sameTime(values.dueDate, current.dueDate) &&
        !moved &&
        !reassigned &&
        !labelsChanged &&
        !Object.keys(changedDetails).length &&
        !blockers.changes.has(row.id) &&
        sameTime(trashed, row.deletedAt);
      if (same) {
        this.savedAs(entry, row);
        continue;
      }
      plans.push({
        entry,
        row,
        labelIds,
        labelsChanged,
        moved,
        sectionId: details.sectionId,
        data: {
          ...values,
          deletedAt: trashed,
          deletedById: trashed ? (row.deletedAt ? row.deletedById : userId) : null,
          ...(reassigned ? assignee : {}),
          ...changedDetails,
        },
      });
    }
    if (!plans.length) return saved;

    // The task's history (#279) compares it before and after, as edits in the app do.
    const before = await loadHistoryStates(plans.map(({ row }) => row.id), this.db);
    const written: Plan[] = [];
    await inChunks(plans, async (plan) => {
      const { row, data, labelIds, sectionId } = plan;
      const updated = await this.db.task.updateMany({ where: { id: row.id, updatedAt: row.updatedAt }, data });
      if (!updated.count) return this.lost(plan.entry);
      if (plan.moved) {
        // Its subtasks go with it, without what belonged to the old project.
        const projectId = data.projectId as string | null;
        this.moved.set(row.id, { projectId, sectionId });
        await this.db.task.updateMany({ where: { parentId: row.id }, data: { projectId, assigneeId: null, sectionId } });
        const subtasks = await this.db.task.findMany({ where: { parentId: row.id }, select: { id: true } });
        if (subtasks.length) await dropLabelsOutsideScope(subtasks.map((subtask) => subtask.id), labelScopeFor({ projectId, userId: row.userId }), this.db);
      } else if (sectionId !== row.sectionId) {
        // And into its section, as on the web.
        this.moved.set(row.id, { projectId: row.projectId, sectionId });
        await this.db.task.updateMany({ where: { parentId: row.id }, data: { sectionId } });
      }
      if (plan.labelsChanged) {
        await this.db.taskLabel.deleteMany({ where: { taskId: row.id, labelId: { notIn: labelIds } } });
        if (labelIds.length) await this.db.taskLabel.createMany({ data: labelIds.map((labelId) => ({ taskId: row.id, labelId })), skipDuplicates: true });
      }
      this.touch([row.userId], [row.projectId, (data.projectId as string | null) ?? null]);
      if (data.assigneeId) this.assigned.push(row.id);
      written.push(plan);
    });
    const writtenIds = new Set(written.map(({ row }) => row.id));
    await recordTaskChanges(new Map([...before].filter(([id]) => writtenIds.has(id))), this.caller.actor, this.db);
    return [...saved, ...written.map(({ entry }) => entry)];
  }

  // ---- Notes

  private async notes(pending: readonly Pending[]) {
    const { userId } = this.view;
    const rows = await loadRows(this.db, "note", pending.map((entry) => entry.change.id), this.view);
    const { creates, updates } = await this.sort("note", pending, rows, true);

    const made: { entry: Pending; data: Prisma.NoteCreateManyInput }[] = [];
    for (const entry of creates) {
      const values = noteValues(entry.change.fields, null);
      if (isRefusal(values)) {
        this.answer(entry, "refused", { reason: values.refused });
        continue;
      }
      const trashed = entry.change.deletedAt ? trashedAt(entry.change.deletedAt, this.now) : null;
      made.push({ entry, data: { id: entry.change.id, ...values, userId, deletedAt: trashed, deletedById: trashed ? userId : null, createdAt: createdAtFrom(entry.change.fields, this.now) } });
    }
    await this.createAll("note", made, (data) => this.db.note.createManyAndReturn({ data, skipDuplicates: true, select: { id: true } }));

    const changed: Pending[] = [];
    await inChunks(updates, async ({ entry, row }) => {
      const values = noteValues(entry.change.fields, { title: row.title, content: row.content });
      if (isRefusal(values)) return this.answer(entry, "refused", { reason: values.refused });
      const trashed = entry.change.deletedAt ? (row.deletedAt ?? trashedAt(entry.change.deletedAt, this.now)) : null;
      if (values.title === row.title && values.content === row.content && sameTime(trashed, row.deletedAt)) return this.savedAs(entry, row);
      const deletedById = trashed ? (row.deletedAt ? row.deletedById : userId) : null;
      const updated = await this.db.note.updateMany({ where: { id: row.id, updatedAt: row.updatedAt }, data: { ...values, deletedAt: trashed, deletedById } });
      if (!updated.count) return this.lost(entry);
      this.touch([row.userId], [row.projectId], false);
      changed.push(entry);
    });
    await this.reread("note", changed);
  }

  // ---- Events

  private async events(pending: readonly Pending[]) {
    const { userId } = this.view;
    const rows = await loadRows(this.db, "event", pending.map((entry) => entry.change.id), this.view);
    const { creates, updates } = await this.sort("event", pending, rows, true);

    const made: { entry: Pending; data: Prisma.EventCreateManyInput }[] = [];
    for (const entry of creates) {
      const values = eventValues(entry.change.fields, null);
      if (isRefusal(values)) {
        this.answer(entry, "refused", { reason: values.refused });
        continue;
      }
      const trashed = entry.change.deletedAt ? trashedAt(entry.change.deletedAt, this.now) : null;
      made.push({ entry, data: { id: entry.change.id, ...values, hasEndTime: false, userId, deletedAt: trashed, deletedById: trashed ? userId : null } });
    }
    await this.createAll("event", made, (data) => this.db.event.createManyAndReturn({ data, skipDuplicates: true, select: { id: true } }));

    const changed: Pending[] = [];
    await inChunks(updates, async ({ entry, row }) => {
      const values = eventValues(entry.change.fields, row);
      if (isRefusal(values)) return this.answer(entry, "refused", { reason: values.refused });
      const trashed = entry.change.deletedAt ? (row.deletedAt ?? trashedAt(entry.change.deletedAt, this.now)) : null;
      const same =
        values.title === row.title &&
        values.description === row.description &&
        values.location === row.location &&
        sameTime(values.startTime, row.startTime) &&
        sameTime(values.endTime, row.endTime) &&
        sameTime(trashed, row.deletedAt);
      if (same) return this.savedAs(entry, row);
      const deletedById = trashed ? (row.deletedAt ? row.deletedById : userId) : null;
      const { title, description, location, startTime, endTime } = values;
      const updated = await this.db.event.updateMany({
        where: { id: row.id, updatedAt: row.updatedAt },
        data: { title, description, location, startTime, endTime, deletedAt: trashed, deletedById },
      });
      if (!updated.count) return this.lost(entry);
      this.touch([row.userId], [row.projectId]);
      changed.push(entry);
    });
    await this.reread("event", changed);
  }

  /** Makes new notes or events in one statement; an ID that turned up meanwhile is answered as `lost`. */
  private async createAll<Data>(kind: "note" | "event", made: { entry: Pending; data: Data }[], create: (data: Data[]) => Promise<{ id: string }[]>) {
    if (!made.length) return;
    const created = new Set((await create(made.map(({ data }) => data))).map((row) => row.id));
    for (const { entry } of made) if (!created.has(entry.change.id)) await this.lost(entry);
    const mine = made.filter(({ entry }) => created.has(entry.change.id)).map(({ entry }) => entry);
    if (mine.length) this.touch([this.view.userId], [], kind === "event");
    await this.reread(kind, mine);
  }
}

// ---------------------------------------------------------------------------------------------------------
// Reading what changed

/** Rows of a kind whose place in the stream is after the cursor's. */
function rowsAfter(k: number, p: StreamKey) {
  const t = new Date(p.t);
  if (k > p.k) return { updatedAt: { gte: t } };
  if (k < p.k) return { updatedAt: { gt: t } };
  return { OR: [{ updatedAt: { gt: t } }, { updatedAt: t, id: { gt: p.i } }] };
}

function recordsAfter(p: StreamKey): Prisma.SyncRecordWhereInput {
  const t = new Date(p.t);
  if (p.k < RECORDS) return { at: { gte: t } };
  return { OR: [{ at: { gt: t } }, { at: t, id: { gt: BigInt(p.i) } }] };
}

type Entry = { kind: SyncKind; id: string; at: Date };
type Page = { items: SyncItem[]; last: StreamKey | null; more: boolean };

/** The order of an answer's items: the kinds in turn, and subtasks after other tasks, so a parent in the same answer is always there first. */
const inTurn = (a: SyncItem, b: SyncItem) =>
  SYNC_KINDS.indexOf(a.kind) - SYNC_KINDS.indexOf(b.kind) || Number(Boolean(a.fields?.parentId)) - Number(Boolean(b.fields?.parentId));

/** The records an app reads, by their kind, and the kind of the item each is about: those only newer versions know (#742, #748, #787) too, if it does. */
function recordKinds(knows: Knows): Map<string, SyncKind> {
  const kinds = new Map<string, SyncKind>(SYNC_KINDS.map((kind) => [kind, kind]));
  if (knows.subtasks) kinds.set("subtask", "task");
  if (knows.assignees) kinds.set("assignee", "task").set("members", "project");
  if (knows.attachments) kinds.set("task_files", "task").set("note_files", "note");
  if (knows.attachments && knows.subtasks) kinds.set("subtask_files", "task");
  if (knows.taskDetails) kinds.set("task_details", "task");
  if (knows.taskDetails && knows.subtasks) kinds.set("subtask_details", "task");
  return kinds;
}

/**
 * The next page after the cursor: the rows of each kind by their updatedAt and the database's records by their
 * time, at most SYNC_PAGE_ITEMS of them and about SYNC_PAGE_BYTES, each item once, as it is now. What this
 * request saved is left out unless it changed again since.
 */
async function readPage(db: Db, view: View, cursor: SyncCursor, saved: Map<string, string>): Promise<Page> {
  const { p } = cursor;
  const { knows } = view;
  const kinds = recordKinds(knows);
  const projectIds = [...view.projects];
  const mine = { OR: [{ userId: view.userId }, { projectId: { in: projectIds } }] };
  const take = SYNC_PAGE_ITEMS + 1;
  const order = [{ updatedAt: "asc" as const }, { id: "asc" as const }];
  const select = { id: true, updatedAt: true };
  const [projects, labels, tasks, notes, events, records] = await Promise.all([
    db.project.findMany({ where: { id: { in: projectIds }, ...rowsAfter(0, p) }, select, orderBy: order, take }),
    db.label.findMany({
      where: { AND: [{ OR: [{ userId: view.userId, projectId: null }, { projectId: { in: projectIds } }] }, rowsAfter(1, p)] },
      select,
      orderBy: order,
      take,
    }),
    db.task.findMany({ where: { ...(knows.subtasks ? {} : { parentId: null }), AND: [mine, rowsAfter(2, p)] }, select, orderBy: order, take }),
    db.note.findMany({ where: { AND: [mine, rowsAfter(3, p)] }, select, orderBy: order, take }),
    db.event.findMany({ where: { AND: [mine, rowsAfter(4, p)] }, select, orderBy: order, take }),
    db.syncRecord.findMany({
      where: { kind: { in: [...kinds.keys()] }, at: { gte: new Date(cursor.b) }, AND: [mine, recordsAfter(p)] },
      select: { id: true, kind: true, itemId: true, at: true },
      orderBy: [{ at: "asc" }, { id: "asc" }],
      take,
    }),
  ]);
  const rowEntries = (kind: SyncKind, rows: { id: string; updatedAt: Date }[]): StreamEntry<Entry>[] =>
    rows.map((row) => ({ key: { t: row.updatedAt.getTime(), k: SYNC_KINDS.indexOf(kind), i: row.id }, value: { kind, id: row.id, at: row.updatedAt } }));
  const { entries, more } = mergeStreams(
    [
      rowEntries("project", projects),
      rowEntries("label", labels),
      rowEntries("task", tasks),
      rowEntries("note", notes),
      rowEntries("event", events),
      records.map((record) => ({
        key: { t: record.at.getTime(), k: RECORDS, i: record.id.toString() },
        value: { kind: kinds.get(record.kind)!, id: record.itemId, at: record.at },
      })),
    ],
    SYNC_PAGE_ITEMS,
  );

  const loaded = await Promise.all(
    SYNC_KINDS.map((kind) => loadRows(db, kind, entries.filter((entry) => entry.value.kind === kind).map((entry) => entry.value.id), view)),
  );
  const rows = new Map(SYNC_KINDS.map((kind, index) => [kind, loaded[index] as Map<string, AnyRow>]));

  const items = new Map<string, SyncItem>();
  let bytes = 0;
  let last: StreamKey | null = null;
  let cut = false;
  for (const entry of entries) {
    const { kind, id, at } = entry.value;
    const key = `${kind}:${id}`;
    const item = items.get(key);
    if (item) {
      // Changed again later in the page, such as its labels: the phone compares changes by this time.
      if (at.getTime() > Date.parse(item.updatedAt)) item.updatedAt = at.toISOString();
    } else {
      const next = itemOf(kind, id, rows.get(kind)?.get(id), view, at);
      const size = itemSize(next);
      if (items.size > 0 && bytes + size > SYNC_PAGE_BYTES) {
        cut = true;
        break;
      }
      bytes += size;
      items.set(key, next);
    }
    last = entry.key;
  }

  const answer = [...items.entries()]
    .filter(([key, item]) => {
      const version = saved.get(key);
      return version === undefined || (item.fields ? item.version !== version : version !== DELETED_VERSION);
    })
    .map(([, item]) => item)
    .sort(inTurn);
  return { items: answer, last, more: more || cut };
}

/** At most this many tasks, about 400 bytes each, and this many bytes: Vercel sends up to 4.5 MB, the results of the phone's changes included. */
const UNASSIGNED_ITEMS = 5_000;
const UNASSIGNED_BYTES = 2 * SYNC_PAGE_BYTES;

/**
 * Every task someone can be assigned to, the trash included, as if nobody were (`withoutAssignee`): what a phone gets
 * first that has a cursor from before AI Multi said it knows assignees (#754). They go in one answer, because with its
 * next request the app already sends what it takes for its own changes. Were there more than fit, those nobody has here
 * are left out first: an assignee picked on the phone then waits there until that task changes again.
 */
async function tasksWithoutAssignees(db: Db, view: View): Promise<SyncItem[]> {
  const rows = await db.task.findMany({
    where: {
      OR: [{ userId: view.userId }, { projectId: { in: [...view.projects] } }],
      project: { members: { some: {} } },
      ...(view.knows.subtasks ? {} : { parentId: null }),
    },
    select: { ...TASK_SELECT, description: false },
    orderBy: [{ assigneeId: { sort: "asc", nulls: "last" } }, { id: "asc" }],
    take: UNASSIGNED_ITEMS,
  });
  let bytes = 0;
  return rows
    .map((row) => withoutAssignee(itemOf("task", row.id, { ...row, description: null }, view)))
    .filter((item) => (bytes += itemSize(item)) <= UNASSIGNED_BYTES)
    .sort(inTurn);
}

// ---------------------------------------------------------------------------------------------------------
// One request

export type SyncScope = { userIds: string[]; projectIds: string[] };

/** `assigned`: the tasks the phone gave to someone, for `notifyAssigned`. */
export type SyncOutcome =
  | { ok: true; answer: SyncAnswer; feeds: SyncScope; live: SyncScope; assigned: string[] }
  | { ok: false; status: 409; error: "other_account" }
  | { ok: false; status: 410; error: "cursor_expired" };

const EXPIRED = { ok: false, status: 410, error: "cursor_expired" } as const;

/**
 * One sync: the phone's changes, then the next page of what changed since its cursor. Answers 409 when the phone
 * synced another account before, and 410 when the cursor can't say what changed since: it's too old, what the person
 * can open changed (they joined or left a project, or one was deleted), or the app knows more than when it got the
 * cursor (#742), so the phone reads everything again. A phone whose cursor is from before AI Multi said that it knows
 * assignees does that too, but gets 200 and `tasksWithoutAssignees` first (#754).
 */
export async function runSync({
  db = prisma,
  caller,
  request,
  now = new Date(),
}: {
  db?: Db;
  caller: MobileCaller;
  request: SyncRequest;
  now?: Date;
}): Promise<SyncOutcome> {
  const { userId } = caller;
  if (request.account !== null && request.account !== userId) return { ok: false, status: 409, error: "other_account" };

  const untold = request.knows.assignees && request.cursor !== null && gotAssigneesUntold(request.cursor);
  let cursor: SyncCursor | null = null;
  if (request.cursor !== null && !untold) {
    cursor = decodeCursor(request.cursor, request.knows);
    if (!cursor || isCursorExpired(cursor, now.getTime())) return EXPIRED;
  }
  // Read before the projects: a change of access that the list below doesn't show yet makes the next request a 410.
  const accessFrom = cursor ? cursor.b : startCursor(now.getTime(), 0).b;
  const access = await db.syncRecord.findMany({ where: { kind: "access", userId, at: { gt: new Date(accessFrom) } }, select: { at: true } });
  const accessTimes = access.map((record) => record.at.getTime());
  if (cursor && accessTimes.length !== cursor.a) return EXPIRED;
  const from = cursor ?? startCursor(now.getTime(), accessTimes.length);

  const projects = await db.project.findMany({ where: projectAccessWhere(userId), select: { id: true } });
  const view: View = { userId, projects: new Set(projects.map((project) => project.id)), knows: request.knows };

  const writer = new ChangeWriter(db, caller, view, now, request.changes.length);
  if (request.changes.length) await writer.apply(request.changes);
  const push = await keepPushAddress(db, caller.grantId, request.push);

  // Read before the items: of a file attached meanwhile, the phone hears with the next sync.
  const files = request.knows.attachments ? { files: await phoneFilesVersion(userId, caller.grantId) } : {};
  const page = untold ? { items: await tasksWithoutAssignees(db, view), last: null, more: true } : await readPage(db, view, from, writer.saved);
  const cursorAfter = untold ? from : nextCursor(from, page.last, page.more, now.getTime(), accessTimes);
  return {
    ok: true,
    answer: {
      account: userId,
      time: now.toISOString(),
      results: writer.results,
      items: page.items,
      cursor: encodeCursor(cursorAfter, request.knows),
      more: page.more,
      push,
      ...knowsToo(request.knows),
      ...files,
    },
    feeds: { userIds: [...writer.feeds.userIds], projectIds: [...writer.feeds.projectIds] },
    live: { userIds: [...writer.live.userIds], projectIds: [...writer.live.projectIds] },
    assigned: writer.assigned,
  };
}

/** Tells the people a sync gave tasks to, in their inbox, as when they're assigned on the web (SMART-08). */
export async function notifyAssigned(taskIds: readonly string[], actor: MobileCaller["actor"], db: Db = prisma) {
  const tasks = await db.task.findMany({
    where: { id: { in: [...taskIds] }, deletedAt: null },
    select: { id: true, title: true, assigneeId: true, project: { select: { name: true } } },
  });
  await notifyTasksAssigned({ tasks, actor });
}
