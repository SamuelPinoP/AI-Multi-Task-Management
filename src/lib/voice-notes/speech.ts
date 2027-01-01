// Kept free of browser globals so it can be unit tested with plain Node.

/**
 * The rules for writing a recording's words from its sound (#802). The speech model, Whisper, hears 30 seconds at a time and
 * always answers something, so this says where a longer recording is cut, when nobody spoke, and when the model goes round in
 * circles. speech-worker.ts runs the model with them.
 */

/** How many samples of sound the model hears in a second. */
export const SAMPLE_RATE = 16_000;
/** The most it hears at once. */
export const WINDOW = 30 * SAMPLE_RATE;
/** A longer recording is cut in the last part of that, where it's quietest. */
const CUT_WITHIN = 10 * SAMPLE_RATE;
/** A fiftieth of a second, and how many of them on each side make a pause between words rather than one inside a word. */
const FRAME = SAMPLE_RATE / 50;
const PAUSE_SIDE = 6;

function energyAt(samples: Float32Array, from: number, count: number) {
  let sum = 0;
  for (let index = from; index < from + count; index += 1) sum += samples[index] ** 2;
  return sum;
}

/** Where to end what the model hears next: in a pause, so that no word is cut in two. */
export function windowEnd(samples: Float32Array) {
  if (samples.length <= WINDOW) return samples.length;
  const first = WINDOW - CUT_WITHIN;
  const frames = Array.from({ length: CUT_WITHIN / FRAME }, (_, index) => energyAt(samples, first + index * FRAME, FRAME));
  let quietest = PAUSE_SIDE;
  let least = Infinity;
  for (let index = PAUSE_SIDE; index < frames.length - PAUSE_SIDE; index += 1) {
    const around = frames.slice(index - PAUSE_SIDE, index + PAUSE_SIDE + 1).reduce((sum, energy) => sum + energy, 0);
    // Of pauses that are as quiet, the last one: then the model has the least to do.
    if (around > least) continue;
    least = around;
    quietest = index;
  }
  return first + quietest * FRAME + FRAME / 2;
}

/** Nothing this quiet, for a tenth of a second at its loudest, is a voice: 60 dB below the loudest a file can hold. */
const QUIETEST_VOICE = 0.001;

/** Whether there's no sound in it to listen to, as when the microphone was muted. Saves the time the model takes. */
export function isSilent(samples: Float32Array) {
  const length = SAMPLE_RATE / 10;
  for (let from = 0; from < samples.length; from += length) {
    const count = Math.min(length, samples.length - from);
    if (energyAt(samples, from, count) / count > QUIETEST_VOICE ** 2) return false;
  }
  return true;
}

/** How sure the model is that nobody speaks, from 0 to 1, and of the words it wrote all the same: 0 is certain, and lower is less. */
export type Doubt = { noSpeech: number; confidence: number };

/**
 * Whether what the model wrote is invented. Of silence and noise it writes "you" or a whole sentence, and it's often as sure
 * of those as of what someone said, so its own sign that nobody speaks decides. In the sounds tried, that was 0.7 and more
 * without a voice, and 0.2 at most with one, also in loud noise.
 */
export function isInvented({ noSpeech, confidence }: Doubt) {
  return noSpeech > 0.6 || (noSpeech > 0.4 && confidence < -1);
}

/** Words that come again and again in a row are the model's when there are this many of them, in tokens, and this many times. */
const LOOP_TOKENS = 12;
const LOOP_TIMES = 3;

/** How many tokens long the part is that `tokens` end with several times in a row, or 0 when they don't. */
export function loopIn(tokens: readonly number[]) {
  for (let length = 1; length * LOOP_TIMES <= tokens.length; length += 1) {
    let same = 0;
    while (same < tokens.length - length && tokens.at(-1 - same) === tokens.at(-1 - same - length)) same += 1;
    // The first of them has nothing before it to be the same as.
    if (same + length >= Math.max(LOOP_TOKENS, length * LOOP_TIMES)) return length;
  }
  return 0;
}

/** `tokens` with each loop once. */
export function withoutLoops(tokens: readonly number[]) {
  const kept: number[] = [];
  for (const token of tokens) {
    kept.push(token);
    const length = loopIn(kept);
    if (!length) continue;
    while (kept.length > length && kept.at(-1) === kept.at(-1 - length)) kept.pop();
  }
  return kept;
}

/** The languages the model writes, by its own names for them. */
const LANGUAGES = new Set(
  "en zh de es ru ko fr ja pt tr pl ca nl ar sv it id hi fi vi he uk el ms cs ro da hu ta no th ur hr bg lt la mi ml cy sk te fa lv bn sr az sl kn et mk br eu is hy ne mn bs kk sq sw gl mr pa si km sn yo so af oc ka be tg sd gu am yi lo uz fo ht ps tk nn mt sa lb my bo tl mg as tt haw ln ha ba jw su".split(" "),
);
/** The ones that browsers name otherwise. */
const NAMED: Record<string, string> = { nb: "no", fil: "tl", jv: "jw" };
/** The ones written without spaces between words. */
const UNSPACED = new Set(["zh", "ja", "th", "lo", "my", "km", "bo"]);

/** The model's name for a browser's language, such as "pt" for "pt-BR", or null when it doesn't write that one. */
export function speechLanguage(browsers: string) {
  let language: string;
  try {
    ({ language } = new Intl.Locale(browsers));
  } catch {
    return null;
  }
  const name = NAMED[language] ?? language;
  return LANGUAGES.has(name) ? name : null;
}

/** What was written so far, with what was heard next. */
export function joinHeard(written: string, heard: string, language: string) {
  return [written, heard.trim()].filter(Boolean).join(UNSPACED.has(speechLanguage(language) ?? "") ? "" : " ");
}
