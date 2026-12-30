import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";
import { describeGithubArrival, orderGithubChoices, readGithubArrival, readGithubChoices, readGithubTrip, type GithubTrip } from "./github-connect-core";

test("a trip to GitHub survives its cookie, and nothing else passes for one (#487)", () => {
  const trip: GithubTrip = { step: "account", state: "s", codeVerifier: "v", projectId: "p1", userId: "u1", installed: false };
  assert.deepEqual(readGithubTrip(JSON.stringify(trip)), trip);
  assert.deepEqual(readGithubTrip(JSON.stringify({ ...trip, step: "install", installed: true })), { ...trip, step: "install", installed: true });
  assert.deepEqual(readGithubTrip(JSON.stringify({ ...trip, again: true })), { ...trip, again: true });
  assert.equal(readGithubTrip(undefined), null);
  assert.equal(readGithubTrip("not json"), null);
  assert.equal(readGithubTrip("null"), null);
  for (const broken of [{ step: "elsewhere" }, { state: "" }, { codeVerifier: 1 }, { projectId: undefined }, { userId: null }, { installed: "yes" }, { again: "yes" }]) {
    assert.equal(readGithubTrip(JSON.stringify({ ...trip, ...broken })), null, JSON.stringify(broken));
  }
});

test("the stored list gives back only repositories", () => {
  const choice = { id: "9001", name: "acme/plans", private: true, installationId: "501" };
  assert.deepEqual(readGithubChoices([choice, null, "acme/other", { ...choice, id: 9001 }, { ...choice, private: "yes" }, { ...choice, installationId: undefined }]), [choice]);
  assert.deepEqual(readGithubChoices({}), []);
  assert.deepEqual(readGithubChoices(null), []);
});

test("the picker starts with the project's repository, then the one with its name", () => {
  const choices = ["acme/Garden-Plans", "acme/atlas", "mona/garden_plans", "mona/website"].map((name) => ({ name }));
  const order = (current: string | null, projectName: string) => orderGithubChoices(choices, { current, projectName }).map(({ name }) => name);
  assert.deepEqual(order("Mona/Website", "Garden plans!"), ["mona/website", "acme/Garden-Plans", "mona/garden_plans", "acme/atlas"]);
  assert.deepEqual(order(null, "Atlas"), ["acme/atlas", "acme/Garden-Plans", "mona/garden_plans", "mona/website"]);
  // A name with nothing to compare, and one that only starts the same, change nothing.
  for (const name of ["", "🚀", "Garden"]) assert.deepEqual(order(null, name), choices.map((choice) => choice.name), name);
});

test("the address says how a trip ended only in words the app wrote", () => {
  assert.equal(readGithubArrival("choose"), "choose");
  assert.equal(readGithubArrival("cancelled"), "cancelled");
  for (const value of [undefined, "", "anything", "toString", ["choose"]]) assert.equal(readGithubArrival(value), null);
  assert.equal(describeGithubArrival("choose"), "");
  assert.equal(describeGithubArrival(null), "");
  assert.match(describeGithubArrival("requested"), /owners to approve/);
  assert.match(describeGithubArrival("unverified"), /confirm your email address/);
});

// ---- The way back goes through the site's service worker, public/sw.js -------------------------------------------------
//
// Here with a stand-in for what a browser gives it; tests/e2e/pwa.spec.ts tries it in one.

/** Opens `address` in a tab, with the answer to the request that navigation preload sent ahead. */
async function openTab(address: string, preloadResponse: Promise<Response | undefined>) {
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
    assert.deepEqual(await openTab(address, Promise.resolve(new Response("the answer"))), { text: "the answer", status: 200, sent: [] }, address);
    // Without navigation preload, the worker sends the only request.
    const alone = await openTab(address, Promise.resolve(undefined));
    assert.equal(alone.text, "asked again", address);
    assert.equal(alone.sent.length, 1, address);
  }
});

test("offline, whatever a tab opens says so and isn't sent again", async () => {
  for (const address of ADDRESSES) {
    const { text, status, sent } = await openTab(address, Promise.reject(new TypeError("Failed to fetch")));
    assert.match(text, /You're offline/, address);
    assert.deepEqual({ status, sent }, { status: 503, sent: [] }, address);
  }
});
