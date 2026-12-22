import "server-only";
import { TaskStatus } from "@prisma/client";
import { filesVersion } from "@/lib/attachments/mailbox";
import { normalizeAuthEmail } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { projectAccessWhere } from "@/lib/project-access";
import { getDirectUnreadCounts } from "@/lib/direct-chats";
import { getGithubApp, githubConnection } from "@/lib/github-connect";
import { githubSyncUnderWay } from "@/lib/github-sync-core";
import { chatProjectsWhere, getChatUnreadCounts } from "@/lib/project-chat-unread";
import { isMobileAppEnabled, MOBILE_APP_GRANTS } from "@/lib/mobile/app";
import { hearsLive } from "@/lib/realtime-core";
import { countTrash } from "@/lib/trash";
import { getGuestUsage } from "@/lib/guest-limits";
import type { GuestUsage } from "@/lib/guest-limits-core";
import { getWorkspaceStamp } from "@/lib/workspace-stamp";

/** How many projects the sidebar lists; the rest are one click away on /projects. */
export const SIDEBAR_PROJECT_LIMIT = 8;

export type WorkspaceNavProject = {
  id: string;
  name: string;
  color: string | null;
  openTasks: number;
  /** Unread messages in the project chat (SIDE-03). */
  unreadChat: number;
};

export type WorkspaceNav = {
  /** Active projects the user owns or is a member of, most recently updated first. */
  projects: WorkspaceNavProject[];
  activeProjectCount: number;
  /** Open (not done, not trashed) tasks on the Tasks page: the user's own plus shared project tasks. */
  openTasks: number;
  pendingInvitations: number;
  /** How many chats have unread messages, for the sidebar's Chats badge. */
  unreadChats: number;
  /** Unread notifications in the bell's inbox (SMART-08). */
  unreadNotifications: number;
  /** Items the Trash page lists; the sidebar shows Trash only when there are some (#404). */
  trashItems: number;
  /** What a guest has made, for the guest profile's meters (#458); null for accounts. */
  guest: GuestUsage | null;
  /** Whether a change made elsewhere can reach the reader's open pages live (#496): a teammate's, or their own phone's (#744). */
  hearsLive: boolean;
  /** Whether a sync with GitHub was due or under way when these were counted (#283): a page that shows tasks then looks again. */
  githubSyncing: boolean;
  /** Changes when this browser may have attached files to download, send or delete (#743, `filesVersion()`). */
  files: string;
  /** The workspace stamp these counts go with (`getWorkspaceStamp()`): sent back, it lets the route say only that nothing changed. */
  stamp: string;
};

/** `/api/workspace-nav`'s answer to a page that sent the stamp it has: new counts, or only that nothing changed since. */
export type WorkspaceNavAnswer = WorkspaceNav | { unchanged: true; stamp: string };

type NavUser = { id: string; email: string; emailVerifiedAt: Date | null; isGuest: boolean };

/** Counts and project links for the app shell's sidebar, top bar and bottom tabs, with their stamp. */
export async function getWorkspaceNav(user: NavUser): Promise<WorkspaceNav> {
  return (await getWorkspaceNavSince(user, null)) as WorkspaceNav;
}

/**
 * The counts, or only that nothing changed while the stamp is still `since`: one query instead of a dozen. The
 * stamp is read before the counts, so a change made while they're counted moves it again and shows next time.
 */
export async function getWorkspaceNavSince(user: NavUser, since: string | null): Promise<WorkspaceNavAnswer> {
  const stamp = await getWorkspaceStamp(user);
  if (since && since === stamp) return { unchanged: true, stamp };
  return { ...(await countWorkspaceNav(user)), stamp };
}

async function countWorkspaceNav(user: NavUser): Promise<Omit<WorkspaceNav, "stamp">> {
  const activeProjectsWhere = { AND: [projectAccessWhere(user.id), { status: "ACTIVE" as const }] };
  const openTaskWhere = { deletedAt: null, status: { not: TaskStatus.DONE } };

  const [projects, activeProjectCount, openTasks, pendingInvitations, chatProjects, unreadNotifications, trashItems, guest, files] = await Promise.all([
    prisma.project.findMany({
      where: activeProjectsWhere,
      select: {
        id: true,
        name: true,
        color: true,
        _count: { select: { tasks: { where: openTaskWhere } } },
      },
      orderBy: { updatedAt: "desc" },
      take: SIDEBAR_PROJECT_LIMIT,
    }),
    prisma.project.count({ where: activeProjectsWhere }),
    prisma.task.count({
      where: { ...openTaskWhere, OR: [{ userId: user.id }, { project: projectAccessWhere(user.id) }] },
    }),
    // Invitations stay hidden until the email is confirmed (#130), so they aren't counted either.
    user.emailVerifiedAt
      ? prisma.projectInvitation.count({
          where: {
            status: "PENDING",
            OR: [{ invitedUserId: user.id }, { invitedEmail: normalizeAuthEmail(user.email) }],
          },
        })
      : 0,
    prisma.project.findMany({
      where: chatProjectsWhere(user.id),
      select: {
        id: true,
        userId: true,
        githubInstallationId: true,
        githubRepositoryId: true,
        githubSyncStartedAt: true,
        // Two members tell whether anyone but the reader is in it.
        members: { where: { userId: { not: null } }, select: { userId: true }, take: 2 },
      },
    }),
    prisma.notification.count({ where: { userId: user.id, readAt: null } }),
    countTrash(user.id),
    getGuestUsage(user),
    // Guests can't attach files.
    user.isGuest ? "" : filesVersion(user.id),
  ]);
  const [unreadChat, unreadDirect, phones] = await Promise.all([
    getChatUnreadCounts(user.id, chatProjects.map((project) => project.id)),
    getDirectUnreadCounts(user.id),
    isMobileAppEnabled(process.env) ? prisma.mcpGrant.count({ where: { userId: user.id, revokedAt: null, ...MOBILE_APP_GRANTS } }) : 0,
  ]);

  const now = new Date();
  return {
    projects: projects.map(({ _count, ...project }) => ({
      ...project,
      openTasks: _count.tasks,
      unreadChat: unreadChat.get(project.id) ?? 0,
    })),
    activeProjectCount,
    openTasks,
    pendingInvitations,
    // Project chats and direct chats (#387) with new messages.
    unreadChats: unreadChat.size + unreadDirect.size,
    unreadNotifications,
    trashItems,
    guest,
    hearsLive: hearsLive(user.id, { projects: chatProjects, hasPhone: phones > 0 }),
    githubSyncing: getGithubApp() !== null && chatProjects.some((project) => githubConnection(project) !== null && githubSyncUnderWay(project.githubSyncStartedAt, now)),
    files,
  };
}
