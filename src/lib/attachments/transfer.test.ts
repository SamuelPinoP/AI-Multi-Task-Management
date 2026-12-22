import assert from "node:assert/strict";
import test from "node:test";
import { fileChecksum } from "./checksum";
import { FileProblem, fileProblem, otherDevices, problemText, type FileProblemReason } from "./problems";
import { BLOCK_BYTES, CHUNK_BYTES, receiveFile, sendFile, STALL_MS, WINDOW_BYTES, type FileChannel } from "./transfer";

/** Two joined ends: what one sends, the other hears a moment later, and closing one closes the other. `cut` breaks the connection. */
function joined() {
  const make = () => ({ onMessage: null, onClose: null, sent: [] as (string | ArrayBuffer)[], closed: false }) as unknown as FileChannel & { sent: (string | ArrayBuffer)[]; closed: boolean };
  const [a, b] = [make(), make()];
  for (const [end, other] of [
    [a, b],
    [b, a],
  ]) {
    end.send = (data) => {
      if (end.closed) throw new Error("InvalidStateError");
      end.sent.push(data);
      setImmediate(() => other.onMessage?.(data));
    };
    end.close = () => {
      if (end.closed) return;
      end.closed = true;
      setImmediate(() => {
        if (other.closed) return;
        other.closed = true;
        other.onClose?.();
      });
    };
  }
  const cut = () => {
    for (const end of [a, b]) {
      end.closed = true;
      end.onClose?.();
    }
  };
  return { receiver: a, sender: b, cut };
}

/** Bytes that differ from place to place, so a chunk out of order shows. */
function someFile(size: number) {
  const bytes = new Uint8Array(size);
  for (let index = 0; index < size; index += 1) bytes[index] = (index * 31 + (index >> 8)) & 0xff;
  return new Blob([bytes]);
}

/** Where a device writes what it receives. */
function disk(from: Blob = new Blob()) {
  const parts: Blob[] = [from];
  return { write: async (bytes: Blob) => void parts.push(bytes), file: () => new Blob(parts) };
}

const reasonOf = async (promise: Promise<unknown>) => {
  try {
    await promise;
  } catch (error) {
    assert.ok(error instanceof FileProblem, String(error));
    return error.reason;
  }
  return null;
};

test("a file arrives whole and the same, in chunks any device can take", async () => {
  for (const size of [1, CHUNK_BYTES, BLOCK_BYTES, BLOCK_BYTES + 1, WINDOW_BYTES * 2 + 12_345]) {
    const { receiver, sender } = joined();
    const file = someFile(size);
    const stored = disk();
    const progress: number[] = [];
    const sending = sendFile(sender, async (id) => (id === "f1" ? file : null));
    await receiveFile(receiver, { id: "f1", size, from: 0 }, stored.write, { onProgress: (bytes) => progress.push(bytes) });
    await sending;
    assert.equal(await fileChecksum(stored.file()), await fileChecksum(file), `${size} bytes`);
    assert.equal(progress.at(-1), size);
    assert.ok(sender.sent.every((data) => typeof data === "string" || data.byteLength <= CHUNK_BYTES));
    assert.ok(sender.closed, "the sender hangs up once the other side has it all");
  }
});

test("a file continues from where it stopped", async () => {
  const { receiver, sender } = joined();
  const file = someFile(BLOCK_BYTES * 3);
  const from = BLOCK_BYTES + 17;
  const stored = disk(file.slice(0, from));
  const sending = sendFile(sender, async () => file);
  await receiveFile(receiver, { id: "f1", size: file.size, from }, stored.write);
  await sending;
  assert.equal(await fileChecksum(stored.file()), await fileChecksum(file));
  const bytes = sender.sent.reduce((sum, data) => sum + (typeof data === "string" ? 0 : data.byteLength), 0);
  assert.equal(bytes, file.size - from, "only what was missing");
});

test("a slow disk holds the sender back", async () => {
  const { receiver, sender } = joined();
  const file = someFile(WINDOW_BYTES * 3);
  const stored = disk();
  let ahead = 0;
  let written = 0;
  const sending = sendFile(sender, async () => file);
  await receiveFile(receiver, { id: "f1", size: file.size, from: 0 }, async (bytes) => {
    await new Promise((resolve) => setTimeout(resolve, 2));
    const sent = sender.sent.reduce((sum, data) => sum + (typeof data === "string" ? 0 : data.byteLength), 0);
    ahead = Math.max(ahead, sent - written);
    written += bytes.size;
    await stored.write(bytes);
  });
  await sending;
  assert.ok(ahead <= WINDOW_BYTES + BLOCK_BYTES, `${ahead} bytes ahead`);
  assert.equal(stored.file().size, file.size);
});

test("what arrived before the connection broke is kept", async () => {
  const { receiver, sender, cut } = joined();
  const file = someFile(WINDOW_BYTES * 2);
  const stored = disk();
  const sending = sendFile(sender, async () => file);
  const reason = await reasonOf(
    receiveFile(receiver, { id: "f1", size: file.size, from: 0 }, async (bytes) => {
      await stored.write(bytes);
      if (stored.file().size === BLOCK_BYTES * 2) cut();
    }),
  );
  await sending;
  assert.equal(reason, "lost");
  const kept = stored.file();
  assert.ok(kept.size >= BLOCK_BYTES * 2 && kept.size < file.size, `${kept.size} bytes`);
  assert.equal(await fileChecksum(kept), await fileChecksum(file.slice(0, kept.size)));
});

