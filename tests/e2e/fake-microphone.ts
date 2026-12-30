import type { Page } from "@playwright/test";

type FakeWindow = typeof window & {
  microphone: { asked: number; refuses: string | null; isTaken: boolean; track: MediaStreamTrack | null };
};

/**
 * Gives the pages that open from now on a microphone with a steady tone in it (#784), so no test needs a real one. The
 * browser's own recorder records it.
 */
export async function fakeMicrophone(page: Page) {
  await page.addInitScript(() => {
    const microphone: FakeWindow["microphone"] = { asked: 0, refuses: null, isTaken: false, track: null };
    navigator.mediaDevices.getUserMedia = async () => {
      microphone.asked += 1;
      if (microphone.refuses) throw new DOMException("Refused by the test", microphone.refuses);
      const audio = new AudioContext();
      const tone = audio.createOscillator();
      const output = audio.createMediaStreamDestination();
      tone.connect(output);
      tone.start();
      const [track] = output.stream.getAudioTracks();
      Object.defineProperty(track, "muted", { get: () => microphone.isTaken });
      microphone.track = track;
      return output.stream;
    };
    Object.assign(window, { microphone });
  });

  return {
    /** How many times a page asked for it since it opened. */
    asked: () => page.evaluate(() => (window as FakeWindow).microphone.asked),
    /** The next ones to ask don't get it: "NotAllowedError" is a person who refused, and null lets them again. */
    refuse: (error: string | null) =>
      page.evaluate((name) => {
        (window as FakeWindow).microphone.refuses = name;
      }, error),
    /** A call or another app has it, or gives it back. */
    take: (isTaken: boolean) =>
      page.evaluate((taken) => {
        const { microphone } = window as FakeWindow;
        microphone.isTaken = taken;
        microphone.track?.dispatchEvent(new Event(taken ? "mute" : "unmute"));
      }, isTaken),
    unplug: () => page.evaluate(() => (window as FakeWindow).microphone.track?.stop()),
    isOn: () => page.evaluate(() => (window as FakeWindow).microphone.track?.readyState === "live"),
  };
}
