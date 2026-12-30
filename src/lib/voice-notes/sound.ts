import { soundLevel } from "@/lib/dictation";
import { STANDARD_FILE_SIZE_LIMIT } from "@/lib/project-chat-attachment-validation";
import { stopwatch } from "@/lib/voice-notes/core";
import { finishWebm } from "@/lib/voice-notes/webm";

/**
 * The sound of a voice note, from the microphone to a file that every browser and the Android app play and move through
 * (#784). Tried in Chrome and Edge 159 and Firefox 162: each plays the others' WebM once it's finished (webm.ts), and
 * Firefox stops after the first moment of Chrome's MP4. So it's WebM wherever a browser can record it, and MP4 in Safari
 * before 18.4, which can't.
 */
const TYPES = [
  { records: "audio/webm;codecs=opus", type: "audio/webm", extension: ".webm" },
  { records: "audio/webm", type: "audio/webm", extension: ".webm" },
  { records: "audio/mp4", type: "audio/mp4", extension: ".m4a" },
];

/** Plenty for a voice, and what the Android app records. A file can then be about 40 minutes long. */
const BITS_PER_SECOND = 32_000;
/** How often the browser hands over what it has recorded. */
const PIECE_MS = 1_000;
/** What each of those takes in the file's index, at most (webm.ts): a night with a muted microphone has many. */
const PIECE_INDEX_BYTES = 32;
/** A recording can be as big as any other file, with its index. It stops a little before. */
const MOST_BYTES = STANDARD_FILE_SIZE_LIMIT - 64 * 1024;
/** What a browser writes before any sound is smaller than this: up to 1.2 KB in the ones tried. */
const EMPTY_BYTES = 2_048;

export type Sound = { file: Blob; extension: string; seconds: number };

export type SoundRecorder = {
  /** How long it has recorded, in milliseconds, without its pauses. */
  elapsed: () => number;
  pause: () => void;
  resume: () => void;
  /** Ends it. Null when there's no sound to keep. */
  stop: () => Promise<Sound | null>;
  /** Ends it and drops it. */
  cancel: () => void;
};

export type SoundEvents = {
  onLevel: (level: number) => void;
  /** A call or another app has the microphone, or gave it back. Nothing is recorded meanwhile. */
  onTaken: (taken: boolean) => void;
  /** It can't go on: the file is as big as it can be, or the microphone is gone. What it has is there to `stop` for. */
  onEnd: (reason: "full" | "gone") => void;
};

const typeHere = () => TYPES.find(({ records }) => MediaRecorder.isTypeSupported(records));

export function canRecordSound() {
  return typeof MediaRecorder !== "undefined" && "mediaDevices" in navigator && Boolean(typeHere());
}

/** The file with its length and an index. Null for an MP4, which has both, and when this can't make out what the browser wrote. */
async function finish(file: Blob) {
  if (file.type !== "audio/webm") return null;
  try {
    return finishWebm(new Uint8Array(await file.arrayBuffer()));
  } catch (error) {
    console.error("A recording's file couldn't be finished:", error);
    return null;
  }
}

/** Starts to record, once the person lets it. Rejects as `getUserMedia` does. */
export async function recordSound(events: SoundEvents): Promise<SoundRecorder> {
  const microphone = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1 } });
  const letGo = () => microphone.getTracks().forEach((track) => track.stop());
  try {
    return recordFrom(microphone, letGo, events);
  } catch (error) {
    letGo();
    throw error;
  }
}

function recordFrom(microphone: MediaStream, letGo: () => void, { onLevel, onTaken, onEnd }: SoundEvents): SoundRecorder {
  const [track] = microphone.getAudioTracks();
  const { records, type, extension } = typeHere()!;
  const recorder = new MediaRecorder(microphone, { mimeType: records, audioBitsPerSecond: BITS_PER_SECOND });
  const pieces: Blob[] = [];
  const clock = stopwatch();
  let bytes = 0;
  let isPaused = false;
  let isEnding = false;

  /** It records unless the person paused it, or something else has the microphone. */
  const isOn = () => !isPaused && !track.muted;
  function goOn() {
    if (recorder.state === "inactive") return;
    if (isOn()) recorder.resume();
    else recorder.pause();
    clock.run(isOn());
  }

  const stopLevel = soundLevel(microphone, (level) => {
    if (isOn()) onLevel(level);
  });

  const stopped = new Promise<void>((resolve) => {
    recorder.onstop = () => {
      clock.run(false);
      stopLevel();
      letGo();
      resolve();
      // By itself: someone unplugged the microphone, or took the permission back.
      if (!isEnding) onEnd("gone");
    };
  });
  recorder.ondataavailable = ({ data }) => {
    pieces.push(data);
    bytes += data.size + PIECE_INDEX_BYTES;
    if (bytes > MOST_BYTES && !isEnding) onEnd("full");
  };
  track.onmute = track.onunmute = () => {
    goOn();
    onTaken(track.muted);
  };

  recorder.start(PIECE_MS);
  clock.run(true);
  if (track.muted) {
    goOn();
    onTaken(true);
  }

  function end() {
    isEnding = true;
    if (recorder.state !== "inactive") recorder.stop();
    return stopped;
  }

  return {
    elapsed: clock.elapsed,
    pause() {
      isPaused = true;
      goOn();
    },
    resume() {
      isPaused = false;
      goOn();
    },
    async stop() {
      await end();
      const file = new Blob(pieces, { type });
      const finished = await finish(file);
      if (finished) return { file: new Blob([finished.bytes], { type }), extension, seconds: Math.floor(finished.seconds) };
      // It's kept as the browser wrote it, unless it's too short to have any sound: better without a length than lost.
      const seconds = Math.floor(clock.elapsed() / 1000);
      return seconds > 0 && file.size > EMPTY_BYTES ? { file, extension, seconds } : null;
    },
    cancel() {
      void end();
      // The browser may take a moment to write the last of it, and nothing of it is kept.
      letGo();
    },
  };
}
