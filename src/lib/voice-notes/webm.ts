// Finishes a recording (#784). A browser writes its WebM file while it records, so the file doesn't say how long it is or
// where its parts are, and players differ in what they can do with that: moving through one of Firefox's does nothing in
// Firefox and ends in an error in Chrome, and Android's player needs both to move through any. This writes the same sound
// again, with its length and an index. https://www.matroska.org/technical/elements.html has every element.
//
// Kept free of browser globals so it can be unit tested with plain Node.

const EBML = 0x1a45dfa3;
const SEGMENT = 0x18538067;
const SEEK_HEAD = 0x114d9b74;
const SEEK = 0x4dbb;
const SEEK_ID = 0x53ab;
const SEEK_POSITION = 0x53ac;
const INFO = 0x1549a966;
const TIMESTAMP_SCALE = 0x2ad7b1;
const DURATION = 0x4489;
const MUXING_APP = 0x4d80;
const WRITING_APP = 0x5741;
const TRACKS = 0x1654ae6b;
const CUES = 0x1c53bb6b;
const CUE_POINT = 0xbb;
const CUE_TIME = 0xb3;
const CUE_TRACK_POSITIONS = 0xb7;
const CUE_TRACK = 0xf7;
const CUE_CLUSTER_POSITION = 0xf1;
const CLUSTER = 0x1f43b675;
const TIMESTAMP = 0xe7;
const SIMPLE_BLOCK = 0xa3;
const BLOCK_GROUP = 0xa0;
const BLOCK = 0xa1;

const SECOND_NS = 1_000_000_000;
const MILLISECOND_NS = 1_000_000;
const WRITTEN_BY = new TextEncoder().encode("AI Multi");

type Bytes = Uint8Array<ArrayBuffer>;
/** Where an element's content is. An `endless` one was still being written when the browser said how long it is. */
type Element = { id: number; from: number; to: number; endless: boolean };
/** A few hundredths of a second of sound: its time on the file's clock, its element as it was written, and the sound itself. */
type Block = { time: number; track: number; written: Bytes; sound: Bytes };
/** About a second of sound, which players jump to. */
type Cluster = { time: number; blocks: Block[] };
/** What a file is made of. `scale` is how many nanoseconds its clock counts at a time. */
type Parts = { header: Bytes; tracks: Bytes; scale: number; clusters: Cluster[] };

// ---------------------------------------------------------------------------
// Reading what the browser wrote

/** How many bytes a number takes, from its first one: the zeros it starts with say so. */
const widthOf = (first = 0) => Math.clz32(first) - 23;

function wholeNumber(bytes: Bytes, from: number, to: number, start = 0) {
  let value = start;
  for (let index = from; index < to; index += 1) value = value * 256 + bytes[index];
  return value;
}

/** A number that says its own width, and where it ends. */
function sizedNumber(bytes: Bytes, at: number) {
  const width = widthOf(bytes[at]);
  return { width, end: at + width, value: wholeNumber(bytes, at + 1, at + width, bytes[at] & (0xff >> width)) };
}

/** The element that starts at `at`, or null when nothing readable does. */
function elementAt(bytes: Bytes, at: number): Element | null {
  const sizeAt = at + widthOf(bytes[at]);
  const { width, end: from, value: size } = sizedNumber(bytes, sizeAt);
  if (sizeAt - at > 4 || width > 8 || from > bytes.length) return null;
  // All ones: it wasn't known yet.
  const endless = size === 2 ** (7 * width) - 1;
  return { id: wholeNumber(bytes, at, sizeAt), from, to: endless ? bytes.length : from + size, endless };
}

function childOf(bytes: Bytes, parent: Element, id: number): Element | null {
  let child = elementAt(bytes, parent.from);
  while (child && child.id !== id) child = child.to < parent.to ? elementAt(bytes, child.to) : null;
  return child;
}

/** The file's parts, or null when it isn't a WebM file with sound. What was cut off at its end is left out. */
function read(bytes: Bytes): Parts | null {
  let header: Bytes | null = null;
  let tracks: Bytes | null = null;
  let scale = MILLISECOND_NS;
  const clusters: Cluster[] = [];

  let at = 0;
  for (let element = elementAt(bytes, at); element; element = elementAt(bytes, at)) {
    const { id, from, to } = element;
    if (id === SEGMENT || id === CLUSTER) {
      // What's inside comes next. A cluster lasts until the next one, whether or not it says how long it is.
      if (id === CLUSTER) clusters.push({ time: 0, blocks: [] });
      at = from;
      continue;
    }
    if (element.endless || to > bytes.length) break;
    const written = bytes.subarray(at, to);
    const cluster = clusters.at(-1);
    at = to;
    if (id === EBML) header = written;
    else if (id === TRACKS) tracks = written;
    else if (id === INFO) {
      const said = childOf(bytes, element, TIMESTAMP_SCALE);
      if (said) scale = wholeNumber(bytes, said.from, said.to) || MILLISECOND_NS;
    } else if (id === TIMESTAMP && cluster) cluster.time = wholeNumber(bytes, from, to);
    else if ((id === SIMPLE_BLOCK || id === BLOCK_GROUP) && cluster) {
      const block = id === BLOCK_GROUP ? childOf(bytes, element, BLOCK) : element;
      if (!block) continue;
      // The number of its track, its time after its cluster's in two bytes, a byte of settings, and then the sound.
      const { value: track, end: timeAt } = sizedNumber(bytes, block.from);
      const after = new DataView(bytes.buffer, bytes.byteOffset + timeAt).getInt16(0);
      cluster.blocks.push({ time: cluster.time + after, track, written, sound: bytes.subarray(timeAt + 3, block.to) });
    }
  }

  const heard = clusters.filter(({ blocks }) => blocks.length > 0);
  return header && tracks && heard.length ? { header, tracks, scale, clusters: heard } : null;
}

