"use client";

/**
 * The recording page (#784), which every "Voice note" button opens: the time, how loud the person speaks and the words as
 * they're said, or first the choice between the sound and the words in a browser that can't do both. The Android app has the
 * same page (SamuelPinoP/Multi#905). It covers the screen on a phone and a tablet, and it's a pop-up on a computer.
 * src/lib/voice-notes/voice-recording.ts records.
 */

import * as DialogPrimitive from "@radix-ui/react-dialog";
import { AlignLeft, ArrowLeft, AudioLines, Mic, MicOff, Pause, RotateCw, Square, Trash2, X, type LucideIcon } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useEffectEvent, useId, useRef, useState, useSyncExternalStore, type ReactNode, type Ref, type RefObject } from "react";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { barButtonClass } from "@/components/top-bar";
import { DialogOverlay } from "@/components/ui/dialog";
import { keepToastsAbove, toast } from "@/components/ui/toaster";
import { useUserTimeZone } from "@/components/user-time-zone";
import { canKeepFiles } from "@/lib/attachments/device-files";
import { formatDuration } from "@/lib/attachments/display";
import { cn } from "@/lib/cn";
import { hasRecognizer, hearsBesideRecognizer, isTouchScreen } from "@/lib/dictation";
import { stillChanging } from "@/lib/dictation-core";
import { giveKeyboardTo } from "@/lib/give-keyboard";
import { openNotePath } from "@/lib/note-page";
import { hold, isOpen, saverFor, saverOf, whenOpen, type Saver } from "@/lib/open-notes";
import { useWideScreen } from "@/lib/use-wide-screen";
import { aboutWay, asText, ASKS_FROM_MS, joinWords, spokenDuration, waysToRecord, wordsStoppedText, type Way } from "@/lib/voice-notes/core";
import { canRecordSound } from "@/lib/voice-notes/sound";
import { startRecording, type EndedEarly, type RecordingView, type VoiceRecording } from "@/lib/voice-notes/voice-recording";
import { uncoverPage, type NewVoiceNote } from "@/lib/workspace-events";
import { setLevel, SoundWave } from "./sound-wave";

/** Where this browser remembers the choice between the sound and the words. */
const WAY_KEY = "ai-multi-voice-note-way";
/** The page stays this long, at most, while the new note opens under it. */
const OPENS_WITHIN_MS = 10_000;

const wordsClass = "text-[1.125rem] leading-7 wrap-anywhere";

function waysHere() {
  return waysToRecord({ records: canRecordSound() && canKeepFiles(), writes: hasRecognizer(), atOnce: hearsBesideRecognizer() });
}

function lastWay(ways: readonly Way[]) {
  try {
    const last = window.localStorage.getItem(WAY_KEY);
    return ways.find((way) => way === last) ?? ways[0] ?? null;
  } catch {
    return ways[0] ?? null;
  }
}

/** A new note, which AI Multi doesn't have yet. */
function newNote() {
  const saver = saverFor(crypto.randomUUID(), null, null);
  // What this browser keeps of it from now on is this one's own, and nothing to restore.
  saver.enter(null);
  return saver;
}

/**
 * On a phone and a tablet the page is a step in the browser's history, with the same address, so Back closes it. `onBack`
 * answers whether it closed.
 */
