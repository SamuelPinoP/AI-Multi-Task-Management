// Kept free of browser globals so it can be unit tested with plain Node.

/**
 * Speech to text for the AI's message box (#781), a note and New task's description (#796): what was
 * heard, what the listening panel shows, when listening ends, and how the words fit in a text. The
 * browser turns the speech into text (`dictation.ts` brings its recognizer). The words and rules are
 * the Android app's (SamuelPinoP/Multi, `ui/voice`), so both say and do the same.
 */

type RecognizerResult = ArrayLike<{ transcript: string }> & { isFinal: boolean };

/** What's used here of the browser's SpeechRecognition, which TypeScript doesn't describe. */
export type Recognizer = {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  /** Commas and periods nobody said out loud: Chrome and Edge, from version 151. */
  unspokenPunctuation?: boolean;
  onaudiostart: (() => void) | null;
  onresult: ((event: { results: ArrayLike<RecognizerResult> }) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
};

/** What the listening panel shows. */
export type Listening = {
  /** The microphone is on. Before that, the browser may be asking the person for it. */
  on: boolean;
  /** What was heard so far. */
  words: string;
  /** How many characters at the start of `words` are sure. The rest may still change. */
  settled: number;
};

export const STARTING: Listening = { on: false, words: "", settled: 0 };

/** Why listening ended without words. */
export type DictationProblem = "nothing-heard" | "not-allowed" | "turned-off" | "offline" | "no-answer" | "language" | "microphone" | "other";

/** How listening ended: with words, with a problem, or with neither, when the person cancelled it. */
export type Heard = { words: string } | { problem: DictationProblem } | null;

export type Dictation = {
  /** Ends it and keeps what was heard. Before the microphone is on, there's nothing to keep. */
  stop: () => void;
  /** Ends it and drops what was heard. */
  cancel: () => void;
  /** The page goes away: keeps what was heard, without waiting for the last words or saying that there are none. */
  leave: () => void;
};

/** A pause this long after the latest words ends the listening. A phone's recognizer often ends it sooner by itself. */
export const PAUSE_MS = 2_500;
/** So does nothing said for this long. Chrome says it after 8 seconds by itself, and Safari may never. */
export const SILENCE_MS = 10_000;
/** After Stop, how long the recognizer has to settle the last words. Some versions of Safari on an iPhone never do. */
export const LAST_WORDS_MS = 2_000;

/** The words in the results, in one line, as the recognizer wrote them. */
export function heardIn(results: ArrayLike<RecognizerResult>, onlyFinal = false) {
  return Array.from(results)
    .filter((result) => result.isFinal || !onlyFinal)
    .map((result) => result[0]?.transcript ?? "")
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
}

function withCapital(words: string, lang: string) {
  const [first = ""] = words;
  return first.toLocaleUpperCase(lang) + words.slice(first.length);
}

/** The results as they go into the message box: in one line, starting with a capital. */
export function wordsOf(results: ArrayLike<RecognizerResult>, lang: string, onlyFinal = false) {
  return withCapital(heardIn(results, onlyFinal), lang);
}

/**
 * What to type for `words` at the cursor of `text`, over what's marked from `start` to `end`, and where the cursor goes
 * then: right after them. A space keeps them apart from the text on either side, and they get a capital where a sentence starts.
 */
export function dictate(text: string, start: number, end: number, words: string, lang: string) {
  const before = text.slice(0, start);
  const written = before.trimEnd();
  const gap = before.slice(written.length);
  const startsSentence = !written || /[.!?]$/.test(written) || gap.includes("\n");
  const inserted = (before && !gap ? " " : "") + (startsSentence ? withCapital(words, lang) : words);
  const goesOn = /^[^\s.,;:!?)\]}…]/.test(text.slice(end));
  return { typed: goesOn ? `${inserted} ` : inserted, cursor: start + inserted.length };
}

/** The end of `words`, for a panel with room for a few lines: at most `max` characters, from the start of a word, after "…". */
export function latestWords(words: string, max = 120) {
  if (words.length <= max) return words;
  const end = words.slice(-max);
  return `…${end.slice(end.indexOf(" ") + 1)}`;
}

/** How many characters of `words` the recognizer seems sure of: the whole words at the start that it had already `before`. */
export function settledIn(before: string, words: string) {
  let same = 0;
  while (same < words.length && words[same] === before[same]) same += 1;
  return same === words.length || words[same] === " " ? same : words.lastIndexOf(" ", same) + 1;
}

/** Words that may still change, as they show while the person speaks: "…" takes the place of the period some recognizers put after each guess. */
export function stillChanging(words: string) {
  return `${words.replace(/[.…]+$/, "")}…`;
}

/** Why the recognizer gave up, from its error's code. */
export function problemOf(error: string, online: boolean): DictationProblem {
  switch (error) {
    case "no-speech":
      return "nothing-heard";
    case "not-allowed":
      return "not-allowed";
    case "service-not-allowed":
      return "turned-off";
    case "network":
      return online ? "no-answer" : "offline";
    case "language-not-supported":
      return "language";
    case "audio-capture":
      return "microphone";
    default:
      return "other";
  }
}

