// How a file goes from one device to another once they're connected (#743): the messages on their channel. The device
// that wants the file asks for it, from the byte it has reached, and says how much it has stored as it goes, so the
// other never sends far ahead of what a slow disk can take, and a broken connection picks up where it stopped.
//
//   receiver: {"get": "<attachment ID>", "from": <bytes it has already>}
//   sender:   {"size": <bytes in the whole file>}, then the bytes in order, as binary messages
//             or {"error": "missing"} when it doesn't have the file after all
//   receiver: {"got": <bytes stored>}, after each ACK_BYTES and at the end, when the sender closes the channel
//
// The Android app speaks this too, so it only grows: each side ignores what it doesn't know. Kept free of browser
// APIs, with the channel passed in, so plain Node tests it.
import { FileProblem } from "@/lib/attachments/problems";

/** The size of one binary message, which every WebRTC library can take. */
export const CHUNK_BYTES = 64 * 1024;
/** How much is read from, or written to, a device's storage at a time. */
export const BLOCK_BYTES = 1024 * 1024;
/** The most sent and not yet stored by the other side: enough for a fast network, and little to hold in memory. */
export const WINDOW_BYTES = 8 * BLOCK_BYTES;
/** With nothing from the other side for this long, the connection counts as lost. */
export const STALL_MS = 20_000;

/** A connection between two devices: a WebRTC data channel in the browser, two joined ends in the tests. */
export type FileChannel = {
  send(data: string | ArrayBuffer): void;
  /** Sends what's still on its way, then closes. */
  close(): void;
  onMessage: ((data: string | ArrayBuffer) => void) | null;
  /** Called once, when the other side closes it or the connection breaks. */
  onClose: (() => void) | null;
};

type FileMessage = { get?: unknown; from?: unknown; size?: unknown; got?: unknown; error?: unknown };

function readMessage(data: string | ArrayBuffer): FileMessage | null {
  if (typeof data !== "string") return null;
  try {
    const message = JSON.parse(data) as unknown;
    return message && typeof message === "object" ? (message as FileMessage) : null;
  } catch {
    return null;
  }
}

const isByteCount = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;

/** Says something to the other side. On a channel that has just closed there's no one to tell, and its onClose runs anyway. */
function say(channel: FileChannel, message: FileMessage) {
  try {
    channel.send(JSON.stringify(message));
  } catch {
    // Closed.
  }
}

/** A timer that runs out only after STALL_MS with no `alive()`. */
function stallTimer(onStall: () => void) {
  let timer = setTimeout(onStall, STALL_MS);
  return {
    alive() {
      clearTimeout(timer);
      timer = setTimeout(onStall, STALL_MS);
    },
    stop: () => clearTimeout(timer),
  };
}

/** Answers the one file the other device asks for on `channel`, read with `open`. Resolves when it's done or the channel is gone. */
export function sendFile(channel: FileChannel, open: (id: string) => Promise<Blob | null>) {
  return new Promise<void>((resolve) => {
    let over = false;
    let asked = false;
    let size = Infinity;
    /** What the other side has stored, and who waits for it to store more. */
    let got = 0;
    let roomLeft: (() => void) | null = null;
    const stall = stallTimer(finish);

    function finish() {
      if (over) return;
      over = true;
      stall.stop();
      roomLeft?.();
      channel.close();
      resolve();
    }

    async function send(id: string, from: number) {
      const file = await open(id);
      if (over) return;
      if (!file || from > file.size) {
        say(channel, { error: "missing" });
        return;
      }
      size = file.size;
      got = from;
      say(channel, { size });
      for (let at = from; at < size; at += BLOCK_BYTES) {
        while (!over && at - got >= WINDOW_BYTES) await new Promise<void>((next) => (roomLeft = next));
        if (over) return;
        const block = await file.slice(at, at + BLOCK_BYTES).arrayBuffer();
        for (let start = 0; start < block.byteLength && !over; start += CHUNK_BYTES) channel.send(block.slice(start, start + CHUNK_BYTES));
      }
    }

    channel.onClose = finish;
    channel.onMessage = (data) => {
      const message = readMessage(data);
      if (!message || over) return;
      stall.alive();
      if (isByteCount(message.got)) {
        got = Math.max(got, message.got);
        roomLeft?.();
        if (got >= size) finish();
      } else if (typeof message.get === "string" && isByteCount(message.from) && !asked) {
        asked = true;
        // A file that can't be read, or a channel that closed while it was: the other side sees the channel close.
        send(message.get, message.from).catch(finish);
      }
    };
  });
}

/** What a device asks for: the file, how big it is, and how much of it is stored here already. */
export type FileWanted = { id: string; size: number; from: number };

/**
 * Gets a file over `channel`, writing it in order with `write`. Resolves once every byte is written, and rejects with a
 * FileProblem; either way nothing is being written any more, so what's stored can be closed and kept to continue from.
 */
export function receiveFile(
  channel: FileChannel,
  { id, size, from }: FileWanted,
  write: (bytes: Blob) => Promise<void>,
  { onProgress, signal }: { onProgress?: (stored: number) => void; signal?: AbortSignal } = {},
) {
  return new Promise<void>((resolve, reject) => {
    let over = false;
    let arrived = from;
    let stored = from;
    let waiting: ArrayBuffer[] = [];
    let waitingBytes = 0;
    let writing = Promise.resolve();
    const stall = stallTimer(() => finish(new FileProblem("lost")));

    function finish(problem?: unknown) {
      if (over) return;
      over = true;
      stall.stop();
      signal?.removeEventListener("abort", cancel);
      channel.onMessage = null;
      channel.onClose = null;
      // A write under way ends first.
      void writing.then(() => (problem ? reject(problem) : resolve()));
    }

    const cancel = () => finish(new FileProblem("cancelled"));

    /** Writes what has arrived, once there's a block of it or it's the end, and says how far it got. */
    function store() {
      const bytes = new Blob(waiting);
      waiting = [];
      waitingBytes = 0;
      writing = writing
        .then(async () => {
          if (over) return;
          await write(bytes);
          if (over) return;
          stall.alive();
          stored += bytes.size;
          onProgress?.(stored);
          say(channel, { got: stored });
          if (stored === size) finish();
        })
        .catch(finish);
    }

    // Once all of it has arrived, it only has to be written.
    channel.onClose = () => {
      if (arrived < size) finish(new FileProblem("lost"));
    };
    channel.onMessage = (data) => {
      stall.alive();
      if (typeof data === "string") {
        const message = readMessage(data);
        if (message?.error !== undefined) finish(new FileProblem("nobody"));
        else if (message?.size !== undefined && message.size !== size) finish(new FileProblem("damaged"));
        return;
      }
      arrived += data.byteLength;
      if (arrived > size) return finish(new FileProblem("damaged"));
      waiting.push(data);
      waitingBytes += data.byteLength;
      if (waitingBytes >= BLOCK_BYTES || arrived === size) store();
    };
    signal?.addEventListener("abort", cancel);
    if (signal?.aborted) return cancel();
    say(channel, { get: id, from });
  });
}
