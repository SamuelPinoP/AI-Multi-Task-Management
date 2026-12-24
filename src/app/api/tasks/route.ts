import { requireApiUser } from "@/lib/auth";
import { NextResponse } from "next/server";
import { syncGithubAfter } from "@/lib/github-sync";
import { guestLimitResponse } from "@/lib/guest-limits";
import { parseBody, taskCreateSchema } from "@/lib/schemas/task";
import { createTask } from "@/lib/task-writes";
import { listTasks, listTasksWithPreviews, listWholeTasks } from "@/lib/workspace-lists";
import { changeOrigin, runFollowUps } from "@/lib/writes";

// A new subtask under a task with an estimate gets its own after the response (#540), with a 20-second deadline.
export const maxDuration = 60;

/**
 * The tasks someone can see. A list asks for no more than it shows (#768): `description=preview` brings the start of each
 * description and `description=none` nothing of it, and `due=1` only the tasks with a due date, plus the one `task` names.
 *
 * Without `description` they come whole. A page still open from before #768 asks that way, and sends each description back
 * with whatever it saves: one that didn't come would be erased.
 */
export async function GET(req: Request) {
  try {
    const authUser = await requireApiUser();
    if (!authUser) return NextResponse.json({ error: "Authentication required" }, { status: 401 });

    const { searchParams } = new URL(req.url);
    const description = searchParams.get("description");
    const options = { due: searchParams.get("due") === "1", named: searchParams.get("task") };
    const read = description === "preview" ? listTasksWithPreviews : description === "none" ? listTasks : listWholeTasks;
    const tasks = await read(authUser.id, options);
    await syncGithubAfter({ userId: authUser.id });
    return NextResponse.json(tasks);
  } catch (error) {
    console.error("GET /api/tasks error:", error);
    return NextResponse.json({ error: "Failed to fetch tasks" }, { status: 500 });
  }
}

export async function POST(req: Request) {
  try {
    // The body is checked first (src/lib/schemas/task.ts), then the account; the rules that need the
    // database (parent, note, project, assignee, labels) are in createTask, which the AI's changes use too.
    const parsed = parseBody(taskCreateSchema, await req.json());
    if ("error" in parsed) return NextResponse.json({ error: parsed.error }, { status: 400 });

    const user = await requireApiUser();
    if (!user) return NextResponse.json({ error: "Authentication required" }, { status: 401 });
    const guestLimit = await guestLimitResponse(user, "tasks");
    if (guestLimit) return guestLimit;

    const result = await createTask(user, parsed.data);
    if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status });
    runFollowUps(user, [result.followUp], changeOrigin(req));
    return NextResponse.json(result.value, { status: 201 });
  } catch (error) {
    console.error("POST /api/tasks error:", error);
    return NextResponse.json({ error: "Failed to create task" }, { status: 500 });
  }
}
