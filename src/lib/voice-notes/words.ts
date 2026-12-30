// Kept free of browser globals so it can be unit tested with plain Node.
import { type DictationProblem, heardIn, LAST_WORDS_MS, problemOf, type Recognizer, settledIn } from "@/lib/dictation-core";
import { joinWords } from "@/lib/voice-notes/core";

/**
 * The words of a voice note while it's made (#784). Unlike the AI's microphone (`listen` in dictation-core.ts), a pause
 * doesn't end it: a recognizer that ends, as each does sooner or later, is started again until the person stops.
 */

/** What was said so far: `changing` can still turn into other words. */
export type WordsSoFar = { said: string; changing: string };

export type WordsListener = {
  /** The microphone goes off until `resume`. */
  pause: () => void;
  resume: () => void;
  /** Ends it. Answers with everything that was said, once the last words are in, or after `within` milliseconds. */
  finish: (within?: number) => Promise<string>;
  /** Ends it at once. */
  cancel: () => void;
};

/** A recognizer that ends this soon without a word didn't end at a pause. */
const TOO_SOON_MS = 1_000;
/** After so many of those in a row it's no use. */
const TOO_SOON_MOST = 3;
/** How long it's left alone after each. */
const TRY_AGAIN_MS = 300;

/** These end it. With any other error, or none, it can listen again. */
const FINAL: readonly DictationProblem[] = ["not-allowed", "turned-off", "offline", "no-answer", "language", "microphone"];

export function listenOn({
  createRecognizer,
  lang,
  isOnline,
  onStart,
  onWords,
  onStopped,
}: {
  createRecognizer: () => Recognizer | null;
  lang: string;
  isOnline: () => boolean;
  /** The microphone is on. */
  onStart: () => void;
  onWords: (words: WordsSoFar) => void;
  /** It can't go on. What was said stays. */
  onStopped: (problem: DictationProblem) => void;
}): WordsListener {
  /** What the recognizers before this one heard. */
  let before = "";
  /** What this one has heard, and how much of it is sure. */
  let heard = "";
  let settled = 0;
  let current: Recognizer | null = null;
  let isPaused = false;
  let isOver = false;
  let tooSoon = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let finished: ((words: string) => void) | null = null;

  function letGo() {
    clearTimeout(timer);
    if (!current) return;
    current.onaudiostart = current.onresult = current.onerror = current.onend = null;
    current.abort();
    current = null;
  }

  /** The recognizer is done: what it heard is sure now. */
  function settle() {
    letGo();
    before = joinWords(before, heard);
    heard = "";
    settled = 0;
  }

  function end() {
    isOver = true;
    settle();
    finished?.(before);
  }

  function ended(problem: DictationProblem | null, startedAt: number) {
    const heardNothing = !heard;
    settle();
    onWords({ said: before, changing: "" });
    if (finished) return end();
    if (isPaused) return;
    tooSoon = heardNothing && Date.now() - startedAt < TOO_SOON_MS ? tooSoon + 1 : 0;
    if ((problem && FINAL.includes(problem)) || tooSoon === TOO_SOON_MOST) {
      end();
      onStopped(problem ?? "other");
    } else if (tooSoon) {
      timer = setTimeout(listen, TRY_AGAIN_MS);
    } else {
      listen();
    }
  }

  function listen() {
    if (isOver || isPaused || current) return;
    const recognizer = createRecognizer();
    const startedAt = Date.now();
    if (!recognizer) return ended("no-answer", startedAt);
    current = recognizer;
    recognizer.onaudiostart = onStart;
    recognizer.onresult = ({ results }) => {
      const words = heardIn(results);
      settled = Math.max(settledIn(heard, words), heardIn(results, true).length);
      heard = words;
      onWords({ said: joinWords(before, heard.slice(0, settled)), changing: heard.slice(settled).trim() });
    };
    recognizer.onerror = ({ error }) => ended(problemOf(error, isOnline()), startedAt);
    recognizer.onend = () => ended(null, startedAt);
    recognizer.lang = lang;
    recognizer.interimResults = true;
    if ("unspokenPunctuation" in recognizer) recognizer.unspokenPunctuation = true;
    try {
      recognizer.start();
    } catch {
      // After this returns, as with every other way it ends.
      queueMicrotask(() => ended("other", startedAt));
    }
  }

  /** Asks the recognizer for its last words. Some never say that they're done. */
  function stop(within: number) {
    clearTimeout(timer);
    if (!current) return false;
    timer = setTimeout(() => ended(null, 0), within);
    current.stop();
    return true;
  }

  listen();
  return {
    pause() {
      isPaused = true;
      stop(LAST_WORDS_MS);
    },
    resume() {
      isPaused = false;
      // One that's still at its last words goes first.
      listen();
    },
    finish: (within = LAST_WORDS_MS) =>
      new Promise((resolve) => {
        finished = resolve;
        if (isOver || !stop(within)) end();
      }),
    cancel() {
      isOver = true;
      letGo();
    },
  };
}