function useBackCloses(onBack: () => boolean) {
  const wide = useWideScreen();
  /** Whether the step is there. It says so itself: the router can write over what's kept with a step. */
  const isStep = useRef(false);
  const isOver = useRef(false);

  const addStep = () => {
    window.history.pushState({ voiceNote: true }, "");
    isStep.current = true;
  };
  const start = useEffectEvent(() => {
    if (!wide && !isStep.current) addStep();
  });
  const wentBack = useEffectEvent(() => {
    if (isOver.current || !isStep.current) return;
    isStep.current = false;
    if (!onBack()) addStep();
  });
  useEffect(() => {
    start();
    const onPopState = () => wentBack();
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  /** The page closes. Answers whether its step is still there, for what opens next to take its place. */
  return () => {
    isOver.current = true;
    return isStep.current;
  };
}

/** Keeps a phone's screen on: once it goes off, many stop the microphone. */
function useScreenStaysOn(on: boolean) {
  useEffect(() => {
    if (!on || !isTouchScreen() || !("wakeLock" in navigator)) return;
    let lock: WakeLockSentinel | null = null;
    let isOver = false;
    const ask = async () => {
      if (document.hidden) return;
      try {
        const got = await navigator.wakeLock.request("screen");
        if (isOver) void got.release();
        else lock = got;
      } catch {
        // Not with a low battery.
      }
    };
    void ask();
    // The browser lets go of it whenever the page is hidden.
    document.addEventListener("visibilitychange", ask);
    return () => {
      isOver = true;
      document.removeEventListener("visibilitychange", ask);
      void lock?.release();
    };
  }, [on]);
}

export function RecordingPage({ voiceNote, byKeyboard, onClose }: {
  voiceNote: NewVoiceNote;
  /** The button that opened it was pressed with a key. */
  byKeyboard: boolean;
  onClose: () => void;
}) {
  const { note, words: before, onClosed } = voiceNote;
  const router = useRouter();
  const timeZone = useUserTimeZone();
  /** The one that writes the note it's for. The note is open under this page. */
  const [target] = useState(() => note && saverOf(note.id));
  const [ways] = useState(waysHere);
  const [way, setWay] = useState(() => lastWay(ways));
  const [recording, setRecording] = useState<VoiceRecording | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [isAsking, setIsAsking] = useState(false);
  /** A new note is opening under this page. */
  const [isOpening, setIsOpening] = useState(false);
  const wave = useRef<HTMLSpanElement>(null);
  const mainButton = useRef<HTMLButtonElement>(null);

  const endStep = useBackCloses(() => leave());

  function close() {
    const isStep = endStep();
    onClose();
    if (isStep) window.history.back();
  }

  function discard() {
    recording?.discard();
    close();
  }

  /** Closes the page, which discards what it records: more than a few seconds not without asking. Answers whether it closed. */
  function leave() {
    if (isOpening || recording?.getView().status === "saving") return false;
    if (recording && (before || recording.elapsed() >= ASKS_FROM_MS)) {
      setIsAsking(true);
      return false;
    }
    discard();
    return true;
  }

  async function onSaved(saver: Saver, early: EndedEarly | null) {
    setIsAsking(false);
    if (early === "full") toast.info("This recording is as long as one can be, so it was saved.");
    if (early === "gone") toast.info("The microphone went away, so the recording was saved.");
    // Its note is right below, unless Back took a computer's page away from it.
    if (isOpen(saver.id)) return close();
    const opened = whenOpen(saver.id);
    // Until then nothing else has what's in it.
    void opened.then(hold(saver));
    const isOnNotes = window.location.pathname === "/notes";
    if (!isOnNotes && !navigator.onLine) {
      toast.info("The voice note is kept in this browser", { description: "It goes to your notes once there's a connection." });
      return close();
    }
    setIsOpening(true);
    uncoverPage();
    const path = openNotePath(saver.id, { isNew: !saver.getView().stored });
    const isStep = endStep();
    // On a phone it takes this page's place, so Back goes to where the voice note was started from.
    if (isOnNotes) window.history.replaceState({ overList: isStep }, "", path);
    else if (isStep) router.replace(path);
    else router.push(path);
    await Promise.race([opened, new Promise((resolve) => setTimeout(resolve, OPENS_WITHIN_MS))]);
    onClose();
  }

  function record(chosen: Way) {
    const saver = target ?? newNote();
    setProblem(null);
    setRecording(
      startRecording({
        way: chosen,
        saver,
        recordings: note?.recordings ?? [],
        before,
        timeZone,
        onLevel: (level) => setLevel(wave.current, level),
        onSaved: (early) => void onSaved(saver, early),
        onFailed(why) {
          setIsAsking(false);
          setRecording(null);
          setProblem(why);
        },
      }),
    );
  }

  // With one way to make a voice note there's nothing to ask first.
  const start = useEffectEvent(() => {
    if (ways.length === 1) record(ways[0]);
  });
  const stop = useEffectEvent(() => recording?.discard());
  useEffect(() => {
    let isOver = false;
    queueMicrotask(() => {
      if (!isOver) start();
    });
    return () => {
      isOver = true;
      stop();
    };
  }, []);

  function choose(chosen: Way) {
    setWay(chosen);
    try {
      window.localStorage.setItem(WAY_KEY, chosen);
    } catch {
      // A private window: it's asked again next time.
    }
  }

  // The main button has the keyboard.
  const isRecording = recording !== null;
  const takeKeyboard = () => giveKeyboardTo(mainButton.current, byKeyboard);
  const onSwitch = useEffectEvent(() => takeKeyboard());
  useEffect(() => onSwitch(), [isRecording]);

  return (
    <>
      <DialogPrimitive.Root open={!isOpening} onOpenChange={() => leave()}>
        <DialogPrimitive.Portal forceMount>
          <DialogOverlay forceMount className="max-lg:hidden" />
          <DialogPrimitive.Content
            forceMount
            data-note-page=""
            // For Ctrl J, which leaves modal dialogs alone (ai-dock.tsx).
            aria-modal="true"
            aria-describedby={undefined}
            onOpenAutoFocus={(event) => {
              event.preventDefault();
              takeKeyboard();
            }}
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              // A note that opened has taken the keyboard itself.
              if (!isOpening) onClosed(byKeyboard);
            }}
            onInteractOutside={(event) => event.preventDefault()}
            className="fixed inset-0 z-50 flex flex-col bg-canvas text-ink outline-none lg:inset-auto lg:left-1/2 lg:top-1/2 lg:h-[min(40rem,calc(100dvh-4rem))] lg:w-[25.75rem] lg:-translate-x-1/2 lg:-translate-y-1/2 lg:overflow-hidden lg:rounded-2xl lg:border lg:border-line lg:shadow-raised lg:data-[state=open]:animate-[ui-pop-in_160ms_ease-out]"
          >
            <header className="flex h-14 shrink-0 items-center gap-0.5 px-1 lg:pl-5 lg:pr-2">
              <button type="button" onClick={() => leave()} aria-label="Back" title="Back" className={cn(barButtonClass, "lg:hidden")}>
                <ArrowLeft aria-hidden="true" className="h-5.5 w-5.5" />
              </button>
              <DialogPrimitive.Title className="min-w-0 flex-1 truncate font-semibold">Voice note</DialogPrimitive.Title>
              <button type="button" onClick={() => leave()} aria-label="Close" title="Close" className={cn(barButtonClass, "h-10 w-10 text-muted hover:text-ink max-lg:hidden")}>
                <X aria-hidden="true" className="h-4.5 w-4.5" />
              </button>
            </header>
            {recording ? (
              <Recording recording={recording} before={before} wave={wave} mainButton={mainButton} onDiscard={() => leave()} />
            ) : ways.length === 1 && !problem ? null : (
              <Ready ways={ways} way={way} onChoose={choose} onRecord={record} problem={problem} before={before} mainButton={mainButton} />
            )}
          </DialogPrimitive.Content>
        </DialogPrimitive.Portal>
      </DialogPrimitive.Root>
      <ConfirmDialog
        open={isAsking}
        title="Discard this recording?"
        message={recording?.way === "words" ? "The words are deleted." : "The sound and its words are deleted."}
        confirmLabel="Discard"
        cancelLabel="Keep recording"
        onConfirm={discard}
        onCancel={() => setIsAsking(false)}
      />
    </>
  );
}

