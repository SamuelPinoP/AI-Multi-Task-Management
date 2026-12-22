import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import dotenv from "dotenv";
import { githubAppSettings } from "../../src/lib/github-app.ts";
import { githubAppCreator, githubAppManifest } from "./create.mjs";

test("the manifest asks for what connecting a repository needs, with the webhook off (#487)", () => {
  const manifest = githubAppManifest();
  assert.deepEqual(manifest.default_permissions, { metadata: "read", issues: "write", pull_requests: "read", actions: "read" });
  assert.equal(manifest.hook_attributes.active, false);
  assert.deepEqual(manifest.default_events, []);
  // GitHub comes back to routes that exist.
  for (const address of [...manifest.callback_urls, manifest.setup_url]) {
    assert.ok(address.startsWith(`${manifest.url}/api/github/`), address);
    assert.ok(existsSync(path.join(process.cwd(), "src/app", new URL(address).pathname, "route.ts")), address);
  }
});

test("another site gets its own addresses", () => {
  const manifest = githubAppManifest("http://localhost:3000/");
  assert.equal(manifest.url, "http://localhost:3000");
  assert.deepEqual(manifest.callback_urls, ["http://localhost:3000/api/github/callback"]);
  assert.equal(manifest.setup_url, "http://localhost:3000/api/github/setup");
  // GitHub refuses a webhook on localhost, even one that's off.
  assert.match(manifest.hook_attributes.url, /^https:/);
});

test("the settings GitHub answers with go to the file, ready for the app, and nowhere else", async (t) => {
  const folder = mkdtempSync(path.join(tmpdir(), "github-app-"));
  const envFile = path.join(folder, ".env.github-app");
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const pem = privateKey.export({ type: "pkcs1", format: "pem" }).toString();
  const app = { id: 4242, slug: "ai-multi", client_id: "Iv23test", client_secret: "client-secret-value", webhook_secret: null, pem, html_url: "https://github.com/apps/ai-multi" };
  const asked = [];
  let status = 201;
  const created = [];
  const server = githubAppCreator({
    manifest: githubAppManifest(),
    envFile,
    onCreated: (address) => created.push(address),
    fetch: async (url, init) => {
      asked.push(`${init.method} ${url}`);
      return Response.json(status === 201 ? app : { message: "Not Found" }, { status });
    },
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    server.close();
    server.closeAllConnections();
    rmSync(folder, { recursive: true });
  });
  const site = `http://127.0.0.1:${server.address().port}`;

  const start = await (await fetch(site)).text();
  const state = /action="https:\/\/github\.com\/settings\/apps\/new\?state=([\w-]+)"/.exec(start)[1];
  const manifest = JSON.parse(/name="manifest" value="([^"]*)"/.exec(start)[1].replaceAll("&quot;", '"').replaceAll("&lt;", "<").replaceAll("&amp;", "&"));
  assert.equal(manifest.name, "AI Multi");
  assert.equal(manifest.redirect_url, `http://localhost:${server.address().port}/created`);

  // An answer to another try is refused, and GitHub isn't asked.
  assert.equal((await fetch(`${site}/created?code=abc&state=someone-elses`)).status, 400);
  assert.deepEqual(asked, []);
  // GitHub having a bad moment writes nothing, and the same page works again.
  status = 500;
  assert.equal((await fetch(`${site}/created?code=abc&state=${state}`)).status, 502);
  assert.equal(existsSync(envFile), false);
  status = 201;
  const done = await fetch(`${site}/created?code=abc&state=${state}`);
  assert.equal(done.status, 200);
  assert.equal(asked.at(-1), "POST https://api.github.com/app-manifests/abc/conversions");
  assert.deepEqual(created, ["https://github.com/apps/ai-multi"]);
  const page = await done.text();
  assert.doesNotMatch(page, /client-secret-value|PRIVATE KEY/);

  const env = dotenv.parse(readFileSync(envFile));
  assert.deepEqual(githubAppSettings(env), {
    appId: "4242",
    slug: "ai-multi",
    clientId: "Iv23test",
    clientSecret: "client-secret-value",
    privateKey: pem.trim(),
    apiUrl: "https://api.github.com",
    webUrl: "https://github.com",
  });
  if (process.platform !== "win32") assert.equal(statSync(envFile).mode & 0o777, 0o600);

  // A file that's already there stays: it could hold another app's only key.
  writeFileSync(envFile, "KEEP=me\n");
  assert.equal((await fetch(`${site}/created?code=abc&state=${state}`)).status, 502);
  assert.equal(readFileSync(envFile, "utf8"), "KEEP=me\n");
});
