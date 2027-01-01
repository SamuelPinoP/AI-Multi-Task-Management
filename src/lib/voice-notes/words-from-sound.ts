// A recording's words, written from its sound on this device (#802): where a browser can't record and listen at once, and
// wherever someone asks for the words of a recording that has none. This is the light part, for the pages: what the device
// can do and was told, which recordings wait for their words, and what their notes show meanwhile. write-words.ts does the
// work, and loads once there's some.
import { useSyncExternalStore } from "react";
import { isOnWifi } from "@/lib/attachments/connection";
import { canKeepFiles } from "@/lib/attachments/device-files";
import type { RecordingWords } from "@/lib/attachments/recordings";
import { dropDraft, keepDraft, readDraft, readDrafts } from "@/lib/local-drafts";
import { keptWords, wordsBox, type KeptWords } from "@/lib/local-drafts-core";
import { speechLanguage } from "@/lib/voice-notes/speech";

/** The smallest program with one of the instructions that the model runs with. Safari before 16.4 hasn't got them. */
const SIMD_PROGRAM = Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11);
/** The model takes about 600 MB of memory while it writes. Only Chrome and the browsers made of it say how much there is. */
const MEMORY_LEAST_GB = 2;

// ---------------------------------------------------------------------------
// What this browser remembers of the speech model, whoever uses it

type Remembered = {
  /** It's here, or what someone said about its download. */
  model: "here" | "now" | "on-wifi" | "not-now" | null;
  /** How many times in a row it failed. In a newer browser, that counts no more. */
  failures: number;
  browser: string;
  /** It's running. A page that the phone ends because of that can't say so, and the next one sees it here. */
  isRunning: boolean;
};

const KEY = "ai-multi-speech";
/** So many failures in a row, and the device can't do it. */
const FAILURES_MOST = 2;

export function remembered(): Remembered {
  const nothing: Remembered = { model: null, failures: 0, browser: navigator.userAgent, isRunning: false };
  try {
    const { model, failures, browser, isRunning } = JSON.parse(window.localStorage.getItem(KEY) ?? "{}") as Partial<Remembered>;
    const isSame = browser === nothing.browser;
    return { ...nothing, model: model ?? null, failures: (isSame && failures) || 0, isRunning: isSame && isRunning === true };
  } catch {
    return nothing;
  }
}

export function remember(change: Partial<Remembered>) {
  try {
    window.localStorage.setItem(KEY, JSON.stringify({ ...remembered(), ...change }));
  } catch {
    // Storage is blocked: it asks again next time.
  }
  look();
}

/** Whether this device can write words from sound in its language. */
export function canWriteWords() {
  if (typeof WebAssembly === "undefined" || typeof caches === "undefined" || !canKeepFiles()) return false;
  const { deviceMemory = MEMORY_LEAST_GB, language } = navigator as Navigator & { deviceMemory?: number };
  return deviceMemory >= MEMORY_LEAST_GB && speechLanguage(language) !== null && remembered().failures < FAILURES_MOST && WebAssembly.validate(SIMD_PROGRAM);
}

/** Whether a new recording's words are written here once it stops, for a browser that can't listen meanwhile. */
export const writesWordsLater = () => canWriteWords() && remembered().model !== "not-now";

// ---------------------------------------------------------------------------
// The recordings that wait for their words

export type WordsHere = KeptWords & { id: string };

/** All that isn't done, the oldest recording of a note first. */
export function wordsHere(): WordsHere[] {
  return readDrafts(wordsBox(""), keptWords)
    .map(({ name: id, value }) => ({ ...value, id }))
    .sort((a, b) => a.number - b.number);
}

/** What stands between them and their words. */
export type Step =
  | { is: "asking" | "waiting-for-wifi" | "offline" | "writing" }
  /** How much there is of it, from 0 to 1. Of a download in another tab, only that tab knows. */
  | { is: "downloading"; part: number | null }
  | { is: "stopped"; noRoom: boolean };

export type WordsFromSound = {
  /** Whether this device can write them. */
  can: boolean;
  waiting: readonly WordsHere[];
  step: Step;
  /** What became of the words of those that are done: AI Multi, or the page, may not know yet. */
  became: ReadonlyMap<string, RecordingWords>;
  /** The ones it couldn't write. */
  failed: ReadonlySet<string>;
};

const NOTHING: WordsFromSound = { can: false, waiting: [], step: { is: "writing" }, became: new Map(), failed: new Set() };
let shown: WordsFromSound | null = null;
/** The step that write-words.ts is at, when it isn't the one that follows from what's remembered. */
let atStep: Step | null = null;
const done = new Map<string, RecordingWords>();
const failed = new Set<string>();
const listeners = new Set<() => void>();

