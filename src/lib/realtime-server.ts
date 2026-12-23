import "server-only";

// Live updates (#496), wired to Prisma and Next.js: the tickets tabs connect with, and the signed calls that
// tell the Worker (realtime/) whose open tabs a change concerns. The rules are in realtime-core.ts and the
// contract with the Worker in realtime-protocol.ts. The same people's Android phones hear of a change too (#689,
// src/lib/mobile/push-server.ts).
import { headers } from "next/headers";
import { after } from "next/server";
import { LIVE_TAB_HEADER, type LiveTicket } from "@/lib/live-updates-core";
import { notifyPhones, phonePushEnabled } from "@/lib/mobile/push-server";
import { prisma } from "@/lib/prisma";
import { liveAudienceWhere, liveNotifyUrl, liveSocketUrl, notifyGroups, realtimeSettings, type LiveScope } from "@/lib/realtime-core";
import { createLiveToken, NOTIFY_SIGNATURE_HEADER, readHint, signNotify, type LiveHint } from "@/lib/realtime-protocol";

/** How long a notify call may take before it's given up; it runs after the response, so nobody waits for it. */
const NOTIFY_TIMEOUT_MS = 5_000;

/** A ticket to `userId`'s channel, or null while live updates are off. */
export async function liveTicketFor(userId: string): Promise<LiveTicket | null> {
  const settings = realtimeSettings(process.env);
  if (!settings) return null;
  const { token, expiresAt } = await createLiveToken(settings.secret, userId, Date.now());
  return { url: liveSocketUrl(settings.url), token, expiresAt };
}

/** The tab that sent this request (`x-live-tab`), which already shows its change. */
async function requestTab() {
  try {
    return (await headers()).get(LIVE_TAB_HEADER) ?? undefined;
  } catch {
    // Outside a request, as in a script.
    return undefined;
  }
}

async function send(people: string[], hint: LiveHint, fromPhone: boolean) {
  const settings = realtimeSettings(process.env);
  if (!settings) return;
  await Promise.all(
    notifyGroups(people, { fromPhone }).map(async (to) => {
      const body = JSON.stringify({ to, hint });
      try {
        const response = await fetch(liveNotifyUrl(settings.url), {
          method: "POST",
          headers: { "Content-Type": "application/json", [NOTIFY_SIGNATURE_HEADER]: await signNotify(settings.secret, body, Date.now()) },
          body,
          signal: AbortSignal.timeout(NOTIFY_TIMEOUT_MS),
        });
        if (!response.ok) console.error("live_notify_failed", { status: response.status });
      } catch (error) {
        console.error("live_notify_failed", { error: error instanceof Error ? error.name : "UnknownError" });
      }
    }),
  );
}

/**
 * Call after saving a change: once the response is sent, it tells the open tabs of everyone `scope` reaches (the
 * people named, and the owner and members of the projects named, as they are then), except the tab that made it,
 * so they refetch what they show. A "change" also tells their Android phones to sync (#689), except the one that
 * made it (`phone`, its connection), so name the person whose item changed even when nobody else sees it. Tabs
 * hear nothing while live updates are off, phones nothing while push messages are off. For route handlers and
 * server actions.
 *
 * A change that concerns one person only reaches their tabs when they made it on their phone (#744): one it synced
 * (`phone`), or one that AI Multi made for them there and the phone has yet to sync itself (`fromPhone`).
 *
 * A change the request only set off, as a sync with GitHub does (#283), isn't on the tab that sent it either:
 * `everyTab` tells that one too. `phones: false` is for a change phones don't show, and "that keep files" for news of
 * where attached files are (#748), which only the phones that keep them need.
 */
export function notifyLive(
  scope: LiveScope,
  kind: LiveHint["kind"] = "change",
  details: Pick<LiveHint, "projectId" | "users"> = {},
  {
    phone,
    fromPhone = phone !== undefined,
    everyTab = false,
    phones: tellPhones = true,
  }: { phone?: string; fromPhone?: boolean; everyTab?: boolean; phones?: boolean | "that keep files" } = {},
) {
  const tabs = realtimeSettings(process.env) !== null;
  // Phones sync what pages show, not chats.
  const phones = tellPhones && kind === "change" && phonePushEnabled();
  if (!tabs && !phones) return;
  after(async () => {
    try {
      const where = liveAudienceWhere(scope);
      if (!where) return;
      const people = (await prisma.user.findMany({ where, select: { id: true } })).map(({ id }) => id);
      if (tabs) {
        const hint = readHint({ kind, ...details, from: everyTab ? undefined : await requestTab() }) ?? readHint({ kind, ...details });
        if (hint) await send(people, hint, fromPhone);
      }
      if (phones) await notifyPhones(people, { except: phone, thatKeepFiles: tellPhones === "that keep files" });
    } catch (error) {
      console.error("live_notify_failed", { error: error instanceof Error ? error.name : "UnknownError" });
    }
  });
}

/** The people a change concerns, found before the change removes the link to them (deleting a project). */
export async function liveAudience(scope: LiveScope) {
  if (!realtimeSettings(process.env) && !phonePushEnabled()) return [];
  const where = liveAudienceWhere(scope);
  if (!where) return [];
  const people = await prisma.user.findMany({ where, select: { id: true } });
  return people.map(({ id }) => id);
}
