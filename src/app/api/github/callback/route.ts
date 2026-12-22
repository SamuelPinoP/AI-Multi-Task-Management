import type { NextRequest } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { confirmGithubAccount } from "@/lib/github-app";
import { endGithubTrip, getGithubApp, GITHUB_TRIP_COOKIE, githubCallbackUrl, goToGithub, saveGithubAccount } from "@/lib/github-connect";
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
  if (!trip) return endGithubTrip(request.url, "failed");
  const end = (arrival: Parameters<typeof endGithubTrip>[1]) => endGithubTrip(request.url, arrival, trip.projectId);
  if (trip.step !== "account" || searchParams.get("state") !== trip.state) return end("failed");
  const refused = searchParams.get("error");
  if (refused) return end(refused === "access_denied" ? "cancelled" : "failed");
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
    if (!account) return end("failed");
    await saveGithubAccount(user.id, account);
    if (!account.installed && !trip.installed) {
      return goToGithub(settings, { step: "install", projectId: trip.projectId, userId: user.id, installed: true }, origin);
    }
    return end("choose");
  } catch (error) {
    console.error("GET /api/github/callback error:", error);
    return end("failed");
  }
}