test("a device that no longer has the file says so", async () => {
  const { receiver, sender } = joined();
  const sending = sendFile(sender, async () => null);
  assert.equal(await reasonOf(receiveFile(receiver, { id: "f1", size: 10, from: 0 }, disk().write)), "nobody");
  receiver.close();
  await sending;
});

test("a file of another size isn't taken", async () => {
  const { receiver, sender } = joined();
  const sending = sendFile(sender, async () => someFile(50));
  const stored = disk();
  assert.equal(await reasonOf(receiveFile(receiver, { id: "f1", size: 40, from: 0 }, stored.write)), "damaged");
  receiver.close();
  await sending;
  assert.equal(stored.file().size, 0);
});

test("a disk that can't take it stops the transfer with its own error", async () => {
  const { receiver, sender } = joined();
  const sending = sendFile(sender, async () => someFile(BLOCK_BYTES * 2));
  const full = new DOMException("The disk is full", "QuotaExceededError");
  const receiving = receiveFile(receiver, { id: "f1", size: BLOCK_BYTES * 2, from: 0 }, () => Promise.reject(full));
  await assert.rejects(receiving, (error) => error === full);
  receiver.close();
  await sending;
  assert.equal(fileProblem(full).reason, "full");
});

test("the person can stop it", async () => {
  const { receiver, sender } = joined();
  const stop = new AbortController();
  const sending = sendFile(sender, async () => someFile(BLOCK_BYTES * 4));
  const receiving = receiveFile(receiver, { id: "f1", size: BLOCK_BYTES * 4, from: 0 }, async () => stop.abort(), { signal: stop.signal });
  assert.equal(await reasonOf(receiving), "cancelled");
  receiver.close();
  await sending;
  assert.equal(await reasonOf(receiveFile(joined().receiver, { id: "f1", size: 1, from: 0 }, disk().write, { signal: stop.signal })), "cancelled");
});

test("a silent connection is given up on by both sides", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { receiver, sender } = joined();
  // The other side never hears anything, as when a phone loses its network.
  receiver.send = () => {};
  const receiving = reasonOf(receiveFile(receiver, { id: "f1", size: 10, from: 0 }, disk().write));
  const sending = sendFile(sender, async () => someFile(10));
  t.mock.timers.tick(STALL_MS);
  assert.equal(await receiving, "lost");
  await sending;
  assert.ok(sender.closed);
});

test("messages neither side knows change nothing", async () => {
  const { receiver, sender } = joined();
  const file = someFile(100);
  const stored = disk();
  const sending = sendFile(sender, async () => file);
  const receiving = receiveFile(receiver, { id: "f1", size: 100, from: 0 }, stored.write);
  for (const odd of ["{", "null", '{"later":"version"}', '{"get":7}', '{"got":-1}', '{"get":"f1","from":0}']) receiver.send(odd);
  sender.send('{"later":"version"}');
  await receiving;
  await sending;
  assert.equal(await fileChecksum(stored.file()), await fileChecksum(file));
});

test("the checksum is the same on every device, and changes with any byte", async () => {
  // SHA-256 of the SHA-256 of "abc": other apps must get this too.
  assert.equal(await fileChecksum(new Blob(["abc"])), "4f8b42c22dd3729b519ba6f68d2da7cc5b2d606d05daed5ad5128cc03e6c6358");
  const file = someFile(BLOCK_BYTES * 2 + 5);
  const changed = new Uint8Array(await file.arrayBuffer());
  changed[BLOCK_BYTES + 1] ^= 1;
  assert.notEqual(await fileChecksum(new Blob([changed])), await fileChecksum(file));
});

test("each problem says what happened and what to do, naming the devices", () => {
  const daysAgo = (days: number) => new Date(Date.now() - days * 24 * 60 * 60_000 - 1_000).toISOString();
  const attachment = {
    name: "sunset.jpg",
    copies: [
      { deviceId: "this", deviceName: "Firefox on Linux", seenAt: daysAgo(0) },
      { deviceId: "a", deviceName: "Chrome on Windows", seenAt: daysAgo(1) },
      { deviceId: "b", deviceName: "Chrome on Windows", seenAt: daysAgo(40) },
      { deviceId: "c", deviceName: "Safari on iPhone", seenAt: daysAgo(0) },
    ],
  };
  assert.equal(otherDevices(attachment, "this"), "Chrome on Windows and Safari on iPhone");
  assert.equal(otherDevices({ copies: attachment.copies.slice(0, 1) }, "this"), null);
  assert.equal(otherDevices({ copies: attachment.copies.slice(2) }, "this", "or"), "Chrome on Windows (last seen 40 days ago) or Safari on iPhone");
  assert.equal(problemText("nobody", attachment, "this"), "“sunset.jpg” is on Chrome on Windows or Safari on iPhone, which can't be reached now. Open AI Multi there, then try again.");
  assert.equal(problemText("nobody", { ...attachment, copies: [] }, "this"), "None of your devices has “sunset.jpg” any more.");
  assert.equal(problemText("cancelled", attachment, "this"), null);
  for (const reason of ["unsupported", "not-connected", "unreachable", "lost", "damaged", "full", "unreadable", "unknown"] satisfies FileProblemReason[]) {
    assert.match(problemText(reason, attachment, "this") ?? "", /sunset\.jpg/, reason);
  }
  assert.equal(fileProblem(new TypeError("x")).reason, "unknown");
});
