// When an open chat checks for new messages (#287), and the version each check sends.
// Kept free of browser globals and server imports: the chat's client code and the
// API routes share it, and it's unit tested with plain Node.

/**
 * The waits before an open chat's checks for new messages. Each check that finds
 * nothing new moves on to the next wait, and the last one repeats: 7, 7, 15, 15,
 * then 30 seconds. A quiet chat left open for an hour checks about 120 times
 * instead of 514 at a steady 7 seconds; each check is a call to a Vercel function.
 */
export const CHAT_CHECK_WAITS_MS = [7_000, 7_000, 15_000, 15_000, 30_000] as const;

/** The wait before the next check, after this many checks in a row found nothing new. */
export function chatCheckWait(quietChecks: number) {
  const last = CHAT_CHECK_WAITS_MS.length - 1;
  const step = Number.isFinite(quietChecks) ? Math.min(Math.max(Math.floor(quietChecks), 0), last) : 0;
  return CHAT_CHECK_WAITS_MS[step];
}

/** What a check found: something new, nothing new, or nothing because it didn't look (a hidden or idle page, a message being sent). */
export type ChatCheckResult = "new" | "quiet" | "skipped";

export type ChatCheckTimers = {
  now: () => number;
  setTimeout: (callback: () => void, ms: number) => unknown;
  clearTimeout: (handle: unknown) => void;
};

/**
 * Runs an open chat's checks on that schedule. The first comes the shortest wait
 * after `start()`, and each later one `chatCheckWait()` after the one before.
 * A check that throws counts as finding nothing new; one that skips leaves the
 * wait as it was. `activity()` (a new message, sending, typing) brings the next
 * check within the shortest wait again, without putting off one that's already
 * due sooner, so typing never delays it. `checkNow()` (coming back to the page)
 * checks at once. Only one check runs at a time.
 *
 * `setLive(true)`, while the browser's live-updates socket is connected (#496),
 * checks once and then stops the timed checks: the socket's hints call
 * `checkNow()` instead, so a quiet open chat makes no requests. `setLive(false)`
 * goes back to checking, starting with the shortest wait.
 */
export function createChatChecks(check: () => Promise<ChatCheckResult>, timers: ChatCheckTimers) {
  let running = false;
  let checking = false;
  let live = false;
  let quietChecks = 0;
  let timer: unknown = null;
  let dueAt = Number.POSITIVE_INFINITY;

  function cancel() {
    if (timer !== null) timers.clearTimeout(timer);
    timer = null;
    dueAt = Number.POSITIVE_INFINITY;
  }

  function schedule(wait: number) {
    cancel();
    if (live) return;
    dueAt = timers.now() + wait;
    timer = timers.setTimeout(() => {
      timer = null;
      dueAt = Number.POSITIVE_INFINITY;
      void run();
    }, wait);
  }

  async function run() {
    if (!running || checking) return;
    checking = true;
    let result: ChatCheckResult;
    try {
      result = await check();
    } catch {
      result = "quiet";
    }
    checking = false;
    if (!running) return;
    if (result === "new") quietChecks = 0;
    else if (result === "quiet") quietChecks += 1;
    schedule(chatCheckWait(quietChecks));
  }

  return {
    start() {
      running = true;
      quietChecks = 0;
      schedule(chatCheckWait(0));
    },
    stop() {
      running = false;
      cancel();
    },
    activity() {
      quietChecks = 0;
      // A check under way schedules the next one when it ends, counting from here.
      if (!running || checking || live) return;
      const soonest = chatCheckWait(0);
      if (dueAt - timers.now() > soonest) schedule(soonest);
    },
    checkNow() {
      if (!running || checking) return;
      cancel();
      void run();
    },
    setLive(on: boolean) {
      if (live === on) return;
      live = on;
      if (!running) return;
      if (on) {
        // Messages sent while the socket connected came with no hint: one check catches up.
        cancel();
        if (!checking) void run();
        return;
      }
      quietChecks = 0;
      if (!checking) schedule(chatCheckWait(0));
    },
  };
}

/** A message, as far as a chat's version goes. */
export type ChatMessageStamp = { id: string; updatedAt: string; pinned: boolean };

/**
 * A chat's version: how many messages it has, when the latest one changed, and
 * how many are pinned. A check that sends the version it has gets a short
 * "no change" answer while the chat's still matches, instead of every message.
 */
export function chatVersion(count: number, lastChangeMs: number, pinned: number) {
  return `${count}:${lastChangeMs}:${pinned}`;
}

/**
 * The version of the messages a chat shows, worked out as the API does, so the
 * first check after the chat opens, or after the reader's own send, edit or pin,
 * needn't download every message again.
 */
export function chatVersionOf(messages: readonly ChatMessageStamp[]) {
  let lastChange = 0;
  let pinned = 0;
  for (const message of messages) {
    lastChange = Math.max(lastChange, Date.parse(message.updatedAt) || 0);
    if (message.pinned) pinned += 1;
  }
  return chatVersion(messages.length, lastChange, pinned);
}

/** True when two lists hold the same messages in the same state (no edits, pins or deletes between them), in any order. */
export function sameChatMessages(a: readonly ChatMessageStamp[], b: readonly ChatMessageStamp[]) {
  if (a.length !== b.length) return false;
  const stamps = new Map(a.map((message) => [message.id, `${message.updatedAt}|${message.pinned}`]));
  return b.every((message) => stamps.get(message.id) === `${message.updatedAt}|${message.pinned}`);
}