/** Before it records: what a voice note is here, or the choice between the sound and the words, and Record. */
function Ready({ ways, way, onChoose, onRecord, problem, before, mainButton }: {
  ways: readonly Way[];
  /** Null in a browser that can't record. */
  way: Way | null;
  onChoose: (way: Way) => void;
  onRecord: (way: Way) => void;
  problem: string | null;
  before: string;
  mainButton: RefObject<HTMLButtonElement | null>;
}) {
  return (
    <div className="relative flex min-h-0 flex-1 flex-col items-center overflow-y-auto px-5 pb-6 pt-4">
      {ways.length > 1 ? <SoundOrWords ways={ways} way={way} onChoose={onChoose} /> : null}
      <p className="mb-4.5 mt-4 whitespace-pre-line text-center text-[0.9375rem] leading-5.5 text-muted">
        {way ? aboutWay(way, ways.length === 1) : "This browser can’t record.\nUpdate it, or use another."}
      </p>
      <RoundButton ref={mainButton} main icon={Mic} iconClassName="h-7.5 w-7.5" label="Record" disabled={!way} onClick={() => way && onRecord(way)} />
      {problem ? (
        <p role="alert" className="mt-6 flex min-h-14 w-full items-center gap-3 rounded-2xl border border-line bg-raised px-3.5 py-2.5 text-[0.9375rem] leading-5.5">
          <span aria-hidden="true" className="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-sunken text-muted">
            <MicOff className="h-4 w-4" />
          </span>
          {problem}
        </p>
      ) : null}
      {before ? <p className={cn(wordsClass, "mt-6.5 w-full")}>{before}</p> : null}
    </div>
  );
}

const WAYS: Partial<Record<Way, { icon: LucideIcon; label: string }>> = { sound: { icon: AudioLines, label: "Sound" }, words: { icon: AlignLeft, label: "Words" } };

