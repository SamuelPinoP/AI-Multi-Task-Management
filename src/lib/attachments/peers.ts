// How two of a person's devices connect directly to pass a file (#743). They find each other with signals, which the
// live-updates Worker passes only between one person's devices (src/lib/live-updates.ts):
//
//   the device that wants a file, to all:  {"kind": "want", "file": "<attachment ID>"}
//   each device that has it, back:         {"kind": "have", "file": "<attachment ID>"}
//   to the first that answered:            {"kind": "offer", "file", "call": "<ID of this attempt>", "sdp": "<WebRTC offer>"}
//   back:                                  {"kind": "answer", "call", "sdp": "<WebRTC answer>"}
//
// Then WebRTC connects them, encrypted from one to the other, and the file goes over its data channel (transfer.ts).
// The Android app speaks this too, so it only grows: a device ignores the kinds it doesn't know.
import { FileProblem } from "@/lib/attachments/problems";
import { sendFile, type FileChannel } from "@/lib/attachments/transfer";
import { onLiveSignal, sendLiveSignal, whenDevicesCanConnect } from "@/lib/live-updates";
import type { IceServer, LiveSignal } from "@/lib/realtime-protocol";

/** Asked again after this long, for a device that was just reconnecting. */
const ASK_AGAIN_MS = 2_000;
const HAVE_WITHIN_MS = 6_000;
const ANSWER_WITHIN_MS = 10_000;
const CONNECT_WITHIN_MS = 15_000;
/** How long a device looks for its own addresses before it sends the ones it found. */
const GATHER_MS = 1_500;

/** Resolves with the first value `listen` hears, or null after `ms` or when `signal` aborts. */
function firstHeard<T>(listen: (hear: (value: T) => void) => () => void, ms: number, signal?: AbortSignal) {
  return new Promise<T | null>((resolve) => {
    let stop: (() => void) | null = null;
    let done = false;
    const finish = (value: T | null) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", give);
      stop?.();
      resolve(value);
    };
    const give = () => finish(null);
    const timer = setTimeout(give, ms);
    signal?.addEventListener("abort", give);
    stop = listen(finish);
    if (done) stop();
    else if (signal?.aborted) give();
  });
}

/** Listens to an event target until told to stop. */
function on(target: EventTarget, names: string[], listener: () => void) {
  for (const name of names) target.addEventListener(name, listener);
  return () => {
    for (const name of names) target.removeEventListener(name, listener);
  };
}

/** This side of the connection in words, with the addresses it can be reached at: one message each way is then enough. */
async function describe(connection: RTCPeerConnection) {
  await firstHeard<true>((hear) => {
    const check = () => {
      if (connection.iceGatheringState === "complete") hear(true);
    };
    const stop = on(connection, ["icegatheringstatechange"], check);
    check();
    return stop;
  }, GATHER_MS);
  return connection.localDescription?.sdp ?? "";
}

function fileChannel(channel: RTCDataChannel, connection: RTCPeerConnection): FileChannel {
  channel.binaryType = "arraybuffer";
  const ends: FileChannel = {
    onMessage: null,
    onClose: null,
    send: (data) => channel.send(data as ArrayBuffer),
    close() {
      channel.close();
      // Closing the channel sends what's still on its way; closing the connection doesn't wait for it.
      setTimeout(() => connection.close(), 1_000);
    },
  };
  let closed = false;
  const onClosed = () => {
    if (closed) return;
    closed = true;
    ends.onClose?.();
  };
  channel.addEventListener("message", (event) => ends.onMessage?.(event.data as string | ArrayBuffer));
  on(channel, ["close", "error"], onClosed);
  on(connection, ["connectionstatechange"], () => {
    if (connection.connectionState === "failed" || connection.connectionState === "closed") onClosed();
  });
  return ends;
}

