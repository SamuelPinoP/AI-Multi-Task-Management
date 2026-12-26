import type { Page } from "@playwright/test";

type Handler<Event = void> = ((event: Event) => void) | null;

type FakeWindow = typeof window & {
  speech: {
    /** What was asked of the browser, such as "start". */
    calls: string[];
    /** The recognizer in use, or the last one. */
    now: {
      lang: string;
      onaudiostart: Handler;
      onresult: Handler<{ results: ({ transcript: string }[] & { isFinal: boolean })[] }>;
      onerror: Handler<{ error: string }>;
      onend: Handler;
    } | null;
  };
};

/**
 * Gives the pages that open from now on a speech recognizer that hears what the test says (#781), so
 * no test needs a microphone or sends sound anywhere. The browsers' own, which Chromium has too, is gone.
 */
export async function fakeSpeech(page: Page) {
  await page.addInitScript(() => {
    const speech: FakeWindow["speech"] = { calls: [], now: null };
    class SpeechRecognition {
      lang = "";
      onaudiostart = null;
      onresult = null;
      onerror = null;
      onend = null;
      start() {
        speech.calls.push("start");
        speech.now = this;
      }
      stop() {
        speech.calls.push("stop");
      }
      abort() {
        speech.calls.push("abort");
      }
    }
    Object.assign(window, { speech, SpeechRecognition, webkitSpeechRecognition: SpeechRecognition });
  });

  return {
    /** The microphone is on. */
    turnOn: () => page.evaluate(() => (window as FakeWindow).speech.now?.onaudiostart?.()),
    /** What was heard so far, in pieces: `sure` ones first, then what may still change. */
    hear: (changing: string, sure = "") =>
      page.evaluate(
        ([words, final]) => {
          const result = (transcript: string, isFinal: boolean) => Object.assign([{ transcript }], { isFinal });
          (window as FakeWindow).speech.now?.onresult?.({ results: [...(final ? [result(final, true)] : []), ...(words ? [result(words, false)] : [])] });
        },
        [changing, sure],
      ),
    fail: (error: string) => page.evaluate((code) => (window as FakeWindow).speech.now?.onerror?.({ error: code }), error),
    /** It stopped listening: after Stop, or by itself after a pause. */
    end: () => page.evaluate(() => (window as FakeWindow).speech.now?.onend?.()),
    calls: () => page.evaluate(() => (window as FakeWindow).speech.calls),
    language: () => page.evaluate(() => (window as FakeWindow).speech.now?.lang),
  };
}

/** Takes speech recognition away from the pages that open from now on, as in a browser without it. */
export async function withoutSpeech(page: Page) {
  await page.addInitScript(() => {
    for (const name of ["SpeechRecognition", "webkitSpeechRecognition"]) Reflect.deleteProperty(window, name);
  });
}