function SoundOrWords({ ways, way, onChoose }: { ways: readonly Way[]; way: Way | null; onChoose: (way: Way) => void }) {
  const name = useId();
  return (
    <div role="radiogroup" aria-label="What to keep" className="grid w-full shrink-0 auto-cols-fr grid-flow-col rounded-[0.875rem] bg-sunken p-1">
      {ways.map((option) => {
        const { icon: Icon, label } = WAYS[option]!;
        return (
          <label
            key={option}
            className="relative flex h-11 items-center justify-center gap-2 rounded-[0.6875rem] text-[0.9375rem] font-[550] text-muted has-checked:bg-surface has-checked:font-[650] has-checked:text-ink has-checked:shadow-[0_0_0_1px_var(--line)] has-focus-visible:outline-2 has-focus-visible:outline-accent"
          >
            <input
              type="radio"
              name={name}
              value={option}
              checked={option === way}
              onChange={() => onChoose(option)}
              className="absolute inset-0 cursor-pointer appearance-none outline-none"
            />
            <Icon aria-hidden="true" className="h-4.5 w-4.5" />
            {label}
          </label>
        );
      })}
    </div>
  );
}

/** While it records, and until its note opens. */
function Recording({ recording, before, wave, mainButton, onDiscard }: {
  recording: VoiceRecording;
  before: string;
  wave: RefObject<HTMLSpanElement | null>;
  mainButton: RefObject<HTMLButtonElement | null>;
  onDiscard: () => void;
}) {
  const view = useSyncExternalStore(recording.subscribe, recording.getView, recording.getView);
  const { status } = view;
  const isOn = status === "recording";
  const isSaving = status === "saving";
  useScreenStaysOn(isOn);

  // Closing the page by mistake asks first.
  useEffect(() => {
    const onLeave = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", onLeave);
    return () => window.removeEventListener("beforeunload", onLeave);
  }, []);

  // A recognizer hears nothing on a page that's hidden, and the sound goes on.
  useEffect(() => {
    if (recording.way !== "words") return;
    const onVisibilityChange = () => {
      if (document.hidden && recording.getView().status === "recording") recording.pause();
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => document.removeEventListener("visibilitychange", onVisibilityChange);
  }, [recording]);

  // Without the sound, the bars move as the words come.
  const said = view.words.said + view.words.changing;
  useEffect(() => {
    if (!isOn) return setLevel(wave.current, 0);
    if (recording.way !== "words" || !said) return;
    setLevel(wave.current, 1);
    const timer = window.setTimeout(() => setLevel(wave.current, 0.3), 200);
    return () => window.clearTimeout(timer);
  }, [isOn, recording, said, wave]);

  return (
    <div className="relative flex min-h-0 flex-1 flex-col overflow-y-auto pb-[max(1.875rem,calc(1rem+env(safe-area-inset-bottom)))] pt-6.5 low-page:grid low-page:grid-cols-2 low-page:grid-rows-[1fr_auto] low-page:pb-4 lg:pb-7">
      <div className="flex shrink-0 flex-col items-center">
        <Status status={status} way={recording.way} />
        <Time recording={recording} />
        <SoundWave ref={wave} bars={34} className="mt-3.5 text-accent" />
      </div>
      <SpokenWords recording={recording} view={view} before={before} />
      <div ref={keepToastsAbove} className="grid shrink-0 grid-cols-[1fr_auto_1fr] items-center justify-items-center">
        <RoundButton icon={Trash2} label="Discard" disabled={isSaving} onClick={onDiscard} />
        {status === "unsaved" ? (
          <RoundButton ref={mainButton} main icon={RotateCw} iconClassName="h-7 w-7" label="Try again" onClick={recording.save} />
        ) : (
          <RoundButton
            ref={mainButton}
            main
            icon={isSaving ? Ring : Square}
            iconClassName={isSaving ? undefined : "h-6.5 w-6.5 fill-current [stroke-width:2.5]"}
            label={isSaving ? "Saving…" : "Stop and save"}
            // It keeps the keyboard while it saves, in case that doesn't work out.
            aria-disabled={isSaving || status === "starting"}
            onClick={recording.save}
          />
        )}
        {status === "paused" ? (
          <RoundButton icon={Mic} label="Resume" onClick={recording.resume} />
        ) : (
          <RoundButton icon={Pause} label="Pause" disabled={status !== "recording" && status !== "taken"} onClick={recording.pause} />
        )}
      </div>
    </div>
  );
}

const STATUS: Record<RecordingView["status"], string> = {
  starting: "Starting…",
  recording: "Recording",
  paused: "Paused",
  taken: "Waiting for the microphone",
  saving: "Saving…",
  unsaved: "Not saved",
};

function Status({ status, way }: { status: RecordingView["status"]; way: Way }) {
  const isOn = status === "recording";
  return (
    <p role="status" className={cn("flex items-center gap-2 text-sm font-semibold leading-5.5", isOn ? "text-danger" : "text-muted")}>
      {isOn ? <span aria-hidden="true" className="h-2.5 w-2.5 rounded-full bg-current" /> : null}
      {isOn && way === "words" ? "Listening" : STATUS[status]}
    </p>
  );
}

function Time({ recording }: { recording: VoiceRecording }) {
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    const timer = window.setInterval(() => setSeconds(Math.floor(recording.elapsed() / 1000)), 100);
    return () => window.clearInterval(timer);
  }, [recording]);
  return (
    <p role="timer" aria-label={spokenDuration(seconds)} className="mt-1.5 font-mono text-[3rem] font-semibold leading-14 tracking-[-0.02em]">
      {formatDuration(seconds)}
    </p>
  );
}

