// Writes the words that wait (words-from-sound.ts, #802). It gets the speech model, once someone said yes to that, reads the
// sound, has the model hear it in a worker, puts the words in the note's text and tells AI Multi that they're there. A page
// that closes, or a connection that's lost, ends it at any point, and it goes on from there the next time.
import { isOnWifi } from "@/lib/attachments/connection";
import { readFile } from "@/lib/attachments/device-files";
import { fileProblem } from "@/lib/attachments/problems";
import { hold, isOpen, type Saver, saverToWrite } from "@/lib/open-notes";
import { keepCaret } from "@/lib/text-box";
import { joinWords, recordingHeading, VOICE_NOTE, withLastWords } from "@/lib/voice-notes/core";
import { changeKept } from "@/lib/voice-notes/kept-recordings";
import { soundFrom } from "@/lib/voice-notes/read-sound";
import { sayWordsAre } from "@/lib/voice-notes/recordings-here";
import { isSilent, joinHeard } from "@/lib/voice-notes/speech";
import { deleteModel, getModel, isModelHere, keepBesideModel } from "@/lib/voice-notes/speech-model";
import type { Heard, ToHear } from "@/lib/voice-notes/speech-worker";
import { canWriteWords, changeWords, dropWords, goToStep, hasStopped, remember, remembered, type Step, type WordsHere, wordsHere } from "@/lib/voice-notes/words-from-sound";
import { refreshPage } from "@/lib/workspace-events";

/** The part of AI Multi that runs the model: 15 MB of WebAssembly, 4 of them on the way here. The build knows only its path. */
const RUNTIME = new URL(new URL("onnxruntime-web/ort-wasm-simd-threaded.wasm", import.meta.url), window.location.href).href;

/** One tab at a time does this: the model takes about 600 MB of memory. */
const LOCK = "ai-multi-speech";
let isGoing = false;
let again = false;

/** Goes through all that waits. Asked again meanwhile, it goes through it once more. */
export function goOn() {
  again = true;
  if (isGoing) return;
  isGoing = true;
  navigator.locks
    .request(LOCK, async () => {
      // The page before this one ended in the middle.
      if (remembered().isRunning) countFailure();
      try {
        while (again) {
          again = false;
          await goThrough();
        }
      } finally {
        endWorker();
      }
    })
    .catch((error: unknown) => console.error("Writing a recording's words failed:", error))
    .finally(() => {
      isGoing = false;
      if (again) goOn();
    });
}

/** Someone said "Not now": the download stops, and what came of the model goes. */
export function forgetDownload() {
  downloading?.abort();
  return navigator.locks.request(LOCK, async () => {
    if (remembered().model === "not-now") await deleteModel();
  });
}

async function goThrough() {
  /** What's written, but can't go in its note now. */
  const stuck = new Set<string>();
  for (;;) {
    const waiting = wordsHere().filter(({ id }) => !stuck.has(id));
    const written = waiting.find(({ stage }) => stage !== "writing");
    if (written) {
      if (!(await deliver(written))) stuck.add(written.id);
      continue;
    }
    if (!waiting.length || !(await write(waiting[0]))) return;
  }
}

// ---------------------------------------------------------------------------
// The model

/** The model failed, and not the recording. */
class ModelFailure extends Error {}

/** The model is here, but a part of AI Multi that it needs isn't, and can't come now. */
let needsConnection = false;

function waitForConnection() {
  needsConnection = true;
  goToStep({ is: "offline" });
  return false;
}

/** Whether the model is here and can run. If someone wants it by now, it comes first. */
async function isReady() {
  if (worker) return true;
  if (needsConnection && !navigator.onLine) return false;
  needsConnection = false;
  const { model } = remembered();
  const isHere = await isModelHere().catch((error: unknown) => {
    throw new ModelFailure(`This browser keeps no speech model: ${error}`);
  });
  if (!isHere) {
    // One that stopped starts again when someone asks for it, and not with every change of the connection.
    if (mayGet(model)) return !hasStopped() && download();
    // This browser cleared it, so someone is asked again.
    if (model === "here") remember({ model: null });
    goToStep(null);
    return false;
  }
  if (model !== "here") remember({ model: "here" });
  goToStep(null);
  try {
    // An update of AI Multi can bring another version of what runs it.
    await getModel(RUNTIME);
    return true;
  } catch {
    return waitForConnection();
  }
}

const mayGet = (model = remembered().model) => model === "now" || (model === "on-wifi" && isOnWifi());

let downloading: AbortController | null = null;

async function download() {
  const stop = (downloading = new AbortController());
  let percent = -1;
  let step: Step | null = null;
  try {
    await getModel(
      RUNTIME,
      (part) => {
        // Someone said "Not now" in another tab, or the Wi-Fi is gone.
        if (!mayGet()) return stop.abort();
        if (Math.floor(part * 100) <= percent) return;
        percent = Math.floor(part * 100);
        goToStep({ is: "downloading", part });
      },
      stop,
    );
    if (mayGet()) remember({ model: "here" });
  } catch (error) {
    if (mayGet()) step = { is: "stopped", noRoom: fileProblem(error).reason === "full" };
  }
  downloading = null;
  goToStep(step);
  return remembered().model === "here";
}

