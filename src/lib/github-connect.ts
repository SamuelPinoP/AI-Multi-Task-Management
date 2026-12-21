import "server-only";
import { NextResponse } from "next/server";
import {
  githubAccountUrl,
  githubAppSettings,
  githubInstallations,
  githubInstallUrl,
  type ConfirmedGithubAccount,
  type GithubAppSettings,
  type GithubConnection,
  type GithubInstallations,
} from "@/lib/github-app";
import { GITHUB_CONNECT_MINUTES, readGithubChoices, type GithubArrival, type GithubTrip } from "@/lib/github-connect-core";
import { randomUrlSafe } from "@/lib/google-auth-core";
import { prisma } from "@/lib/prisma";

// Connecting a project to a repository through the "AI Multi" GitHub App (#487). One trip to GitHub and back:
//
// 1. Connect goes to GitHub's account page. GitHub asks the person once; after that it sends them straight back.
// 2. The callback asks GitHub who they are and which repositories both they and the app can open. If the app isn't
//    installed anywhere they can reach, it goes on to the install page, and /api/github/setup brings them back to step 1.
// 3. The project's page opens the picker, and connecting takes only a repository from that list.
//
// The account comes first because GitHub's install page never sends back someone whose organization already installed the
// app: starting there, they would be stuck. Every address on the way is one the server wrote.

/** The app's settings, or null when it isn't set up here. */
export function getGithubApp(): GithubAppSettings | null {
  return githubAppSettings(process.env);
}

let shared: GithubInstallations | null = null;

/** Reads connected repositories; null when the app isn't set up here. One per server instance, so requests share its tokens. */
export function getGithubInstallations(): GithubInstallations | null {
  const settings = getGithubApp();
  if (!settings) return null;
  return (shared ??= githubInstallations(settings));
}

/** How the server opens a project's repository, or null when it has none or links a public one by its name. */
export function githubConnection(project: { githubInstallationId: string | null; githubRepositoryId: string | null }): GithubConnection | null {
  const { githubInstallationId: installationId, githubRepositoryId: repositoryId } = project;
  return installationId && repositoryId ? { installationId, repositoryId } : null;
}

/** Holds the trip between leaving for GitHub and coming back. */
export const GITHUB_TRIP_COOKIE = "ai_multi_task_github_trip";
const GITHUB_TRIP_PATH = "/api/github";

function keepTrip(response: NextResponse, value: string, maxAge: number) {
  response.cookies.set(GITHUB_TRIP_COOKIE, value, {
    httpOnly: true,
    // Lax still comes along on GitHub's redirect back, a top-level navigation.
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: GITHUB_TRIP_PATH,
    maxAge,
  });
  return response;
}

/** The address GitHub sends the browser back to from its account page; it must be on the app's list exactly. */
export function githubCallbackUrl(requestOrigin: string) {
  return `${(process.env.APP_BASE_URL?.trim() || requestOrigin).replace(/\/+$/, "")}${GITHUB_TRIP_PATH}/callback`;
}

/**
 * The next page to open on GitHub, each time with a new state and PKCE secret. `respond` turns its address into the
 * answer, which then also carries the cookie.
 */
export function goToGithub(
  settings: GithubAppSettings,
  trip: Omit<GithubTrip, "state" | "codeVerifier">,
  requestOrigin: string,
  respond: (url: string) => NextResponse = (url) => NextResponse.redirect(url, 303),
) {
  const { state, codeVerifier } = { state: randomUrlSafe(), codeVerifier: randomUrlSafe() };
  const url =
    trip.step === "install" ? githubInstallUrl(settings, state) : githubAccountUrl(settings, { redirectUri: githubCallbackUrl(requestOrigin), state, codeVerifier });
  return keepTrip(respond(url), JSON.stringify({ ...trip, state, codeVerifier } satisfies GithubTrip), GITHUB_CONNECT_MINUTES * 60);
}

/** Ends the trip on the project's page, or on Projects when it didn't start from one, which says how it went. */
export function endGithubTrip(requestUrl: string | URL, arrival: GithubArrival, projectId?: string) {
  const path = projectId ? `/projects/${encodeURIComponent(projectId)}` : "/projects";
  return keepTrip(NextResponse.redirect(new URL(`${path}?github=${arrival}`, requestUrl), 303), "", 0);
}

/** Keeps the person's GitHub username, and for an hour the repositories they may connect. */
export async function saveGithubAccount(userId: string, { username, repositories, truncated }: ConfirmedGithubAccount, now = new Date()) {
  const list = { repositories, truncated, expiresAt: new Date(now.getTime() + GITHUB_CONNECT_MINUTES * 60_000) };
  await prisma.$transaction([
    prisma.user.update({ where: { id: userId }, data: { githubUsername: username } }),
    prisma.githubRepositoryList.upsert({ where: { userId }, create: { userId, ...list }, update: list }),
  ]);
}

/** The repositories the person may connect, or null once they've expired or been used. */
export async function getGithubChoices(userId: string, now = new Date()) {
  const list = await prisma.githubRepositoryList.findUnique({ where: { userId }, select: { repositories: true, truncated: true, expiresAt: true } });
  if (!list || list.expiresAt <= now) return null;
  return { repositories: readGithubChoices(list.repositories), truncated: list.truncated };
}
