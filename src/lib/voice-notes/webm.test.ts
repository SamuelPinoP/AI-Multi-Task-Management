import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { cutWebm, finishWebm } from "./webm";

// Files like the ones browsers write while they record, made of the elements in https://www.matroska.org/technical/elements.html.

type Bytes = Uint8Array<ArrayBuffer>;
const bytesOf = (...parts: (number | readonly number[] | Uint8Array)[]): Bytes => Uint8Array.from(parts.flatMap((part) => (typeof part === "number" ? [part] : [...part])));

/** An element whose size takes 4 bytes. Without `known`, it's one that was still being written. */
function element(id: readonly number[], content: Uint8Array, known = true) {
  const { length } = content;
  return bytesOf(id, known ? [0x10 | (length >>> 24), (length >>> 16) & 255, (length >>> 8) & 255, length & 255] : [0x01, 255, 255, 255, 255, 255, 255, 255], content);
}

const EBML = [0x1a, 0x45, 0xdf, 0xa3];
const SEGMENT = [0x18, 0x53, 0x80, 0x67];
const INFO = [0x15, 0x49, 0xa9, 0x66];
const TIMESTAMP_SCALE = [0x2a, 0xd7, 0xb1];
const DURATION = [0x44, 0x89];
const TRACKS = [0x16, 0x54, 0xae, 0x6b];
const CLUSTER = [0x1f, 0x43, 0xb6, 0x75];
const TIMESTAMP = [0xe7];
const SIMPLE_BLOCK = [0xa3];
const BLOCK_GROUP = [0xa0];
const BLOCK = [0xa1];
const VOID = [0xec];
const CUES = [0x1c, 0x53, 0xbb, 0x6b];

/** 20 ms of Opus: the first byte says so (RFC 6716). */
const packet = (...sound: number[]) => bytesOf(0x78, sound);
const block = (after: number, sound: Uint8Array) => bytesOf(0x81, (after >> 8) & 255, after & 255, 0x80, sound);
const cluster = (time: number, blocks: Uint8Array[], known = false) => element(CLUSTER, bytesOf(element(TIMESTAMP, bytesOf((time >>> 16) & 255, (time >>> 8) & 255, time & 255)), ...blocks), known);
const tracks = (codec = "A_OPUS") => element(TRACKS, new TextEncoder().encode(codec));

function recorded(...clusters: Uint8Array[]) {
  const info = element(INFO, element(TIMESTAMP_SCALE, bytesOf(0x0f, 0x42, 0x40)));
  return bytesOf(element(EBML, bytesOf(1, 2, 3)), element(SEGMENT, bytesOf(info, tracks(), ...clusters), false));
}

/** Where `id` is in the file, each time. */
function placesOf(bytes: Uint8Array, id: readonly number[]) {
  const places: number[] = [];
  for (let at = 0; at <= bytes.length - id.length; at += 1) if (id.every((byte, index) => bytes[at + index] === byte)) places.push(at);
  return places;
}

/** The numbers after each `before` in the file, 4 bytes each. */
function numbersAfter(bytes: Uint8Array, before: readonly number[]) {
  const view = new DataView(bytes.buffer, bytes.byteOffset);
  return placesOf(bytes, before).map((at) => view.getUint32(at + before.length));
}

const spoken = [
  cluster(5_000, [element(SIMPLE_BLOCK, block(0, packet(1, 2))), element(SIMPLE_BLOCK, block(20, packet(3)))]),
  cluster(5_040, [element(SIMPLE_BLOCK, block(0, packet(4, 5, 6))), element(BLOCK_GROUP, element(BLOCK, block(20, packet(7))))]),
];

test("a finished recording says how long it is and where its parts are, with the same sound in it", () => {
  const finished = finishWebm(recorded(...spoken))!;
  assert.equal(finished.seconds, 0.08);
  const { bytes } = finished;

  // Its length, in its own clock's milliseconds.
  const [durationAt] = placesOf(bytes, DURATION);
  assert.equal(new DataView(bytes.buffer).getFloat64(durationAt + 3), 80);
  // The clusters count from 0, whatever the browser's clock said, and the index has the place of each.
  assert.deepEqual(numbersAfter(bytes, [...TIMESTAMP, 0x84]), [0, 40]);
  const clusters = placesOf(bytes, CLUSTER);
  // Places count from after the segment's size, whose first byte says how many it takes.
  const sizeAt = placesOf(bytes, SEGMENT)[0] + SEGMENT.length;
  const inside = sizeAt + Math.clz32(bytes[sizeAt]) - 23;
  assert.deepEqual(numbersAfter(bytes, [0xf1, 0x84]).map((place) => inside + place), clusters);
  assert.deepEqual(numbersAfter(bytes, [0xb3, 0x84]), [0, 40]);
  // The first thing in it says where the rest is.
  assert.deepEqual(
    numbersAfter(bytes, [0x53, 0xac, 0x84]).map((place) => inside + place),
    [placesOf(bytes, INFO)[1], placesOf(bytes, TRACKS)[1], placesOf(bytes, CUES)[1]],
  );
  // Every block as it was.
  for (const sound of [packet(1, 2), packet(3), packet(4, 5, 6), packet(7)]) assert.equal(placesOf(bytes, [...sound]).length, 1);

  assert.deepEqual(finishWebm(bytes), finished, "finished again, it's the same");
});