/** A direct connection to one device, or null when it can't be made. */
async function call(device: string, file: string, iceServers: IceServer[], signal: AbortSignal): Promise<FileChannel | null> {
  const connection = new RTCPeerConnection({ iceServers });
  try {
    const channel = connection.createDataChannel("file");
    await connection.setLocalDescription();
    const id = crypto.randomUUID();
    const sdp = await describe(connection);
    const answer = await firstHeard<LiveSignal>(
      (hear) => {
        const stop = onLiveSignal((heard) => {
          if (heard.from === device && heard.data.kind === "answer" && heard.data.call === id) hear(heard);
        });
        sendLiveSignal({ kind: "offer", file, call: id, sdp }, device);
        return stop;
      },
      ANSWER_WITHIN_MS,
      signal,
    );
    if (answer && typeof answer.data.sdp === "string") {
      await connection.setRemoteDescription({ type: "answer", sdp: answer.data.sdp });
      const open = await firstHeard<boolean>(
        (hear) => {
          const check = () => {
            if (channel.readyState === "open") hear(true);
            else if (connection.connectionState === "failed" || channel.readyState === "closed") hear(false);
          };
          const stops = [on(channel, ["open", "close"], check), on(connection, ["connectionstatechange"], check)];
          check();
          return () => stops.forEach((stop) => stop());
        },
        CONNECT_WITHIN_MS,
        signal,
      );
      if (open) return fileChannel(channel, connection);
    }
  } catch {
    // An answer this browser can't read is no better than none.
  }
  connection.close();
  return null;
}

/** Connects to a device that has the file: the first that answers, or the next when that one can't be reached. */
export async function connectToHolder(file: string, signal: AbortSignal): Promise<FileChannel> {
  if (typeof RTCPeerConnection === "undefined") throw new FileProblem("unsupported");
  const iceServers = await whenDevicesCanConnect(CONNECT_WITHIN_MS);
  if (signal.aborted) throw new FileProblem("cancelled");
  if (!iceServers) throw new FileProblem("not-connected");

  const holders: string[] = [];
  let onHolder: (() => void) | null = null;
  const stopListening = onLiveSignal(({ from, data }) => {
    if (data.kind !== "have" || data.file !== file || holders.includes(from)) return;
    holders.push(from);
    onHolder?.();
  });
  try {
    await firstHeard<true>(
      (hear) => {
        onHolder = () => hear(true);
        const ask = () => sendLiveSignal({ kind: "want", file });
        const again = setInterval(ask, ASK_AGAIN_MS);
        ask();
        return () => clearInterval(again);
      },
      HAVE_WITHIN_MS,
      signal,
    );
    // Devices that answer while another is tried are tried after it.
    for (let next = 0; next < holders.length && !signal.aborted; next += 1) {
      const channel = await call(holders[next], file, iceServers, signal);
      if (channel) return channel;
    }
    throw new FileProblem(signal.aborted ? "cancelled" : holders.length ? "unreachable" : "nobody");
  } finally {
    stopListening();
  }
}

/** Takes another device's offer to connect, and sends it the file it asks for. */
async function answer({ from, data }: LiveSignal, open: (id: string) => Promise<Blob | null>) {
  const connection = new RTCPeerConnection({ iceServers: (await whenDevicesCanConnect(1_000)) ?? [] });
  // The other device may be gone by now, or not reachable from here.
  const givenUp = setTimeout(() => connection.close(), ANSWER_WITHIN_MS + CONNECT_WITHIN_MS);
  connection.addEventListener("datachannel", ({ channel }) => {
    clearTimeout(givenUp);
    void sendFile(fileChannel(channel, connection), open);
  });
  try {
    await connection.setRemoteDescription({ type: "offer", sdp: String(data.sdp) });
    await connection.setLocalDescription();
    sendLiveSignal({ kind: "answer", call: data.call, sdp: await describe(connection) }, from);
  } catch {
    clearTimeout(givenUp);
    connection.close();
  }
}

/** Answers the person's other devices when they want a file this one has. Returns the stop. */
export function answerDevices({ has, open }: { has: (id: string) => boolean; open: (id: string) => Promise<Blob | null> }) {
  if (typeof RTCPeerConnection === "undefined") return () => {};
  return onLiveSignal((signal) => {
    const { kind, file } = signal.data;
    if (typeof file !== "string" || !has(file)) return;
    if (kind === "want") sendLiveSignal({ kind: "have", file }, signal.from);
    else if (kind === "offer") void answer(signal, open);
  });
}
