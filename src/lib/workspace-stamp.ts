import "server-only";
import { normalizeAuthEmail } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { dayKeyInZone } from "@/lib/user-time";
import { getUserTimeZone } from "@/lib/user-time-server";

/**
 * A short string that changes whenever something a workspace page shows may have changed for this reader: a row
 * added, edited or removed among their own and their projects' rows in every table of `STAMP_TABLES`
 * (`workspace-stamp-core.ts`), or a new day where they are. It's how many such rows there are and the latest time
 * one changed, from one query, and today's date, so a page someone comes back to refreshes only when something
 * did change (#685). Counting the rows catches what's deleted outright; the times catch edits. A row
 * seen by more than the reader (another member's project they left, say) can only cause a refresh that wasn't
 * needed. Pinning a message leaves its time alone, which says when its text was edited, so a pinned one counts
 * twice. Two edits leave no time behind and wait for the next change or page: a linked Google account's new
 * address, and an AI proposal's step reworded before it's decided.
 */
export async function getWorkspaceStamp(user: { id: string; email: string }): Promise<string> {
  const userId = user.id;
  const email = normalizeAuthEmail(user.email);
  const [[row], timeZone] = await Promise.all([stampRows(userId, email), getUserTimeZone()]);
  // A new day changes what Today, Home and the calendars show with nothing changed in the database.
  return `${String(row?.rows ?? 0)}.${row?.at ? row.at.getTime() : 0}.${dayKeyInZone(timeZone)}`;
}

function stampRows(userId: string, email: string) {
  return prisma.$queryRaw<Array<{ rows: bigint | number | null; at: Date | null }>>`
    WITH my_projects AS (
      SELECT "id" FROM "Project" WHERE "userId" = ${userId}
      UNION
      SELECT "projectId" FROM "ProjectMember" WHERE "userId" = ${userId}
    ),
    my_tasks AS (
      SELECT "id", "updatedAt" FROM "Task"
      WHERE "userId" = ${userId} OR "assigneeId" = ${userId} OR "projectId" IN (SELECT "id" FROM my_projects)
    ),
    my_notes AS (
      SELECT "id", "updatedAt" FROM "Note" WHERE "userId" = ${userId} OR "projectId" IN (SELECT "id" FROM my_projects)
    ),
    my_direct_chats AS (
      SELECT "id", "createdAt" FROM "DirectChat" WHERE "userAId" = ${userId} OR "userBId" = ${userId}
    ),
    my_tree_pages AS (
      SELECT "id", "updatedAt" FROM "TreePage" WHERE "userId" = ${userId}
    ),
    parts ("rows", "at") AS (
      SELECT count(*), max("updatedAt") FROM my_tasks
      UNION ALL SELECT count(*), max("createdAt") FROM "TaskLabel" WHERE "taskId" IN (SELECT "id" FROM my_tasks)
      UNION ALL SELECT count(*), max("updatedAt") FROM "TaskComment" WHERE "taskId" IN (SELECT "id" FROM my_tasks)
      UNION ALL SELECT count(*), max("updatedAt") FROM "TaskLink" WHERE "taskId" IN (SELECT "id" FROM my_tasks)
      UNION ALL SELECT count(*), max("createdAt") FROM "TaskDependency" WHERE "taskId" IN (SELECT "id" FROM my_tasks)
      UNION ALL SELECT count(*), max("updatedAt") FROM my_notes
      UNION ALL SELECT count(*), max("changedAt") FROM "Attachment" WHERE "noteId" IN (SELECT "id" FROM my_notes) OR "taskId" IN (SELECT "id" FROM my_tasks)
      UNION ALL SELECT count(*), max("updatedAt") FROM "Event" WHERE "userId" = ${userId} OR "projectId" IN (SELECT "id" FROM my_projects)
      UNION ALL SELECT count(*), max("updatedAt") FROM "Project" WHERE "id" IN (SELECT "id" FROM my_projects)
      UNION ALL SELECT count(*), max("updatedAt") FROM "ProjectMember" WHERE "projectId" IN (SELECT "id" FROM my_projects)
      UNION ALL SELECT count(*), max("updatedAt") FROM "ProjectSection" WHERE "projectId" IN (SELECT "id" FROM my_projects)
      UNION ALL SELECT count(*), max("updatedAt") FROM "ProjectPhoto" WHERE "projectId" IN (SELECT "id" FROM my_projects)
      UNION ALL SELECT count(*) + count(*) FILTER (WHERE "pinned"), max("updatedAt") FROM "ProjectComment" WHERE "projectId" IN (SELECT "id" FROM my_projects)
      UNION ALL SELECT count(*), max("updatedAt") FROM "ProjectInvitation"
        WHERE "invitedUserId" = ${userId} OR "invitedEmail" = ${email} OR "projectId" IN (SELECT "id" FROM my_projects)
      UNION ALL SELECT count(*), max("updatedAt") FROM "FailingCheck" WHERE "projectId" IN (SELECT "id" FROM my_projects)
      UNION ALL SELECT count(*), max("lastReadAt") FROM "ProjectChatRead" WHERE "userId" = ${userId}
      UNION ALL SELECT count(*), max("createdAt") FROM my_direct_chats
      UNION ALL SELECT count(*) + count(*) FILTER (WHERE "pinned"), max("updatedAt") FROM "DirectMessage" WHERE "chatId" IN (SELECT "id" FROM my_direct_chats)
      UNION ALL SELECT count(*), max("lastReadAt") FROM "DirectChatRead" WHERE "userId" = ${userId}
      UNION ALL SELECT count(*), max("updatedAt") FROM "Label" WHERE "userId" = ${userId} OR "projectId" IN (SELECT "id" FROM my_projects)
      UNION ALL SELECT count(*), max("updatedAt") FROM "WeeklyGoal" WHERE "userId" = ${userId}
      UNION ALL SELECT count(*), max("updatedAt") FROM my_tree_pages
      UNION ALL SELECT count(*), max("updatedAt") FROM "TreeNode" WHERE "pageId" IN (SELECT "id" FROM my_tree_pages)
      UNION ALL SELECT count(*), max(GREATEST("createdAt", "readAt")) FROM "Notification" WHERE "userId" = ${userId}
      UNION ALL SELECT count(*), max("updatedAt") FROM "AgentChat" WHERE "userId" = ${userId}
      UNION ALL SELECT count(*), max(GREATEST("createdAt", "decidedAt")) FROM "AgentProposal" WHERE "userId" = ${userId}
      UNION ALL SELECT count(*), max(GREATEST("createdAt", "revokedAt")) FROM "McpGrant" WHERE "userId" = ${userId}
      UNION ALL SELECT count(*), max("createdAt") FROM "OAuthAccount" WHERE "userId" = ${userId}
      UNION ALL SELECT count(*), max("updatedAt") FROM "User" WHERE "id" = ${userId}
    )
    SELECT sum("rows")::bigint AS "rows", max("at") AS "at" FROM parts`;
}
