import { NextResponse } from "next/server";
import { requireApiUser } from "@/lib/auth";
import { connectedTask } from "@/lib/github-connect";
import { describeGithubFailure, parseGithubItemUrl } from "@/lib/github-core";
import { linkPastedRecord } from "@/lib/github-sync";
import { openToApp } from "@/lib/mobile/website-api";
import { prisma } from "@/lib/prisma";
import { consumeRateLimit, rateLimitedResponse } from "@/lib/rate-limit";
import { RATE_LIMITS } from "@/lib/rate-limit-core";
import { taskInclude, visibleTaskWhere } from "@/lib/task-include";

type RouteContext = { params: Promise<{ id: string }> };

const sameRepository = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/**
 * Links a task to a pull request or an issue by its pasted address (#283): `{ url }`, in the repository the task's project
 * is connected to, for someone who may edit the task. Answers with the task, as its page shows it.
 */
export const POST = openToApp("tasks/[id]/links", async (req: Request, context: RouteContext) => {
  try {
    const user = await requireApiUser();
    if (!user) return NextResponse.json({ error: "Authentication required" }, { status: 401 });
    const { id } = await context.params;
    const task = await connectedTask(id, user.id);
    if (task.refused) return task.refused;
    const { projectId, connection, github } = task;

    const limit = await consumeRateLimit(RATE_LIMITS.githubLinksUser, user.id);
    if (!limit.allowed) return rateLimitedResponse("links", limit);

    const body = (await req.json().catch(() => null)) as { url?: unknown } | null;
    const item = parseGithubItemUrl(body?.url);
    let { repo } = task;
    if (item && !sameRepository(item.repo, repo)) {
      // Another repository's, unless this one was renamed on GitHub since the project last asked.
      const found = await github.repository(connection);
      if ("repository" in found) repo = found.repository.full_name;
    }
    if (!item || !sameRepository(item.repo, repo)) {
      return NextResponse.json({ error: `Paste the address of a pull request or an issue in ${repo}.` }, { status: 400 });
    }

    const found = await github.item(connection, item.kind, item.number, repo);
    if ("problem" in found) {
      const missing = found.problem === "not-included";
      const error = missing ? `${repo} has no ${item.kind === "ISSUE" ? "issue" : "pull request"} #${item.number}.` : describeGithubFailure(found.problem, repo);
      return NextResponse.json({ error }, { status: missing ? 400 : 502 });
    }
    if (!(await linkPastedRecord({ ...connection, projectId }, found.record, { taskId: id, userId: user.id }))) {
      return NextResponse.json({ error: "The task or its project's repository changed meanwhile. Try again." }, { status: 409 });
    }
    return NextResponse.json(await prisma.task.findFirst({ where: { id, ...visibleTaskWhere(user.id) }, include: taskInclude(user.id) }));
  } catch (error) {
    console.error("POST /api/tasks/[id]/links error:", error);
    return NextResponse.json({ error: "Failed to add the link" }, { status: 500 });
  }
});
