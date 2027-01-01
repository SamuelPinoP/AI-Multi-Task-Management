import { fileProblem } from "@/lib/attachments/problems";
import { createRecognizer, isInstalledApp, isTouchScreen } from "@/lib/dictation";
import { dictationMessage, type DictationProblem } from "@/lib/dictation-core";
import { isBlank } from "@/lib/note-saver";
import { hold, type Saver } from "@/lib/open-notes";
import { asText, hasOnlyThatName, joinWords, nextRecordingNumber, recordingFileName, recordingHeading, recordingTime, stopwatch, VOICE_NOTE, type Way, withLastWords, withWords } from "@/lib/voice-notes/core";
import { addRecording, type WordsAreIn } from "@/lib/voice-notes/recordings-here";
import { recordSound, type Sound, type SoundRecorder } from "@/lib/voice-notes/sound";
import { listenOn, type WordsListener, type WordsSoFar } from "@/lib/voice-notes/words";
import { askForWords } from "@/lib/voice-notes/words-from-sound";

/** What the page shows of a voice note while it's made. A new object after every change. */
export type RecordingView = {
  /** "taken" while a call or another app has the microphone, and "unsaved" when this browser had no room for it. */
  status: "starting" | "recording" | "paused" | "taken" | "saving" | "unsaved";
  words: WordsSoFar;
  /** Why the words stopped while the recording goes on. */
  wordsStopped: DictationProblem | null;
  /** Why it's "unsaved". */
  problem: string | null;
};

/** The recording is as long as one can be, or the microphone is gone: it's saved all the same. */
export type EndedEarly = "full" | "gone";

export type VoiceRecording = ReturnType<typeof startRecording>;

/**
 * Starts a voice note (#784): the sound with its words, or one of the two. It goes in `saver`'s note once it's saved, where
 * the words of one with the way "later" are written from the sound (#802). None of the functions it's given is called before
 * this returns.
 */
