// Live updates (#496), the app's side: the Worker's settings, and who hears about a change. No server
// imports, so it's unit tested with plain Node; src/lib/realtime-server.ts wires it to Prisma and Next.js.
import type { Prisma } from "@prisma/client";
import type { FeedScope } from "@/lib/calendar-feed-store-core";
import { MIN_REALTIME_SECRET_LENGTH, NOTIFY_MAX_PEOPLE } from "@/lib/realtime-protocol";

/** The Worker's address, without a trailing slash, and the secret it shares with the app. */
export type RealtimeSettings = { url: string; secret: string };

/**
 * What a change touched, as for calendar feeds: the people named, and the owner and members of the projects
 * named. Empty IDs are skipped.
 */
export type LiveScope = FeedScope;

/**
 * The Worker's settings, or null while live updates are off: REALTIME_URL unset or not an http(s) address,
 * or REALTIME_SECRET unset or shorter than the Worker accepts. Off, the app behaves as it did before #496.
 */
export function realtimeSettings(env: Record<string, string | undefined>): RealtimeSettings | null {
  const address = env.REALTIME_URL?.trim();
  const secret = env.REALTIME_SECRET?.trim();
  if (!address || !secret || secret.length < MIN_REALTIME_SECRET_LENGTH) return null;
  try {
    const url = new URL(address);
    if ((url.protocol !== "https:" && url.protocol !== "http:") || url.username || url.password || url.search || url.hash) return null;
    return { url: `${url.origin}${url.pathname.replace(/\/+$/, "")}`, secret };
  } catch {
    return null;
  }
}

/** Where a tab opens its socket: the Worker's /connect, over wss (ws for a local http stand-in). */
export function liveSocketUrl(base: string) {
  const url = new URL(`${base}/connect`);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  return url.toString();
}

/** Where the app's server sends its signed notify calls. */
export function liveNotifyUrl(base: string) {
  return `${base}/notify`;
}

function presentIds(values: LiveScope["userIds"]) {
  return [...new Set((values ?? []).filter((value): value is string => Boolean(value)))];
}

/** The scopes of several changes made together, such as an AI proposal's steps, as one. */
export function mergeLiveScopes(scopes: readonly LiveScope[]): LiveScope {
  return { userIds: presentIds(scopes.flatMap((scope) => scope.userIds ?? [])), projectIds: presentIds(scopes.flatMap((scope) => scope.projectIds ?? [])) };
}

/**
 * The people a change concerns, as a filter on users: those named, and everyone who can open the projects named
 * (their owner and members), as at the moment it runs. Null when it names nobody.
 */
export function liveAudienceWhere(scope: LiveScope): Prisma.UserWhereInput | null {
  const userIds = presentIds(scope.userIds);
  const projectIds = presentIds(scope.projectIds);
  const reached: Prisma.UserWhereInput[] = [];
  if (userIds.length) reached.push({ id: { in: userIds } });
  if (projectIds.length) {
    reached.push({ projects: { some: { id: { in: projectIds } } } }, { projectMemberships: { some: { projectId: { in: projectIds } } } });
  }
  return reached.length ? { OR: reached } : null;
}

/**
 * The notify calls for a change, each naming at most NOTIFY_MAX_PEOPLE. One that concerns only one person goes out
 * only when it came from their phone (#744), since no open page of theirs shows it yet. What they change on a page
 * is there already, and their other tabs refresh when they come back to them, as before.
 */
export function notifyGroups(people: readonly string[], { fromPhone = false }: { fromPhone?: boolean } = {}) {
  const unique = [...new Set(people)];
  if (unique.length < 2 && !fromPhone) return [];
  const groups: string[][] = [];
  for (let start = 0; start < unique.length; start += NOTIFY_MAX_PEOPLE) groups.push(unique.slice(start, start + NOTIFY_MAX_PEOPLE));
  return groups;
}

/**
 * Whether someone's tabs connect: only when a change made somewhere else can reach them. That's a teammate's, for
 * someone who shares one of these projects with anyone, or one from their own phone, while the Android app is
 * connected (`hasPhone`, #744). `projects` are the ones they can open, with up to two members each.
 */
export function hearsLive(
  userId: string,
  { projects, hasPhone }: { projects: readonly { userId: string; members: readonly { userId: string | null }[] }[]; hasPhone: boolean },
) {
  if (hasPhone) return true;
  return projects.some((project) => project.userId !== userId || project.members.some((member) => member.userId !== null && member.userId !== userId));
}
