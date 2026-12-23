import assert from "node:assert/strict";
import test from "node:test";
import { bytesResponse, parseByteRange } from "./http-range";

test("sends the whole body without a usable Range header", () => {
  assert.equal(parseByteRange(null, 100), null);
  assert.equal(parseByteRange("", 100), null);
  assert.equal(parseByteRange("items=0-1", 100), null);
  assert.equal(parseByteRange("bytes=0-1,5-6", 100), null);
  assert.equal(parseByteRange("bytes=-", 100), null);
});

test("parses closed, open and suffix ranges", () => {
  assert.deepEqual(parseByteRange("bytes=0-9", 100), { start: 0, end: 9 });
  assert.deepEqual(parseByteRange("bytes=90-", 100), { start: 90, end: 99 });
  assert.deepEqual(parseByteRange("bytes=-10", 100), { start: 90, end: 99 });
  assert.deepEqual(parseByteRange("bytes=-500", 100), { start: 0, end: 99 });
});

test("clamps the end to the body size", () => {
  assert.deepEqual(parseByteRange("bytes=50-1000", 100), { start: 50, end: 99 });
});

test("reports unsatisfiable ranges", () => {
  assert.equal(parseByteRange("bytes=100-", 100), "unsatisfiable");
  assert.equal(parseByteRange("bytes=20-10", 100), "unsatisfiable");
  assert.equal(parseByteRange("bytes=-0", 100), "unsatisfiable");
  assert.equal(parseByteRange("bytes=0-", 0), "unsatisfiable");
});

test("answers with the whole file, the part asked for, or 416", async () => {
  const file = new TextEncoder().encode("0123456789");
  const get = async (range?: string) => {
    const response = bytesResponse(new Request("http://localhost/file", { headers: range ? { range } : {} }), file, { "Content-Type": "video/mp4" });
    const { headers } = response;
    return [response.status, await response.text(), headers.get("content-length"), headers.get("content-range"), headers.get("accept-ranges"), headers.get("content-type")];
  };
  assert.deepEqual(await get(), [200, "0123456789", "10", null, "bytes", "video/mp4"]);
  assert.deepEqual(await get("bytes=2-4"), [206, "234", "3", "bytes 2-4/10", "bytes", "video/mp4"]);
  assert.deepEqual(await get("bytes=-1"), [206, "9", "1", "bytes 9-9/10", "bytes", "video/mp4"]);
  assert.deepEqual(await get("bytes=10-"), [416, "", null, "bytes */10", "bytes", "video/mp4"]);
});
