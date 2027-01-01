import type { Page } from "@playwright/test";

type FakeWindow = typeof window & {
  microphone: { asked: number; refuses: string | null; isTaken: boolean; track: MediaStreamTrack | null; volume: GainNode | null };
};

/**
 * Gives the pages that open from now on a microphone with a steady tone in it (#784), so no test needs a real one. The
 * browser's own recorder records it.
 */
export async function fakeMicrophone(page: Page) {
  await page.addInitScript(() => {
    const microphone: FakeWindow["microphone"] = { asked: 0, refuses: null, isTaken: false, track: null, volume: null };
    navigator.mediaDevices.getUserMedia = async () => {
      microphone.asked += 1;
      if (microphone.refuses) throw new DOMException("Refused by the test", microphone.refuses);
      const audio = new AudioContext();
      const tone = audio.createOscillator();
      const output = audio.createMediaStreamDestination();
      const { value } = microphone.volume?.gain ?? { value: 1 };
      microphone.volume = audio.createGain();
      microphone.volume.gain.value = value;
      tone.connect(microphone.volume).connect(output);
      tone.start();
      // A real one has sound once a page gets it. Here a browser's first takes a second or two on a busy computer.
      while (!audio.currentTime) await new Promise((resolve) => setTimeout(resolve, 10));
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
    /** How loud the tone is, from the first recording on: 1 is as loud as can be. */
    setVolume: (loudness: number) =>
      page.evaluate((value) => {
        const { microphone } = window as FakeWindow;
        microphone.volume ??= new AudioContext().createGain();
        microphone.volume.gain.value = value;
      }, loudness),
    unplug: () => page.evaluate(() => (window as FakeWindow).microphone.track?.stop()),
    isOn: () => page.evaluate(() => (window as FakeWindow).microphone.track?.readyState === "live"),
  };
}
