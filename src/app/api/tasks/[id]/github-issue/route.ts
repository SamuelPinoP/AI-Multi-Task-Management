import { NextResponse } from "next/server";
import { requireApiUser } from "@/lib/auth";
import { requestAppUrl } from "@/lib/calendar-feed-store";
import { connectedTask } from "@/lib/github-connect";
import { sendTaskToGithub, type SentTask } from "@/lib/github-send";
import { describeSendProblem } from "@/lib/github-send-core";
import { openToApp } from "@/lib/mobile/website-api";
import { prisma } from "@/lib/prisma";
import { consumeRateLimit, rateLimitedResponse } from "@/lib/rate-limit";
import { RATE_LIMITS } from "@/lib/rate-limit-core";
import { taskInclude, visibleTaskWhere } from "@/lib/task-include";

type RouteContext = { params: Promise<{ id: string }> };

/** GitHub can take a while, and the task waits for it. */
export const maxDuration = 60;

/** Why the task has no new issue, in words, and whether that's the task (4xx) or GitHub (502). */
function refusal(sent: Exclude<SentTask, { problem?: undefined }>, repo: string) {
  switch (sent.problem) {
    case "linked":
      return { status: 409, error: `This task is linked to issue #${sent.issue} already.` };
    case "changed":
      return { status: 409, error: "The task or its project's repository changed meanwhile. Try again." };
    case "lost":
      return { status: 500, error: `GitHub opened issue #${sent.issue}, but the task couldn't be linked to it. Paste the issue's address on the task instead of sending it again.` };
    default:
      return { status: sent.problem === "too-long" || sent.problem === "rejected" ? 400 : 502, error: describeSendProblem(sent.problem, repo) };
  }
}

/**
 * Sends a task to GitHub as a new issue (#490), in the repository the task's project is connected to, for someone who may
 * edit the task. Answers with the task, as its page shows it, linked to the issue.
 */
export const POST = openToApp("tasks/[id]/github-issue", async (req: Request, context: RouteContext) => {
  try {
    const user = await requireApiUser();
    if (!user) return NextResponse.json({ error: "Authentication required" }, { status: 401 });
    const { id } = await context.params;
    const task = await connectedTask(id, user.id);
    if (task.refused) return task.refused;

    const limit = await consumeRateLimit(RATE_LIMITS.githubLinksUser, user.id);
    if (!limit.allowed) return rateLimitedResponse("issues", limit);

    const sent = await sendTaskToGithub({ taskId: id, ...task }, (await requestAppUrl()) ?? new URL(req.url).origin);
    if (sent.problem !== undefined) {
      const { status, error } = refusal(sent, task.repo);
      return NextResponse.json({ error }, { status });
    }
    return NextResponse.json(await prisma.task.findFirst({ where: { id, ...visibleTaskWhere(user.id) }, include: taskInclude(user.id) }));
  } catch (error) {
    console.error("POST /api/tasks/[id]/github-issue error:", error);
    return NextResponse.json({ error: "Failed to send the task to GitHub" }, { status: 500 });
  }
});
