import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";

// public/sw.js, the site's service worker, with a stand-in for what a browser gives it. tests/e2e/pwa.spec.ts tries it in one.

/** Opens `address` in a tab, with the answer to the request that navigation preload sent ahead. */
async function open(address: string, preloadResponse: Promise<Response | undefined>) {
  const listeners = new Map<string, (event: unknown) => void>();
  const sent: unknown[] = [];
  vm.runInNewContext(readFileSync(path.join(process.cwd(), "public", "sw.js"), "utf8"), {
    self: { location: new URL("https://app.example.test/sw.js"), addEventListener: (type: string, listener: (event: unknown) => void) => listeners.set(type, listener) },
    caches: { match: async () => undefined },
    fetch: async (request: unknown) => {
      sent.push(request);
      return new Response("asked again");
    },
    Response,
    URL,
  });

  const request = { method: "GET", mode: "navigate", headers: new Headers(), url: new URL(address, "https://app.example.test").href };
  const answers: Promise<Response>[] = [];
  listeners.get("fetch")?.({ request, preloadResponse, respondWith: (answer: Promise<Response>) => answers.push(answer), waitUntil: () => {} });
  // A browser takes only an answer that's promised right away.
  assert.equal(answers.length, 1, `${address} is left for the browser to send again`);
  const answer = await answers[0];
  return { text: await answer.text(), status: answer.status, sent };
}

const ADDRESSES = [
  "/tasks",
  "/api/github/callback?code=1&state=2",
  "/api/github/setup?setup_action=install",
  "/api/auth/google/callback?code=1&state=2",
  "/api/auth/verify-email?token=1",
  "/api/projects/p1/attachments/a1/download",
  "/uploads/project-chat/photo.png",
];

test("whatever a tab opens reaches the server once (#863)", async () => {
  for (const address of ADDRESSES) {
    assert.deepEqual(await open(address, Promise.resolve(new Response("the answer"))), { text: "the answer", status: 200, sent: [] }, address);
    // Without navigation preload, the worker sends the only request.
    const alone = await open(address, Promise.resolve(undefined));
    assert.equal(alone.text, "asked again", address);
    assert.equal(alone.sent.length, 1, address);
  }
});

test("offline, whatever a tab opens says so and isn't sent again", async () => {
  for (const address of ADDRESSES) {
    const { text, status, sent } = await open(address, Promise.reject(new TypeError("Failed to fetch")));
    assert.match(text, /You're offline/, address);
    assert.deepEqual({ status, sent }, { status: 503, sent: [] }, address);
  }
});