test("what was cut off, or doesn't belong to the sound, is left out", () => {
  const whole = recorded(...spoken);
  const finished = finishWebm(whole)!;
  // The recorder's last piece ends in the middle of a block.
  const cut = finishWebm(bytesOf(whole, element(SIMPLE_BLOCK, block(40, packet(8, 9))).subarray(0, 8)))!;
  assert.deepEqual(cut, finished);
  // Padding, and a cluster without sound.
  assert.deepEqual(finishWebm(recorded(element(VOID, new Uint8Array(50)), spoken[0], cluster(5_030, []), spoken[1])), finished);
  // A cluster that says how long it is.
  assert.deepEqual(finishWebm(recorded(cluster(5_000, [element(SIMPLE_BLOCK, block(0, packet(1, 2))), element(SIMPLE_BLOCK, block(20, packet(3)))], true), spoken[1])), finished);
});

test("the last block says how long it is", () => {
  const secondsOf = (sound: Bytes) => finishWebm(recorded(cluster(0, [element(SIMPLE_BLOCK, block(0, sound))])))!.seconds;
  // 60 ms of SILK, 10 ms of both, 2.5 ms of CELT, two frames of 20 ms, and five of them.
  assert.deepEqual([bytesOf(3 << 3), bytesOf(12 << 3), bytesOf(16 << 3), bytesOf((15 << 3) | 1), bytesOf((15 << 3) | 3, 5)].map(secondsOf), [0.06, 0.01, 0.0025, 0.04, 0.1]);
});

test("a file without sound, or that isn't WebM, can't be finished", () => {
  for (const bytes of [new Uint8Array(), bytesOf(0), recorded(), recorded(cluster(0, [])), new TextEncoder().encode("\u0000\u0000\u0000\u0018ftypmp42 and the rest of it"), recorded(...spoken).subarray(0, 30)]) {
    assert.equal(finishWebm(bytes as Bytes), null);
  }
});

test("what Chromium's own recorder wrote", () => {
  const file = new Uint8Array(readFileSync(path.join(process.cwd(), "tests", "fixtures", "sample-recording.webm")));
  const finished = finishWebm(file)!;
  assert.equal(finished.seconds.toFixed(2), "1.38");
  assert.deepEqual(finishWebm(finished.bytes), finished);
});

test("an index takes no more than 32 bytes for each second", () => {
  const second = (index: number) => cluster(index * 1_000, [element(SIMPLE_BLOCK, block(0, packet(index & 255)))]);
  const [short, long] = [1, 5_001].map((seconds) => {
    const before = recorded(...Array.from({ length: seconds }, (_, index) => second(index)));
    return { before: before.length, after: finishWebm(before)!.bytes.length };
  });
  const grown = (long.after - long.before - (short.after - short.before)) / 5_000;
  assert.ok(grown <= 32, `${grown} bytes for each`);
});

test("a long recording is cut into files of their own, with all of its sound in them", () => {
  const second = (index: number) => cluster(5_000 + index * 1_000, [element(SIMPLE_BLOCK, block(0, packet(index))), element(SIMPLE_BLOCK, block(980, packet(index, 1)))]);
  const long = recorded(...Array.from({ length: 7 }, (_, index) => second(index)));
  const pieces = cutWebm(long, 3)!;
  assert.deepEqual(pieces.map(({ startsAt }) => startsAt), [0, 3, 6]);
  // Each is a recording like any other, from 0 on.
  assert.deepEqual(pieces.map(({ bytes }) => finishWebm(bytes)!.seconds), [3, 3, 1]);
  assert.deepEqual(pieces.map(({ bytes }) => numbersAfter(bytes, [...TIMESTAMP, 0x84])), [[0, 1_000, 2_000], [0, 1_000, 2_000], [0]]);
  // Every second's sound is in one of them.
  const holders = Array.from({ length: 7 }, (_, index) => pieces.flatMap(({ bytes }, piece) => placesOf(bytes, [...packet(index, 1)]).map(() => piece)));
  assert.deepEqual(holders, [[0], [0], [0], [1], [1], [1], [2]]);

  assert.deepEqual(cutWebm(long, 60), [{ bytes: finishWebm(long)!.bytes, startsAt: 0 }]);
  assert.equal(cutWebm(new TextEncoder().encode("not a recording"), 60), null);
});
