import "server-only";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";

/**
 * Turns a guest workspace into an account, keeping everything in it (#459): the same user stops
 * being a guest and gets the new account's details. Its guest sessions end, so the account starts
 * its own. Its sign-up date becomes today, the day the account began. Null when the user isn't a
 * guest any more (the daily cleanup deleted it, or another tab signed up first).
 */
export async function upgradeGuest(
  guestId: string,
  data: Pick<Prisma.UserUpdateInput, "email" | "name" | "username" | "passwordHash" | "emailVerifiedAt" | "oauthAccounts">,
): Promise<{ id: string; email: string } | null> {
  try {
    const [user] = await prisma.$transaction([
      prisma.user.update({
        where: { id: guestId, isGuest: true },
        data: { ...data, isGuest: false, createdAt: new Date() },
        select: { id: true, email: true },
      }),
      prisma.session.deleteMany({ where: { userId: guestId } }),
    ]);
    return user;
  } catch (error) {
    // No such guest: P2025 is Prisma's "record to update not found".
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2025") return null;
    throw error;
  }
}

/**
 * A guest workspace the visitor did nothing in (#544): every task, event, note and project in it
 * came with it and is as it came, with nothing added to it, and the guest made nothing else. Prisma
 * stamps a new row's `updatedAt` with its `createdAt`, and every change moves it on. Opening pages
 * leaves nothing that counts.
 */
const holdsOnlyItsSample = {
  tasks: {
    every: {
      isStarter: true,
      updatedAt: { lte: prisma.task.fields.createdAt },
      // A task's history, comments, labels, links and blockers are rows of their own.
      events: { none: {} },
      comments: { none: {} },
      labels: { none: {} },
      links: { none: {} },
      blockedBy: { none: {} },
    },
  },
  events: { every: { isStarter: true, updatedAt: { lte: prisma.event.fields.createdAt } } },
  notes: { every: { isStarter: true, updatedAt: { lte: prisma.note.fields.createdAt } } },
  projects: {
    every: {
      isStarter: true,
      updatedAt: { lte: prisma.project.fields.createdAt },
      comments: { none: {} },
      attachmentUploads: { none: {} },
      labels: { none: {} },
      photo: { is: null },
      members: { none: {} },
      invitations: { none: {} },
    },
  },
  treePages: { none: {} },
  labels: { none: {} },
  weeklyGoals: { none: {} },
  projectMemberships: { none: {} },
  // Deleting AI requests would also shrink the app's daily count of them.
  agentRuns: { none: {} },
  agentChats: { none: {} },
} satisfies Prisma.UserWhereInput;

/**
 * Logging in to an account from a guest workspace leaves the workspace behind, where nobody can open
 * it again (#543). One that holds only its sample is deleted then (#544), so a browser that comes
 * back and logs in doesn't leave a workspace on every visit; one with anything of the visitor's stays
 * for the daily cleanup, as before. Signing up turns the guest into the account, which keeps it
 * (#459). A failure is only logged, since the login went through.
 */
export async function leaveGuestWorkspace(current: { id: string; isGuest: boolean } | null, accountId: string) {
  if (!current?.isGuest || current.id === accountId) return;
  try {
    await prisma.user.deleteMany({ where: { id: current.id, isGuest: true, ...holdsOnlyItsSample } });
  } catch (error) {
    console.error("guest_leave_failed", { errorName: error instanceof Error ? error.name : "UnknownError" });
  }
}