/** One more time that it failed on this device, which after a few can't do it. */
function countFailure() {
  remember({ failures: remembered().failures + 1, isRunning: false });
  if (canWriteWords()) return;
  for (const { id, stage } of wordsHere()) if (stage === "writing") dropWords(id, "failed");
  remember({ model: null });
  void deleteModel();
}

let worker: Worker | null = null;
let isKept = false;

/** A phone may end a page that's hidden for any reason, so only one that ends in plain sight counts as a failure. */
const noteRunning = () => remember({ isRunning: worker !== null && !document.hidden });
const noteLeaving = () => remember({ isRunning: false });

function startWorker() {
  worker = new Worker(new URL("./speech-worker.ts", import.meta.url), { type: "module" });
  document.addEventListener("visibilitychange", noteRunning);
  window.addEventListener("pagehide", noteLeaving);
  noteRunning();
  return worker;
}

/** Gives the memory back. */
function endWorker() {
  if (!worker) return;
  worker.terminate();
  worker = null;
  document.removeEventListener("visibilitychange", noteRunning);
  window.removeEventListener("pagehide", noteLeaving);
  noteRunning();
}

/** What the model hears in up to 30 seconds of sound. */
function hear(samples: Float32Array<ArrayBuffer>, language: string) {
  const running = worker ?? startWorker();
  return new Promise<string>((resolve, reject) => {
    running.onmessage = ({ data }: MessageEvent<Heard>) => {
      if ("problem" in data) return reject(new ModelFailure(data.problem));
      if (remembered().failures) remember({ failures: 0 });
      if (!isKept) void keepBesideModel([...data.files, RUNTIME]).catch(() => undefined);
      isKept = true;
      resolve(data.words);
    };
    running.onerror = ({ message }) => reject(new ModelFailure(message || "The speech model's script didn't load."));
    running.postMessage({ samples, language, runtime: RUNTIME } satisfies ToHear, [samples.buffer]);
  });
}

// ---------------------------------------------------------------------------
// One recording

/** Writes a recording's words, as far as it gets. Answers false when none can be written for now. */
async function write({ id, language, upTo, ...words }: WordsHere) {
  let { written } = words;
  try {
    const sound = (await changeKept(id))?.sound ?? (await readFile(id));
    if (!sound) throw new Error("The sound isn't in this browser.");
    for await (const { samples, endsAt } of soundFrom(sound, upTo)) {
      if (!isSilent(samples)) {
        if (!(await isReady())) return false;
        written = joinHeard(written, await hear(samples, language), language);
      }
      if (!changeWords(id, { written, upTo: endsAt })) return true;
    }
    changeWords(id, { written, stage: "written" });
    // This browser has no room to keep them.
    if (wordsHere().some((its) => its.id === id && its.stage === "writing")) dropWords(id, "failed");
    return true;
  } catch (error) {
    console.error("A recording's words couldn't be written:", error);
    if (!(error instanceof ModelFailure)) {
      dropWords(id, "failed");
      return true;
    }
    endWorker();
    // Its script comes from AI Multi, and may not be here.
    if (!navigator.onLine) return waitForConnection();
    countFailure();
    return true;
  }
}

/** Puts a recording's words in its note, saves that, and tells AI Multi. Answers false when it has to wait. */
async function deliver(words: WordsHere) {
  const { id, noteId, stage, written } = words;
  try {
    if (written) {
      // Another device may have written them, or this browser did and forgot: one that's killed loses what it noted last.
      const saver = await saverToWrite(noteId, ({ attachments = [] }) => attachments.every((its) => its.id !== id || its.recordingWords === "PENDING"));
      if (!saver) return false;
      if (saver === "not-wanted") {
        dropWords(id);
        return true;
      }
      const letGo = hold(saver);
      try {
        if (stage === "written") putIn(saver, words);
        if (!(await saver.save())) return false;
      } finally {
        void letGo();
      }
      if (!isOpen(noteId)) refreshPage();
    }
    const became = written ? "WRITTEN" : "NONE_HEARD";
    await sayWordsAre(id, became);
    dropWords(id, became);
    return true;
  } catch {
    // Without a connection, or logged out: the next page that has one goes on.
    return false;
  }
}

/** The words go where the note has a part of them, or at its end: whatever someone wrote there meanwhile stays. */
function putIn(saver: Saver, { id, number, time, before, partly, isNamed, written }: WordsHere) {
  const { title, content } = saver.getView().fields;
  keepCaret(() => {
    saver.change({
      ...(isNamed && title === VOICE_NOTE ? { title: "" } : {}),
      content: withLastWords(content, partly, joinWords(before, written), recordingHeading(number, time, content)),
    });
    changeWords(id, { stage: "in-note" });
  });
}
