/*
 * Offline reading (SMART-10) of what pages bring themselves (#777). The service worker saves a page when it's loaded as a
 * document, and the API's answers as they pass. A switch between tabs is neither, so the page hands the worker what it
 * brought, to save as the answer of the API address that gives the same. The page saved before then shows that when it's
 * read offline: whichever is newer, by the server's clock. None of this asks the server for anything.
 */

/** Where public/sw.js saves the API's answers. */
const API_CACHE = "ai-multi-user-api";

type Copy = { address: string; answer: object; loadedAt: string };

/** What's waiting for the worker, by address: the newest of each. The first page someone opens is there before the worker is. */
const waiting = new Map<string, Copy>();
/** What was looked at before: a tab that opens from memory brings the same again. */
const kept = new WeakSet<object>();

async function handOver() {
  const { active } = await navigator.serviceWorker.ready;
  if (waiting.size) active?.postMessage({ type: "save-answers", answers: [...waiting.values()] });
  waiting.clear();
}

/** Saves nothing that's still waiting: someone is logging out. */
export function dropWaitingCopies() {
  waiting.clear();
}

/**
 * Has the worker save `answer`, which the server read at `loadedAt`, as what the API answers at `address`. When the copy
 * saved there is newer, the page is a saved one itself, and this returns that copy for it to show; otherwise null.
 */
export async function keepForOffline<Answer extends object | null>(address: string, answer: Answer, loadedAt: string): Promise<Answer | null> {
  if (!answer || kept.has(answer) || typeof caches === "undefined" || !("serviceWorker" in navigator)) return null;
  kept.add(answer);
  try {
    const saved = await caches.match(address, { cacheName: API_CACHE });
    if (saved && Date.parse(saved.headers.get("date") ?? "") > Date.parse(loadedAt)) return (await saved.json()) as Answer;
  } catch {
    // Storage blocked (private mode, permissions): nothing is saved there either.
    return null;
  }
  if (!waiting.size) void handOver();
  waiting.set(address, { address, answer, loadedAt });
  return null;
}
