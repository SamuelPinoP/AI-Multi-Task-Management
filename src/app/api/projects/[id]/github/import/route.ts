import { NextResponse } from "next/server";
import { requireApiUser, type ApiUser } from "@/lib/auth";
import type { GithubConnection, GithubInstallations } from "@/lib/github-app";
import { getGithubInstallations, githubConnection } from "@/lib/github-connect";
import { describeGithubFailure, type GithubProblem } from "@/lib/github-core";
import { forgetIssueImport, loadIssueImport, saveIssuePage, startIssueImport } from "@/lib/github-import";
import { describeTooManyIssues, issuesIn, readIssueScope } from "@/lib/github-import-core";
import { IMPORT_REPLACED } from "@/lib/import/core";
import { openToApp } from "@/lib/mobile/website-api";
import { prisma } from "@/lib/prisma";
import { getProjectAccess } from "@/lib/project-access";
import { canConnectGithub } from "@/lib/project-roles";

// A page waits for GitHub, then for its 100 tasks.
export const maxDuration = 60;

type RouteContext = { params: Promise<{ id: string }> };
type Check = { user: ApiUser; projectId: string; repo: string; connection: GithubConnection; github: GithubInstallations };

const refuse = (status: number, error: string) => NextResponse.json({ error }, { status });
const NOT_CONNECTED = "This project isn't connected to GitHub any more.";
const githubFailed = (problem: GithubProblem, repo: string) => refuse(502, describeGithubFailure(problem, repo));

/** Importing issues (#489) is for the owner and admins of a connected project. */
async function checkAccess(context: RouteContext): Promise<Check | { response: NextResponse }> {
  const user = await requireApiUser();
  if (!user) return { response: refuse(401, "Authentication required") };
  const { id } = await context.params;
  const access = await getProjectAccess(id, user.id);
  if (!access) return { response: refuse(404, "Project not found") };
  if (!canConnectGithub(access.accessLevel)) return { response: refuse(403, "Only the project's owner and admins can import issues.") };
  const github = getGithubInstallations();
  if (!github) return { response: refuse(404, "Connecting GitHub isn't set up on this deployment.") };
  const project = await prisma.project.findUnique({ where: { id }, select: { githubRepo: true, githubInstallationId: true, githubRepositoryId: true } });
  const connection = project && githubConnection(project);
  if (!project?.githubRepo || !connection) return { response: refuse(409, NOT_CONNECTED) };
  return { user, projectId: id, repo: project.githubRepo, connection, github };
}

/** `{ counts }`: how many open and closed issues the repository has, which the dialog shows before anything is made. */
export const GET = openToApp("projects/[id]/github/import", async (_req: Request, context: RouteContext) => {
  try {
    const check = await checkAccess(context);
    if ("response" in check) return check.response;
    const counts = await check.github.issueCounts(check.connection);
    return "problem" in counts ? githubFailed(counts.problem, check.repo) : NextResponse.json({ counts });
  } catch (error) {
    console.error("GET /api/projects/[id]/github/import error:", error);
    return refuse(500, "Couldn't count the issues. Try again.");
  }
});

/** Starts an import of `{ scope }`: "open", "closed" or "all". It makes no task yet: the browser asks for each page (PATCH). Answers `{ run }`. */
export const POST = openToApp("projects/[id]/github/import", async (req: Request, context: RouteContext) => {
  try {
    const check = await checkAccess(context);
    if ("response" in check) return check.response;
    const scope = readIssueScope(((await req.json().catch(() => null)) as { scope?: unknown } | null)?.scope);
    if (!scope) return refuse(400, "Choose the open issues, the closed ones or both.");
    const counts = await check.github.issueCounts(check.connection);
    if ("problem" in counts) return githubFailed(counts.problem, check.repo);
    const tooMany = describeTooManyIssues(counts, scope);
    if (tooMany) return refuse(400, tooMany);
    const run = await startIssueImport(check, { scope, total: issuesIn(counts, scope) });
    return run ? NextResponse.json({ run }) : refuse(409, NOT_CONNECTED);
  } catch (error) {
    console.error("POST /api/projects/[id]/github/import error:", error);
    return refuse(500, "Couldn't start the import. Try again.");
  }
});

/**
 * Imports one page of up to 100 issues: the one at `{ position }` of the import `{ id }`, both as the last answer gave them.
 * Answers `{ run }`, how far the import is then. Asked for a page that's in already, it says only that.
 */
export const PATCH = openToApp("projects/[id]/github/import", async (req: Request, context: RouteContext) => {
  try {
    const check = await checkAccess(context);
    if ("response" in check) return check.response;
    const asked = (await req.json().catch(() => null)) as { id?: unknown; position?: unknown } | null;
    const run = await loadIssueImport(check.projectId);
    if (!run || run.id !== asked?.id) return refuse(409, IMPORT_REPLACED);
    if (run.finished || run.position !== asked.position) return NextResponse.json({ run });
    const page = await check.github.issuePage(check.connection, { repo: check.repo, scope: readIssueScope(run.scope) ?? "all", position: run.position });
    if ("problem" in page) return githubFailed(page.problem, check.repo);
    const saved = await saveIssuePage(check, run, page);
    return saved ? NextResponse.json({ run: saved }) : refuse(409, IMPORT_REPLACED);
  } catch (error) {
    console.error("PATCH /api/projects/[id]/github/import error:", error);
    return refuse(500, "Couldn't import the next issues. Try again.");
  }
});

/** Forgets how far the import got, to start over. The tasks it made stay. */
export const DELETE = openToApp("projects/[id]/github/import", async (_req: Request, context: RouteContext) => {
  try {
    const check = await checkAccess(context);
    if ("response" in check) return check.response;
    await forgetIssueImport(check.projectId);
    return NextResponse.json({ run: null });
  } catch (error) {
    console.error("DELETE /api/projects/[id]/github/import error:", error);
    return refuse(500, "Couldn't start over. Try again.");
  }
});