/** What to tell the person. The words are the Android app's, but for where a browser keeps its settings. */
export function dictationMessage(problem: DictationProblem, { touch, installed }: { touch: boolean; installed: boolean }) {
  switch (problem) {
    case "nothing-heard":
      return `Didn't catch that. ${touch ? "Tap" : "Click"} the microphone and try again.`;
    case "not-allowed":
      return installed
        ? "AI Multi can't use the microphone. Allow it in the app's settings, then try again."
        : "AI Multi can't use the microphone. Allow it from the icon beside the page's address, then try again.";
    case "turned-off":
      return "Speech to text is turned off in this browser or on this device. Turn it on in the settings, then try again.";
    case "offline":
      return "Speech to text needs a connection in this browser. Try again online.";
    case "no-answer":
      return "This browser's speech to text didn't answer. Try again, or type instead.";
    case "language":
      return "Speech to text isn't available in your browser's language.";
    case "microphone":
      return "The microphone didn't work. Try again.";
    case "other":
      return "Speech to text stopped. Try again.";
  }
}

/** How loud a moment of sound is, from 0 to 1: its strength in decibels, from a quiet room (−50) to a loud voice (−15). */
export function loudness(samples: ArrayLike<number>) {
  let sum = 0;
  for (let index = 0; index < samples.length; index += 1) sum += samples[index] ** 2;
  const decibels = 10 * Math.log10(sum / samples.length);
  return Math.min(1, Math.max(0, (decibels + 50) / 35)) || 0;
}

/** The one that listens, or did last. */
let latest: Dictation | null = null;

/**
 * Listens until the person stops it, cancels it or pauses. `onChange` gets what the panel shows, and
 * `onEnd`, once, how it ended. It keeps time itself, because browsers differ in what ends their
 * recognizer, and some say nothing when it stops working. Only one listens at a time: a new one
 * ends the one before, which keeps its words.
 */
export function listen(
  recognizer: Recognizer,
  {
    lang,
    asHeard = false,
    isOnline,
    onChange,
    onEnd,
  }: {
    lang: string;
    /** The words as the recognizer wrote them, for `dictate`. Otherwise they start with a capital. */
    asHeard?: boolean;
    isOnline: () => boolean;
    onChange: (now: Listening) => void;
    onEnd: (heard: Heard) => void;
  },
): Dictation {
  latest?.leave();
  const wordsIn = (results: ArrayLike<RecognizerResult>, onlyFinal?: boolean) => (asHeard ? heardIn(results, onlyFinal) : wordsOf(results, lang, onlyFinal));
  let now = STARTING;
  let stopping = false;
  let ended = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function after(ms: number, then: () => void) {
    clearTimeout(timer);
    timer = setTimeout(then, ms);
  }

  function change(next: Listening) {
    now = next;
    onChange(now);
  }

  function end(heard: Heard) {
    if (ended) return;
    ended = true;
    clearTimeout(timer);
    recognizer.onaudiostart = recognizer.onresult = recognizer.onerror = recognizer.onend = null;
    // Lets go of the microphone. When the recognizer has ended by itself, this does nothing.
    recognizer.abort();
    onEnd(heard);
  }

  /** Ends with the words, or with why there are none. */
  const finish = (problem: DictationProblem) => end(now.words ? { words: now.words } : { problem });

  function stop() {
    if (!now.on) return end(null);
    // Stop again: the person doesn't want to wait for the last words.
    if (stopping) return finish("nothing-heard");
    stopping = true;
    recognizer.stop();
    after(LAST_WORDS_MS, () => finish("nothing-heard"));
  }

  recognizer.onaudiostart = () => {
    if (now.on) return;
    change({ ...now, on: true });
    after(SILENCE_MS, () => finish("nothing-heard"));
  };
  recognizer.onresult = ({ results }) => {
    const words = wordsIn(results);
    if (!words) return;
    // The same words again, as when the recognizer is sure of them, are part of the pause.
    if (words !== now.words && !stopping) after(PAUSE_MS, stop);
    change({ on: true, words, settled: Math.max(settledIn(now.words, words), wordsIn(results, true).length) });
  };
  recognizer.onerror = ({ error }) => finish(problemOf(error, isOnline()));
  recognizer.onend = () => finish(now.on ? "nothing-heard" : "other");

  recognizer.lang = lang;
  recognizer.interimResults = true;
  if ("unspokenPunctuation" in recognizer) recognizer.unspokenPunctuation = true;
  try {
    recognizer.start();
  } catch {
    // After this returns, as with every other way it ends.
    queueMicrotask(() => end({ problem: "other" }));
  }

  latest = { stop, cancel: () => end(null), leave: () => end(now.words ? { words: now.words } : null) };
  return latest;
}
