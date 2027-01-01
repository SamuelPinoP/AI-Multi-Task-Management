// The website's API routes that the Android app uses too (#786), with its own sign-in: the list, and what a request with the
// app's token goes through before the route runs. The same code answers both, so a feature the website has needs no second
// version for the phone, and both follow the same rules. What the app keeps a copy of (projects, labels, tasks, notes and
// events) still goes through its sync, which works offline too (sync-core.ts). Plain functions with the database and the
// clock passed in, so tests need no server; website-api.ts wires them up.
import { authorizeMobileRequest } from "@/lib/mobile/access";
import { asAppCaller, bringsToken } from "@/lib/mobile/app-caller";

type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

/**
 * The routes that are open to the app, by their folder in src/app/api, with the methods that are. Any other is closed to it,
 * a new one too, and answers its token 401. To open one, add it here, wrap its handlers with openToApp and add it to the
 * README's list ("The Android app"); docs/conventions.md says what to look at first. Passwords, sign-in, connected apps,
 * billing and scheduled jobs never go here.
 */
export const APP_ROUTES = {
  // A task's comments and history, and what the sync doesn't bring of it: what blocks it and its links to GitHub.
  "tasks/[id]": ["GET"],
  "tasks/[id]/activity": ["GET"],
  "tasks/[id]/comments": ["POST"],
  "tasks/[id]/comments/[commentId]": ["PATCH", "DELETE"],
  "tasks/[id]/dependencies": ["POST"],
  "tasks/[id]/dependencies/[blockedById]": ["DELETE"],
  // Changes to several tasks at once, and estimates.
  "tasks/bulk": ["PATCH", "DELETE"],
  "tasks/[id]/estimate": ["POST"],
  // A project's sections.
  "projects/[id]/sections": ["POST", "PATCH"],
  "projects/[id]/sections/[sectionId]": ["PATCH", "DELETE"],
  // GitHub, except for connecting it: that goes through GitHub's own pages and back, in one browser.
  "projects/[id]/github": ["GET", "PUT", "PATCH", "DELETE"],
  "projects/[id]/github/sync": ["POST"],
  "projects/[id]/github/import": ["GET", "POST", "PATCH", "DELETE"],
  "projects/[id]/github/checks/[runId]": ["POST", "DELETE"],
  "tasks/[id]/github-issue": ["POST"],
  "tasks/[id]/links": ["POST"],
  "tasks/[id]/links/[linkId]": ["DELETE"],
  // A project's people, and invitations.
  "projects/[id]/invitations": ["GET", "POST"],
  "projects/[id]/members": ["POST"],
  "projects/[id]/members/[memberId]": ["PATCH", "DELETE"],
  "projects/[id]/people": ["GET"],
  "project-invitations": ["GET"],
  "project-invitations/[invitationId]": ["PATCH"],
  // Direct chats, and pinning a message in a project's. For the rest of a project's chat the app has an API of its own (#746).
  "direct-chats/[userId]/comments": ["GET", "POST"],
  "direct-chats/[userId]/comments/[commentId]": ["PATCH", "DELETE"],
  "direct-chats/[userId]/chat-read": ["POST"],
  "chats/read": ["POST"],
  "projects/[id]/comments/[commentId]": ["PATCH"],
  // The bell's notifications.
  notifications: ["GET"],
  "notifications/read": ["POST"],
  // Weekly goals.
  goals: ["GET", "POST"],
  "goals/[id]": ["PATCH", "DELETE"],
  "goals/[id]/tasks": ["POST"],
  "goals/[id]/tasks/[taskId]": ["DELETE"],
  "goals/carry-forward": ["POST"],
  // Tree pages.
  "tree-pages": ["GET", "POST"],
  "tree-pages/[pageId]": ["PATCH", "DELETE"],
  "tree-pages/[pageId]/nodes": ["POST"],
  "tree-pages/[pageId]/nodes/[nodeId]": ["PATCH", "DELETE"],
  // The Trash.
  trash: ["GET", "PATCH", "DELETE"],
  // A new task's draft in the assistant's proposal. The rest of the assistant has an API of the app's own (#715).
  "agent/proposals/[id]/draft": ["PATCH"],
  // The account page: the calendar link, feedback, and logging out of the browsers that are signed in.
  "calendar-feed": ["GET", "POST", "DELETE"],
  feedback: ["POST"],
  "account/sessions": ["DELETE"],
} as const satisfies Record<string, readonly Method[]>;

export type AppRoute = keyof typeof APP_ROUTES;

type Deps = Omit<Parameters<typeof authorizeMobileRequest>[1], "scope"> & {
  /** Tells the person's own open pages that something changed, once the response is sent. */
  tellOwnPages: (userId: string) => void;
};

/**
 * Answers a request to a route on the list, where `handle` is the route's own handler. A browser's goes straight to it. One
 * with a token is the app's: it passes every check that /api/mobile makes (src/lib/mobile/access.ts), with the scope that
 * changes things for anything but reading, and the route then runs for that person. A method that isn't on the list stays
 * closed, as requireApiUser() answers a token it hears nothing else of.
 */
export async function answerWebsiteRequest(route: AppRoute, request: Request, handle: () => Promise<Response>, { tellOwnPages, ...check }: Deps): Promise<Response> {
  // Next.js answers HEAD with the route's GET.
  const method = request.method === "HEAD" ? "GET" : request.method;
  const open: readonly string[] = APP_ROUTES[route];
  if (!bringsToken(request.headers) || !open.includes(method)) return handle();

  const changes = method !== "GET";
  const access = await authorizeMobileRequest(request, { ...check, scope: changes ? "write" : "read" });
  if (!access.ok) return access.response;
  const response = await asAppCaller(access.caller, handle);
  response.headers.set("Cache-Control", "no-store");
  // None of the person's own pages shows it yet (#744), and the route tells nobody of what is theirs alone, as a goal is. An
  // import tells everyone once, when it ends, rather than with each page of it (tellWhenImportPauses).
  if (changes && response.ok && route !== "projects/[id]/github/import") tellOwnPages(access.caller.userId);
  return response;
}
