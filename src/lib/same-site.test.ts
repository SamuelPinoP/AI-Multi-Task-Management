// Which requests come from this site's own pages, and where its redirects go.
import assert from "node:assert/strict";
import test from "node:test";
import { fromThisSite, urlOnThisSite } from "./same-site";

const request = (url: string, headers: Record<string, string> = {}) => new Request(url, { headers });

test("a redirect goes to the address the browser used, not the one next dev says it serves (#687)", () => {
  // next dev's request.url says localhost; the Android emulator opened the computer at 10.0.2.2.
  assert.equal(urlOnThisSite(request("http://localhost:3000/api/auth/login", { host: "10.0.2.2:3000" }), "/oauth/authorize?client_id=a").href, "http://10.0.2.2:3000/oauth/authorize?client_id=a");
  // Behind Vercel, its forwarded host and scheme.
  assert.equal(
    urlOnThisSite(request("http://internal/api/auth/guest", { host: "internal", "x-forwarded-host": "app.example", "x-forwarded-proto": "https" }), "/").href,
    "https://app.example/",
  );
  // A path is never taken as another site.
  assert.equal(urlOnThisSite(request("http://localhost:3000/api/auth/login", { host: "localhost:3000" }), "/tasks").href, "http://localhost:3000/tasks");
});

test("only this site's own pages count as this site", () => {
  assert.equal(fromThisSite(request("http://app.example/x", { "sec-fetch-site": "same-origin" })), true);
  assert.equal(fromThisSite(request("http://app.example/x", { "sec-fetch-site": "cross-site" })), false);
  assert.equal(fromThisSite(request("http://app.example/x", { host: "app.example", origin: "http://app.example" })), true);
  assert.equal(fromThisSite(request("http://app.example/x", { host: "app.example", origin: "http://evil.example" })), false);
});
