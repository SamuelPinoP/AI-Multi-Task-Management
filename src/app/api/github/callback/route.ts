import type { NextRequest } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { confirmGithubAccount, githubErrorName } from "@/lib/github-app";
import { endGithubTrip, getGithubApp, getGithubChoices, GITHUB_TRIP_COOKIE, githubCallbackUrl, goToGithub, saveGithubAccount } from "@/lib/github-connect";
import { readGithubTrip } from "@/lib/github-connect-core";
import { getProjectAccess } from "@/lib/project-access";
import { canConnectGithub } from "@/lib/project-roles";
import { consumeRateLimit } from "@/lib/rate-limit";
import { RATE_LIMITS } from "@/lib/rate-limit-core";

/**
 * Where GitHub sends someone back from its account page (#487). Checks that this browser started the trip (`state`),
 * asks GitHub who they are and what they can connect, then opens the picker on the project's page. When the app isn't
 * installed anywhere they can reach, the trip goes on to install it.
 */
export async function GET(request: NextRequest) {
  const { searchParams, origin } = request.nextUrl;
  const trip = readGithubTrip(request.cookies.get(GITHUB_TRIP_COOKIE)?.value);
  // Not started in this browser, or started too long ago: never finish someone else's.
  if (!trip) return endGithubTrip(request.url, "expired");
  const end = (arrival: Parameters<typeof endGithubTrip>[1]) => endGithubTrip(request.url, arrival, trip.projectId);
  if (trip.step !== "account" || searchParams.get("state") !== trip.state) return end("failed");
  const refused = searchParams.get("error");
  if (refused === "access_denied") return end("cancelled");
  if (refused) {
    // GitHub's other reasons are about the app: its addresses, or that it's suspended there.
    console.error("github_app_request_failed", { step: "person", error: githubErrorName(refused) });
    return end("settings");
  }
  const code = searchParams.get("code");
  const settings = getGithubApp();
  if (!code || !settings) return end("failed");

  try {
    // Checked when the trip started, and again here: someone else may be logged in now, or the person's role changed.
    const user = await getCurrentUser();
    if (!user || user.isGuest || user.id !== trip.userId) return end("failed");
    const access = await getProjectAccess(trip.projectId, user.id);
    if (!canConnectGithub(access?.accessLevel)) return end("failed");
    if (!(await consumeRateLimit(RATE_LIMITS.githubConnectUser, user.id)).allowed) return end("busy");

    const account = await confirmGithubAccount(settings, { code, redirectUri: githubCallbackUrl(origin), codeVerifier: trip.codeVerifier });
    if ("problem" in account) {
      if (account.problem !== "stale-code") return end(account.problem);
      // This address was opened twice, as by a reload, or late. GitHub knows the person by now, so it sends them straight back
      // with a new code.
      if (!trip.again) return goToGithub(settings, { ...trip, again: true }, origin);
      // Twice in a row: something opens every address twice, and the other request has saved the list by now.
      const choices = await getGithubChoices(user.id);
      if (!choices) return end("failed");
      if (choices.repositories.length || trip.installed) return end("choose");
    } else {
      await saveGithubAccount(user.id, account);
      if (account.installed || trip.installed) return end("choose");
    }
    return goToGithub(settings, { step: "install", projectId: trip.projectId, userId: user.id, installed: true }, origin);
  } catch (error) {
    console.error("GET /api/github/callback error:", error);
    return end("failed");
  }
}