/** What was said so far, the latest in sight, with what may still change in gray; or why it isn't written. */
function SpokenWords({ recording, view, before }: { recording: VoiceRecording; view: RecordingView; before: string }) {
  const { status, words, wordsStopped, problem } = view;
  const settled = joinWords(before, words.said).length;
  // As the note will have them.
  const text = asText(joinWords(before, words.said, words.changing));
  return (
    // From the bottom up, so the latest of many words stay in sight. `mb-auto` keeps a few at the top.
    <div className="flex min-h-24 flex-1 basis-0 flex-col-reverse overflow-y-auto px-6 pb-4 pt-6.5 low-page:col-start-2 low-page:row-span-2 low-page:row-start-1 low-page:pl-2 low-page:pt-0">
      <div className="mb-auto grid grid-cols-1 gap-4">
        {problem ? <Hint isNews>{problem}</Hint> : null}
        {status === "taken" ? <Hint isNews>A call or another app is using the microphone. The recording goes on once it&rsquo;s free.</Hint> : null}
        {text ? (
          <p className={wordsClass}>
            {text.slice(0, settled)}
            {words.changing ? <span className="text-muted">{stillChanging(text.slice(settled))}</span> : null}
          </p>
        ) : null}
        {recording.way === "sound" ? (
          <Hint>The words aren&rsquo;t written.</Hint>
        ) : wordsStopped ? (
          <Hint isNews>{wordsStoppedText(wordsStopped)}</Hint>
        ) : text ? null : (
          <Hint>Your words show here as you speak.</Hint>
        )}
      </div>
    </div>
  );
}

function Hint({ isNews = false, children }: { isNews?: boolean; children: ReactNode }) {
  return (
    <p role={isNews ? "status" : undefined} className="text-center leading-6 text-muted">
      {children}
    </p>
  );
}

/** Goes around while the recording is saved. */
function Ring() {
  return <span aria-hidden="true" className="h-7.5 w-7.5 animate-spin rounded-full border-3 border-current/25 border-t-current motion-reduce:animate-none" />;
}

/** A round button with its name under it. The main one is bigger. */
function RoundButton({ ref, icon: Icon, iconClassName = "h-5.5 w-5.5", label, main = false, ...props }: {
  ref?: Ref<HTMLButtonElement>;
  icon: LucideIcon | (() => ReactNode);
  iconClassName?: string;
  label: string;
  main?: boolean;
  disabled?: boolean;
  "aria-disabled"?: boolean;
  onClick: () => void;
}) {
  return (
    <button ref={ref} type="button" {...props} className="group grid justify-items-center gap-1.75 outline-none">
      <span
        className={cn(
          "grid place-items-center rounded-full transition-colors group-focus-visible:ring-2 group-focus-visible:ring-accent group-focus-visible:ring-offset-2 group-focus-visible:ring-offset-canvas group-disabled:opacity-50",
          main ? "h-19 w-19 bg-accent text-accent-ink group-enabled:group-hover:bg-accent-hover" : "h-14 w-14 bg-sunken text-ink group-enabled:group-hover:bg-surface-hover",
        )}
      >
        <Icon aria-hidden="true" className={iconClassName} />
      </span>
      <span className="text-[0.8125rem] leading-4.5 text-muted">{label}</span>
    </button>
  );
}
