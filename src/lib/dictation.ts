import { loudness, type Recognizer } from "@/lib/dictation-core";

type SpeechWindow = typeof window & { SpeechRecognition?: new () => Recognizer; webkitSpeechRecognition?: new () => Recognizer };

export function isTouchScreen() {
  return window.matchMedia("(pointer: coarse)").matches;
}

/** The app was installed, so its window has no address bar. */
export function isInstalledApp() {
  return window.matchMedia("(display-mode: standalone)").matches;
}

/** The browser's recognizer, which Safari and Chrome before version 139 have under a prefixed name. */
function recognition() {
  const { SpeechRecognition, webkitSpeechRecognition } = window as SpeechWindow;
  return SpeechRecognition ?? webkitSpeechRecognition;
}

/** Whether this browser turns speech into text. */
export const hasRecognizer = () => Boolean(recognition());

/** Null in a browser without one. */
export function createRecognizer(): Recognizer | null {
  const Recognition = recognition();
  if (!Recognition) return null;
  const recognizer = new Recognition();
  // Otherwise Chrome on a computer takes half a second of silence for the end, which cuts people off
  // as they think. On a phone the pause is the system's, and there Android's recognizer would give
  // each guess as one more result, so words would repeat.
  recognizer.continuous = !isTouchScreen();
  return recognizer;
}

/** How often the bars of a sound wave follow the sound. They ease from one height to the next. */
const LEVEL_MS = 60;

/** Tells `onLevel` how loud the sound of a microphone is, from 0 to 1, until what it returns is called. The sound stays in the page. */
export function soundLevel(sound: MediaStream, onLevel: (level: number) => void) {
  const context = new AudioContext();
  const analyser = context.createAnalyser();
  context.createMediaStreamSource(sound).connect(analyser);
  const samples = new Float32Array(analyser.fftSize);
  const timer = window.setInterval(() => {
    analyser.getFloatTimeDomainData(samples);
    onLevel(loudness(samples));
  }, LEVEL_MS);
  return () => {
    window.clearInterval(timer);
    void context.close();
  };
}

/**
 * Whether the page can hear the microphone while the recognizer listens. Only Chrome and Edge on a computer let it: on a
 * phone the second one to listen cuts the first one off, and elsewhere the browser would ask for the microphone twice.
 */
export function hearsBesideRecognizer() {
  const { userAgentData } = navigator as Navigator & { userAgentData?: { mobile: boolean } };
  return Boolean(userAgentData && !userAgentData.mobile && !isTouchScreen());
}

/**
 * Tells `onLevel` how loud the person speaks, from 0 to 1, until it's stopped. Where the page can't hear them
 * (`hearsBesideRecognizer`), `onLevel` gets nothing, and the panel moves with the words.
 */
export function followLevel(onLevel: (level: number) => void) {
  if (!hearsBesideRecognizer()) return () => {};

  let stopped = false;
  let letGo = () => {};
  void (async () => {
    try {
      // The recognizer has it by now, so this never asks the person again.
      if ((await navigator.permissions.query({ name: "microphone" })).state !== "granted") return;
      const sound = await navigator.mediaDevices.getUserMedia({ audio: true });
      const stopLevel = soundLevel(sound, onLevel);
      letGo = () => {
        stopLevel();
        sound.getTracks().forEach((track) => track.stop());
      };
      if (stopped) letGo();
    } catch {
      // No sound level then; the recognizer listens all the same.
    }
  })();
  return () => {
    stopped = true;
    letGo();
  };
}
