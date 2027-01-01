import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { hearsLive, liveAudienceWhere, liveNotifyUrl, liveSocketUrl, mergeLiveScopes, notifyGroups, realtimeSettings } from "./realtime-core";
import { NOTIFY_MAX_PEOPLE } from "./realtime-protocol";

const SECRET = "e2e-realtime-secret-not-a-real-secret-0123";

test("live updates are off until both settings are there and usable", () => {
  assert.equal(realtimeSettings({}), null);
  assert.equal(realtimeSettings({ REALTIME_URL: "https://realtime.example.workers.dev" }), null, "no secret");
  assert.equal(realtimeSettings({ REALTIME_SECRET: SECRET }), null, "no address");
  assert.equal(realtimeSettings({ REALTIME_URL: "https://realtime.example.workers.dev", REALTIME_SECRET: "too-short" }), null);
  for (const bad of ["realtime.example", "ftp://realtime.example", "wss://realtime.example", "https://user:pass@realtime.example", "https://realtime.example/?x=1", "  "]) {
    assert.equal(realtimeSettings({ REALTIME_URL: bad, REALTIME_SECRET: SECRET }), null, bad);
  }
  assert.deepEqual(realtimeSettings({ REALTIME_URL: " https://realtime.example.workers.dev/ ", REALTIME_SECRET: ` ${SECRET} ` }), {
    url: "https://realtime.example.workers.dev",
    secret: SECRET,
  });
  assert.deepEqual(realtimeSettings({ REALTIME_URL: "http://127.0.0.1:4102", REALTIME_SECRET: SECRET })?.url, "http://127.0.0.1:4102");
});

test("tabs connect over wss, or ws to a local stand-in, and the server notifies over https", () => {
  assert.equal(liveSocketUrl("https://realtime.example.workers.dev"), "wss://realtime.example.workers.dev/connect");
  assert.equal(liveSocketUrl("http://127.0.0.1:4102"), "ws://127.0.0.1:4102/connect");
  assert.equal(liveSocketUrl("https://example.com/live"), "wss://example.com/live/connect");
  assert.equal(liveNotifyUrl("https://realtime.example.workers.dev"), "https://realtime.example.workers.dev/notify");
});

test("a change reaches the people named and everyone in the projects named", () => {
  assert.equal(liveAudienceWhere({}), null);
  assert.equal(liveAudienceWhere({ userIds: [null, undefined, ""], projectIds: [] }), null);
  assert.deepEqual(liveAudienceWhere({ userIds: ["u1", "u1", null] }), { OR: [{ id: { in: ["u1"] } }] });
  assert.deepEqual(liveAudienceWhere({ userIds: ["u1"], projectIds: ["p1", null] }), {
    OR: [{ id: { in: ["u1"] } }, { projects: { some: { id: { in: ["p1"] } } } }, { projectMemberships: { some: { projectId: { in: ["p1"] } } } }],
  });
});

test("changes made together are told once", () => {
  assert.deepEqual(mergeLiveScopes([{ userIds: ["u1"], projectIds: ["p1"] }, { userIds: ["u1", "u2"] }, { projectIds: [null, "p2", "p1"] }]), {
    userIds: ["u1", "u2"],
    projectIds: ["p1", "p2"],
  });
  assert.deepEqual(mergeLiveScopes([]), { userIds: [], projectIds: [] });
});

test("a change that concerns only one person is sent only from their phone; bigger audiences are split", () => {
  assert.deepEqual(notifyGroups([]), []);
  assert.deepEqual(notifyGroups(["u1"]), [], "made on a page, which shows it already");
  assert.deepEqual(notifyGroups(["u1", "u1"]), []);
  assert.deepEqual(notifyGroups(["u1", "u1"], { fromPhone: true }), [["u1"]], "no page of theirs shows it yet");
  assert.deepEqual(notifyGroups([], { fromPhone: true }), []);
  assert.deepEqual(notifyGroups(["u1", "u2"]), [["u1", "u2"]]);
  assert.deepEqual(notifyGroups(["u1", "u2"], { fromPhone: true }), [["u1", "u2"]], "a shared project, as from a page");
  const many = Array.from({ length: NOTIFY_MAX_PEOPLE * 2 + 1 }, (_, index) => `u${index}`);
  assert.deepEqual(
    notifyGroups(many).map((group) => group.length),
    [NOTIFY_MAX_PEOPLE, NOTIFY_MAX_PEOPLE, 1],
  );
});

test("someone's tabs connect when they share a project with anyone, or have the Android app connected", () => {
  const withoutPhone = (projects: Parameters<typeof hearsLive>[1]["projects"]) => hearsLive("me", { projects, hasPhone: false });
  assert.equal(withoutPhone([]), false);
  assert.equal(withoutPhone([{ userId: "me", members: [] }]), false, "a project of their own");
  assert.equal(withoutPhone([{ userId: "me", members: [{ userId: "me" }, { userId: null }] }]), false, "a member row of their own, and an invitation");
  assert.equal(withoutPhone([{ userId: "me", members: [{ userId: "me" }, { userId: "you" }] }]), true);
  assert.equal(withoutPhone([{ userId: "owner", members: [{ userId: "me" }] }]), true, "someone else's project");
  assert.equal(hearsLive("me", { projects: [], hasPhone: true }), true, "nobody else, but a phone");
  assert.equal(hearsLive("me", { projects: [{ userId: "owner", members: [{ userId: "me" }] }], hasPhone: true }), true);
});

