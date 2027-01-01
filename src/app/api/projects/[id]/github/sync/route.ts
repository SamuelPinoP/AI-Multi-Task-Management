import { NextResponse } from "next/server";
import { requireApiUser } from "@/lib/auth";
import { getGithubApp, githubConnection } from "@/lib/github-connect";
import { describeGithubFailure } from "@/lib/github-core";
import { syncGithubNow } from "@/lib/github-sync";
import { changedByGithubSync, describeGithubSync, describeGithubWait, secondsUntilGithubSync } from "@/lib/github-sync-core";
import { openToApp } from "@/lib/mobile/website-api";
import { prisma } from "@/lib/prisma";
import { getProjectAccess } from "@/lib/project-access";

type RouteContext = { params: Promise<{ id: string }> };

/**
 * Sync now (#283), for every member: asks GitHub what changed in the project's repository, brings its tasks up to date and
 * says what came of it. The 2 minutes between a project's syncs count here too: sooner, it only says how long to wait.
 */
export const POST = openToApp("projects/[id]/github/sync", async (_req: Request, context: RouteContext) => {
  try {
    const user = await requireApiUser();
    if (!user) return NextResponse.json({ error: "Authentication required" }, { status: 401 });
    const { id } = await context.params;
    if (!(await getProjectAccess(id, user.id))) return NextResponse.json({ error: "Project not found" }, { status: 404 });
    if (!getGithubApp()) return NextResponse.json({ error: "Connecting GitHub isn't set up on this deployment." }, { status: 404 });

    const result = await syncGithubNow(user.id, id);
    const project = await prisma.project.findUnique({
      where: { id },
      select: { githubRepo: true, githubInstallationId: true, githubRepositoryId: true, githubSyncStartedAt: true, githubSyncedAt: true },
    });
    if (!project?.githubRepo || !githubConnection(project)) {
      return NextResponse.json({ error: "This project isn't connected to GitHub any more." }, { status: 409 });
    }
    const syncedAt = project.githubSyncedAt;
    if (!result) {
      const seconds = Math.max(1, secondsUntilGithubSync(project.githubSyncStartedAt, new Date()));
      return NextResponse.json({ syncedAt, message: describeGithubWait(seconds), changed: false });
    }
    if ("problem" in result) return NextResponse.json({ error: describeGithubFailure(result.problem, project.githubRepo) }, { status: 502 });
    return NextResponse.json({ syncedAt, message: describeGithubSync(result), changed: changedByGithubSync(result) });
  } catch (error) {
    console.error("POST /api/projects/[id]/github/sync error:", error);
    return NextResponse.json({ error: "Failed to sync with GitHub" }, { status: 500 });
  }
});
