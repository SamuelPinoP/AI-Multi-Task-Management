import assert from "node:assert/strict";
import { test } from "node:test";
import { nodeConnectCrashWarning } from "./node-connect-crash.mjs";

test("warns on Windows with a Node 24 older than 24.16.0", () => {
  for (const version of ["24.15.0", "24.9.1", "24.0.0"]) {
    const warning = nodeConnectCrashWarning({ platform: "win32", version });
    assert.match(warning, new RegExp(`^Node ${version.replaceAll(".", "\\.")} crashes`));
    assert.match(warning, /Install Node 24\.16\.0 or later/);
  }
});

test("stays quiet from Node 24.16.0 on", () => {
  for (const version of ["24.16.0", "24.24.0", "24.100.0"]) {
    assert.equal(nodeConnectCrashWarning({ platform: "win32", version }), null);
  }
});

test("stays quiet off Windows, where the bug doesn't exist", () => {
  for (const platform of ["linux", "darwin"]) {
    assert.equal(nodeConnectCrashWarning({ platform, version: "24.15.0" }), null);
  }
});

test("leaves other Node majors to npm's engines check", () => {
  for (const version of ["22.12.0", "26.15.0"]) {
    assert.equal(nodeConnectCrashWarning({ platform: "win32", version }), null);
  }
});