function stepNow(): Step {
  if (atStep) return atStep;
  const { model } = remembered();
  if (model === "here") return { is: "writing" };
  if (model === "now" || (model === "on-wifi" && isOnWifi())) return { is: "downloading", part: null };
  return { is: model === "on-wifi" ? "waiting-for-wifi" : "asking" };
}

/** Looks at all of it again, and shows it. */
function look() {
  const all = wordsHere();
  const became = new Map(done);
  for (const { id, stage, written } of all) {
    if (stage === "in-note") became.set(id, "WRITTEN");
    else if (stage === "written" && !written) became.set(id, "NONE_HEARD");
  }
  shown = { can: canWriteWords(), waiting: all.filter(({ id }) => !became.has(id)), step: stepNow(), became, failed: new Set(failed) };
  for (const listener of [...listeners]) listener();
}

/** Another tab wrote, downloaded or asked. */
function onStorage({ key }: StorageEvent) {
  if (key !== null && key !== KEY && !key.includes(`:${wordsBox("")}`)) return;
  look();
  // In case that tab goes away in the middle.
  writeWaitingWords();
}

function subscribe(listener: () => void) {
  if (listeners.size === 0) {
    window.addEventListener("storage", onStorage);
    // Nobody listened to the other tabs until now.
    shown = null;
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) window.removeEventListener("storage", onStorage);
  };
}

function getShown() {
  if (!shown) look();
  return shown!;
}

export function useWordsFromSound() {
  return useSyncExternalStore(subscribe, getShown, () => NOTHING);
}

/** Whether the words of a note's recordings are being written, and whether they'll take the place of its name. */
export function wordsComing({ waiting, step }: WordsFromSound, noteId: string) {
  const ofNote = waiting.filter((words) => words.noteId === noteId);
  return { isWriting: ofNote.length > 0 && step.is === "writing", isNamed: ofNote.some(({ isNamed }) => isNamed) };
}

/** Puts the work at a step of its own, or with null back at the one that follows from what's remembered. */
export function goToStep(step: Step | null) {
  atStep = step;
  look();
}

/** Whether the model's download stopped on this page, and nobody asked for it again. */
export const hasStopped = () => atStep?.is === "stopped";

export function changeWords(id: string, change: Partial<KeptWords>) {
  const words = readDraft(wordsBox(id), keptWords);
  // Its recording was deleted meanwhile, or someone said "Not now".
  if (!words) return false;
  keepDraft(wordsBox(id), { ...words, ...change });
  look();
  return true;
}

/** Nothing more is to be done for a recording's words. With `became`, they're all there. */
export function dropWords(id: string, became: RecordingWords | "failed" | null = null) {
  if (!became && !readDraft(wordsBox(id), keptWords)) return;
  if (became === "failed") failed.add(id);
  else if (became) done.set(id, became);
  dropDraft(wordsBox(id));
  look();
}

// ---------------------------------------------------------------------------
// What people ask for

const load = () => import("@/lib/voice-notes/write-words");

/** Goes on with whatever waits: when it was just asked for, when its note opens, and on any page that finds some left. */
export function writeWaitingWords() {
  if (wordsHere().length === 0) return;
  load().then(
    ({ goOn }) => goOn(),
    // Without a connection, this part of the app may not be here.
    () => goToStep({ is: "offline" }),
  );
}

/** Asks for the words of a recording that's kept in this browser. */
export function askForWords(id: string, words: Pick<KeptWords, "noteId" | "number" | "time" | "before" | "partly" | "isNamed">) {
  failed.delete(id);
  keepDraft(wordsBox(id), { ...words, language: navigator.language, written: "", upTo: 0, stage: "writing" } satisfies KeptWords);
  look();
  writeWaitingWords();
}

/** What someone says about the model's download. After "not-now", nothing waits for it any more. */
export function answerDownload(model: "now" | "on-wifi" | "not-now") {
  atStep = null;
  if (model === "not-now") for (const { id, stage } of wordsHere()) if (stage === "writing") dropDraft(wordsBox(id));
  remember({ model });
  if (model !== "not-now") return writeWaitingWords();
  load().then(
    ({ forgetDownload }) => forgetDownload(),
    // It never came, so nothing was downloading.
    () => undefined,
  );
}

/** Gets the code that writes them, where the model is already: so it's there without a connection too. */
export function getWriterAhead() {
  if (remembered().model === "here") load().catch(() => undefined);
}