export function startRecording({ way, saver, recordings, before, timeZone, onLevel, onSaved, onFailed }: {
  way: Way;
  saver: Saver;
  /** The recordings that the note has already. */
  recordings: readonly { name: string }[];
  /** What was said before, in the AI's listening panel. It starts the text. */
  before: string;
  timeZone: string | null;
  onLevel: (level: number) => void;
  /** It's in the note, but for its last words, which come by themselves. */
  onSaved: (early: EndedEarly | null) => void;
  /** There's nothing to save. `problem` says why. */
  onFailed: (problem: string) => void;
}) {
  let view: RecordingView = { status: "starting", words: { said: "", changing: "" }, wordsStopped: null, problem: null };
  const listeners = new Set<() => void>();
  let recorder: SoundRecorder | null = null;
  let listener: WordsListener | null = null;
  /** For the words alone. The recorder counts for the sound. */
  const clock = stopwatch();
  let startedAt = new Date();
  let isPaused = false;
  let isTaken = false;
  let isOver = false;
  /** Everything that was said, once the last words are in. */
  let lastWords: Promise<string> | null = null;
  let sound: Sound | null = null;

  function show(change: Partial<RecordingView>) {
    view = { ...view, ...change };
    for (const listener of [...listeners]) listener();
  }

  const showStatus = () => show({ status: isPaused ? "paused" : isTaken ? "taken" : "recording" });

  function end() {
    isOver = true;
    recorder?.cancel();
    listener?.cancel();
  }

  function fail(problem: string) {
    end();
    onFailed(problem);
  }

  const failure = (problem: DictationProblem) => dictationMessage(problem, { touch: isTouchScreen(), installed: isInstalledApp() });

  function listen() {
    listener = listenOn({
      createRecognizer,
      lang: navigator.language,
      isOnline: () => navigator.onLine,
      onStart() {
        if (way !== "words" || view.status !== "starting") return;
        startedAt = new Date();
        clock.run(true);
        showStatus();
      },
      onWords: (words) => show({ words }),
      onStopped(problem) {
        if (way === "both") show({ wordsStopped: problem });
        // What was said is worth keeping.
        else if (view.words.said) void save();
        else fail(failure(problem));
      },
    });
  }

  async function start() {
    if (way === "words") return listen();
    try {
      recorder = await recordSound({
        onLevel,
        onTaken(taken) {
          isTaken = taken;
          if (view.status !== "starting" && view.status !== "saving") showStatus();
        },
        onEnd: (early) => void save(early),
      });
    } catch (error) {
      const { name } = error as { name?: string };
      if (isOver) return;
      if (name === "NotAllowedError") fail(failure("not-allowed"));
      else if (name === "NotFoundError") fail("This device has no microphone.");
      else fail("The microphone didn't work, so nothing was recorded. Try again.");
      return;
    }
    // Closed while the browser asked for the microphone.
    if (isOver) return recorder.cancel();
    startedAt = new Date();
    showStatus();
    // After the sound, so the browser asks for the microphone once.
    if (way === "both") listen();
  }

  function setPaused(paused: boolean) {
    isPaused = paused;
    if (paused) {
      recorder?.pause();
      listener?.pause();
    } else {
      recorder?.resume();
      listener?.resume();
    }
    clock.run(!paused);
    showStatus();
  }

  /** The words as the note's text. `heard` are the ones of this recording. */
  const textOf = (heard: string) => asText(joinWords(before, heard));

  /** Puts the recording's words in the note as they are by now, then the last ones, and says what became of them. */
  async function writeWords(id: string, number: number, wordsAreIn: WordsAreIn) {
    const letGo = hold(saver);
    const put = (content: string) => content !== saver.getView().fields.content && saver.change({ content });
    try {
      const time = recordingTime(startedAt, timeZone);
      const heading = recordingHeading(number, time, saver.getView().fields.content);
      const soFar = textOf(joinWords(view.words.said, view.words.changing));
      if (way === "later") askForWords(id, { noteId: saver.id, number, time, before: soFar, partly: soFar, isNamed: !soFar && hasOnlyThatName(saver.getView().fields) });
      put(withWords(saver.getView().fields.content, soFar, heading));
      const heard = (await lastWords) ?? "";
      const partly = textOf(heard);
      put(withLastWords(saver.getView().fields.content, soFar, partly, heading));
      // AI Multi keeps no note without a title or text.
      if (isBlank(saver.getView().fields)) saver.change({ title: VOICE_NOTE });
      const missing = view.wordsStopped === null ? null : heard ? "some-missing" : "missing";
      const listened = way === "both" && !missing;
      await wordsAreIn({ words: listened ? (heard ? "WRITTEN" : "NONE_HEARD") : "PENDING", missing, before: textOf(""), partly });
    } catch (error) {
      console.error("A recording's words weren't finished:", error);
    } finally {
      void letGo();
    }
  }

  async function save(early: EndedEarly | null = null) {
    if (isOver || view.status === "starting" || view.status === "saving") return;
    show({ status: "saving", problem: null });
    clock.run(false);
    lastWords ??= listener?.finish() ?? Promise.resolve("");

    if (way === "words") {
      const text = textOf(await lastWords);
      if (isOver) return;
      if (!text) return fail("Didn't catch anything, so there's no note. Try again.");
      saver.change({ content: withWords(saver.getView().fields.content, text) });
      end();
      return onSaved(null);
    }

    sound ??= (await recorder?.stop()) ?? null;
    if (isOver) return;
    if (!sound) return fail("That was too short to keep. Record a little longer.");
    const { stored, fields } = saver.getView();
    const id = crypto.randomUUID();
    const number = nextRecordingNumber(recordings, fields.content);
    let wordsAreIn: WordsAreIn;
    try {
      wordsAreIn = await addRecording({
        id,
        noteId: saver.id,
        newIn: stored ? null : fields.projectId,
        name: recordingFileName(number, sound.extension),
        sound: sound.file,
        seconds: sound.seconds,
        madeAt: startedAt.toISOString(),
      });
    } catch (error) {
      const isFull = fileProblem(error).reason === "full";
      if (!isFull) console.error("Keeping a recording failed:", error);
      // It's still in this page, so it can be saved again.
      const problem = isFull ? "There's no room for the recording in this browser. Free some space on this device, then try again." : "The recording couldn't be saved. Try again.";
      return show({ status: "unsaved", problem });
    }
    isOver = true;
    void writeWords(id, number, wordsAreIn);
    onSaved(early);
  }

  queueMicrotask(() => void start());
  return {
    way,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getView: () => view,
    /** How long it has gone on, in milliseconds, without its pauses. */
    elapsed: () => (recorder ?? clock).elapsed(),
    pause: () => setPaused(true),
    resume: () => setPaused(false),
    save: () => void save(),
    /** Drops it. One that's saved, or about to be, stays. */
    discard() {
      if (!isOver && view.status !== "saving") end();
    },
  };
}