// Every API route that changes what a teammate can see sends a live hint (notifyLive, or the follow-ups of the
// shared write functions, which send one), unless it's listed here with the reason nobody else sees its change.
const NO_LIVE_HINTS: Record<string, string> = {
  "account/route.ts": "changes only the person's own account",
  "attachments/[id]/file/route.ts": "stands in for the bucket in development; the check-in that follows sends the hint",
  "goals/[id]/tasks/[taskId]/route.ts": "only unlinks a task from someone's own goal",
  "mobile/chats/[projectId]/uploads/route.ts": "only reserves uploads; the message that uses them sends the hint",
  "projects/[id]/attachments/uploads/route.ts": "only reserves an upload; the message that uses it sends the hint",
};
const SHARED_WRITES =
  /\b(?:prisma|tx)\.(?:task|taskComment|taskLabel|taskLink|taskDependency|event|project|projectMember|projectSection|projectPhoto|projectComment|projectInvitation|directChat|directMessage|note|label|attachment)\.(?:create|createMany|update|updateMany|upsert|delete|deleteMany)\(/;
/** An import of the shared write functions (not of their types only), whose follow-ups send the hint. */
const SHARED_WRITE_FUNCTIONS = /^import (?!type )[^;]*from "@\/lib\/(?:(?:task|event|note|section|project|project-chat)-writes|task-comments-server|attachments\/(?:api|server|mailbox))";/m;
/** The project chats' shared functions (src/lib/project-chat-writes.ts), which send the hint themselves. */
const CHAT_WRITES = ["chatMessageAdded", "editChatMessage", "deleteChatMessage"];
/** The handlers that the website and the Android app share for attached files (#748), which do too. */
const FILE_HANDLERS = ["attachedFile", "deletedFile", "changedRecording", "checkedIn"];
/** How many calls that send a hint are in the source. */
const hintCalls = (source: string, ...others: string[]) =>
  ["notifyLive", "runFollowUps", ...CHAT_WRITES, ...FILE_HANDLERS, ...others].reduce((count, name) => count + source.split(`${name}(`).length - 1, 0);

test("every API route that changes what teammates see sends a live hint", () => {
  const root = path.join(process.cwd(), "src/app/api");
  const missing: string[] = [];
  for (const file of readdirSync(root, { recursive: true, encoding: "utf8" })) {
    const route = file.replaceAll("\\", "/");
    if (!route.endsWith("route.ts") || route in NO_LIVE_HINTS) continue;
    const source = readFileSync(path.join(root, file), "utf8");
    const writes = SHARED_WRITES.test(source) || (SHARED_WRITE_FUNCTIONS.test(source) && /export (?:(?:async )?function|const) (?:POST|PATCH|PUT|DELETE)\b/.test(source));
    if (writes && hintCalls(source) === 0) missing.push(route);
  }
  assert.deepEqual(missing, [], "Call notifyLive after the change (or runFollowUps with the write's follow-up), or list the route in NO_LIVE_HINTS with the reason.");
  for (const route of Object.keys(NO_LIVE_HINTS)) assert.ok(existsSync(path.join(root, route)), `${route} no longer exists`);

  const [helpers, ...handlers] = readFileSync(path.join(process.cwd(), "src/lib/attachments/api.ts"), "utf8").split("export async function ");
  assert.match(helpers, /function tellDevices\([^}]*notifyLive\(/);
  const silent = handlers.filter((handler) => !handler.includes("tellDevices(")).map((handler) => handler.slice(0, handler.indexOf("(")));
  assert.deepEqual(silent, ["filesOnlyHere"], "which only reads");
});

test("every change of a project chat sends the hint itself, wherever it's made", () => {
  // Each function of the file, by its name, up to the next one.
  const source = readFileSync(path.join(process.cwd(), "src/lib/project-chat-writes.ts"), "utf8");
  const functions = new Map(source.split(/^(?:export )?(?:async )?function /m).map((text) => [text.slice(0, text.search(/\W/)), text]));
  for (const name of CHAT_WRITES) assert.ok(functions.get(name)?.includes("tellTabs("), name);
  assert.ok(functions.get("tellTabs")?.includes("notifyLive("));
  // And nothing else in the file changes a message, except the one that adds it in the caller's transaction.
  const writers = [...functions].filter(([, text]) => /\.projectComment\.(?:create|update|delete)/.test(text)).map(([name]) => name);
  assert.deepEqual(writers, ["addChatMessage", "editChatMessage", "deleteChatMessage"]);
});

test("every route of the Android app that sends a live hint says that the change came from a phone", () => {
  const root = path.join(process.cwd(), "src/app/api/mobile");
  const hints: string[] = [];
  const missing: string[] = [];
  for (const file of readdirSync(root, { recursive: true, encoding: "utf8" })) {
    if (!file.endsWith("route.ts")) continue;
    const source = readFileSync(path.join(root, file), "utf8");
    const calls = hintCalls(source, "appliedProposal");
    if (calls === 0) continue;
    hints.push(file.replaceAll("\\", "/"));
    if ((source.match(/\b(?:phone|fromPhone): /g) ?? []).length < calls) missing.push(file.replaceAll("\\", "/"));
  }
  assert.deepEqual(hints.sort(), [
    "agent/proposals/[id]/apply/route.ts",
    "attachments/[id]/route.ts",
    "attachments/device/route.ts",
    "attachments/route.ts",
    "chats/[projectId]/messages/[messageId]/route.ts",
    "chats/[projectId]/messages/route.ts",
    "sync/route.ts",
  ]);
  assert.deepEqual(missing, [], "Without it, a change that only the person sees never reaches their own open pages (#744).");
});
