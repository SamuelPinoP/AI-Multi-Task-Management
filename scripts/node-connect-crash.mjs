// Node 24.15.0 and older crash at random on Windows inside a TCP connect: their libuv (1.51) passes
// RtlGetVersion a version struct whose size it never set. When the leftover stack value is 284, 292
// or 300, Windows writes past the struct, over the stack cookie, and the process exits with 0xC0000409.
// In a full e2e run that kills about one Playwright worker a run (`worker process exited unexpectedly
// (code=3221226505, signal=null)`). Node 24.16.0 has libuv's fix (nodejs/node#62561); see #712.
export function nodeConnectCrashWarning({ platform = process.platform, version = process.versions.node } = {}) {
  if (platform !== "win32") return null;
  const [major, minor] = version.split(".").map(Number);
  if (major !== 24 || minor >= 16) return null;
  return (
    `Node ${version} crashes at random on Windows during a TCP connect, which kills Playwright workers ` +
    `(code=3221226505). Install Node 24.16.0 or later: https://github.com/SamuelPinoP/AI-Multi-Task-Management/issues/712`
  );
}