/** How long a packet of Opus lasts, in milliseconds: its first bytes say so (RFC 6716, 3.1 and 3.2). */
function opusLasts([first = 0, second = 0]: Bytes) {
  const mode = first >> 3;
  const frame = mode < 12 ? [10, 20, 40, 60][mode % 4] : mode < 16 ? [10, 20][mode % 2] : [2.5, 5, 10, 20][mode % 4];
  return frame * [1, 2, 2, second & 0x3f][first % 4];
}

// ---------------------------------------------------------------------------
// Writing it again

function joined(parts: readonly Uint8Array[]): Bytes {
  const bytes = new Uint8Array(parts.reduce((size, part) => size + part.length, 0));
  let at = 0;
  for (const part of parts) {
    bytes.set(part, at);
    at += part.length;
  }
  return bytes;
}

/** A whole number in `width` bytes. An index is as long whatever its numbers are, so it can go before what it points to. */
function number(value: number, width = 4): Bytes {
  const bytes = new Uint8Array(width);
  for (let index = width - 1, rest = value; index >= 0; index -= 1, rest = Math.floor(rest / 256)) bytes[index] = rest % 256;
  return bytes;
}

/** An element's name, which has its own width in it. */
const name = (id: number) => number(id, Math.ceil((32 - Math.clz32(id)) / 8));

function element(id: number, ...content: readonly Uint8Array[]): Bytes {
  const size = content.reduce((sum, part) => sum + part.length, 0);
  let width = 1;
  while (size >= 2 ** (7 * width) - 1) width += 1;
  return joined([name(id), number(size + 2 ** (7 * width), width), ...content]);
}

/** Each thing's place, when they come one after another from `first` on. */
function placesFrom(first: number, things: readonly Bytes[]) {
  let next = first;
  return things.map((thing) => (next += thing.length) - thing.length);
}

function write({ header, tracks, scale, clusters }: Parts): { bytes: Bytes; seconds: number } {
  const blocks = clusters.flatMap((cluster) => cluster.blocks);
  const last = blocks[blocks.length - 1];
  const isOpus = new TextDecoder("latin1").decode(tracks).includes("A_OPUS");
  // The last block says how long it is only in its sound. Of a sound other than Opus, it's taken to be as long as the one before.
  const lastLasts = isOpus ? (opusLasts(last.sound) * MILLISECOND_NS) / scale : last.time - (blocks.at(-2)?.time ?? last.time);
  // It starts at 0, whatever the browser's clock said.
  const start = clusters[0].time;
  const lasts = last.time + lastLasts - start;

  const duration = new Uint8Array(8);
  new DataView(duration.buffer).setFloat64(0, lasts);
  const info = element(INFO, element(TIMESTAMP_SCALE, number(scale)), element(DURATION, duration), element(MUXING_APP, WRITTEN_BY), element(WRITING_APP, WRITTEN_BY));
  const sound = clusters.map((cluster) => element(CLUSTER, element(TIMESTAMP, number(cluster.time - start)), ...cluster.blocks.map((block) => block.written)));
  const cues = (places: readonly number[]) =>
    element(
      CUES,
      ...clusters.map((cluster, index) =>
        element(
          CUE_POINT,
          element(CUE_TIME, number(cluster.time - start)),
          element(CUE_TRACK_POSITIONS, element(CUE_TRACK, number(cluster.blocks[0].track)), element(CUE_CLUSTER_POSITION, number(places[index]))),
        ),
      ),
    );
  const seekHead = (places: readonly number[]) =>
    element(SEEK_HEAD, ...[INFO, TRACKS, CUES].map((id, index) => element(SEEK, element(SEEK_ID, name(id)), element(SEEK_POSITION, number(places[index])))));

  // Places are counted from where the segment's content starts. Both lists of them are as long with zeros in them.
  const parts = [info, tracks, cues(clusters.map(() => 0)), ...sound];
  const places = placesFrom(seekHead([0, 0, 0]).length, parts);
  const segment = element(SEGMENT, seekHead(places), info, tracks, cues(places.slice(3)), ...sound);
  return { bytes: joined([header, segment]), seconds: (lasts * scale) / SECOND_NS };
}

/**
 * A browser's recording with its length and an index, and how many seconds it lasts. Null when it isn't a WebM file with
 * sound in it, such as the MP4 files of an older Safari, which stay as they are.
 */
export function finishWebm(recorded: Bytes) {
  const file = read(recorded);
  return file && write(file);
}

/**
 * A recording as files of about `seconds` each, and the second of it that each starts at, so that a long one can be decoded
 * bit by bit (#802): all of it at once takes hundreds of megabytes. Null when it isn't a WebM file with sound in it.
 */
export function cutWebm(recorded: Bytes, seconds: number) {
  const file = read(recorded);
  if (!file) return null;
  const secondsBetween = (from: Cluster, to: Cluster) => ((to.time - from.time) * file.scale) / SECOND_NS;
  const pieces: Cluster[][] = [];
  for (const cluster of file.clusters) {
    const piece = pieces.at(-1);
    if (piece && secondsBetween(piece[0], cluster) < seconds) piece.push(cluster);
    else pieces.push([cluster]);
  }
  return pieces.map((clusters) => ({ bytes: write({ ...file, clusters }).bytes, startsAt: secondsBetween(file.clusters[0], clusters[0]) }));
}
