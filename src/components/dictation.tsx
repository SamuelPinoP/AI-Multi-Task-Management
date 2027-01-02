"use client";

/**
 * Speaking into a text box (#796): a note's title and text, and New task's description. What the person says is typed at the
 * cursor once they stop or pause, and until then the panel shows it, as in the Android app (SamuelPinoP/Multi, `ui/voice`).
 * The browser turns the speech into text (`src/lib/dictation-core.ts`), and no sound is kept.
 */

import { Mic, MicOff } from "lucide-react";
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { uiButtonClass } from "@/components/ui";
import { cn } from "@/lib/cn";
import { createRecognizer, isInstalledApp, isTouchScreen } from "@/lib/dictation";
import { dictate, dictationMessage, latestWords, listen, STARTING, type Dictation, type Listening } from "@/lib/dictation-core";
import { isTextBox, keepKeyboardDown, typeAside, typeInto, type TextBox } from "@/lib/text-box";
import { OPEN_VOICE_NOTE_EVENT } from "@/lib/workspace-events";

/** How long the panel says what went wrong. */
const PROBLEM_MS = 5_000;

export type SpokenBox = {
  box: RefObject<TextBox | null>;
  /** Puts a whole new text in it, for a page on its way out: its boxes take no typing any more. */
  change: (text: string) => void;
};

export type BoxDictation = {
  /** What's heard while it listens. */
  now: Listening | null;
  /** For a few seconds after it ended without words: why. */
  problem: string | null;
  /** What a screen reader says: never the words, which would talk over the person. Null before the first tap. */
  said: string | null;
  /** Starts to listen, or stops and types what was heard. */
  toggle: () => void;
  /** Ends it at once and types what was heard so far. */
  leave: () => void;
  /** Ends it and drops what was heard. */
  cancel: () => void;
};

/**
 * Listens for the boxes of one form. The words go in the one written in last, at its cursor; before any was, after the text of
 * the first. `onTyped` runs once they're in.
 */
export function useDictation(boxes: readonly SpokenBox[], onTyped?: (box: TextBox) => void): BoxDictation {
  const [now, setNow] = useState<Listening | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  const dictation = useRef<Dictation | null>(null);
  const writtenIn = useRef<Element | null>(null);
  const leavingPage = useRef(false);

  const follow = useEffectEvent(() => {
    if (boxes.some(({ box }) => box.current && box.current === document.activeElement)) writtenIn.current = document.activeElement;
  });
  useEffect(() => {
    follow();
    const onFocus = () => follow();
    document.addEventListener("focusin", onFocus);
    return () => document.removeEventListener("focusin", onFocus);
  }, []);

  /** Types the words. `from` is what had the keyboard when the person began to speak. */
  function type(words: string, from: Element | null) {
    const { box: ref, change } = boxes.find(({ box }) => box.current && box.current === writtenIn.current) ?? boxes[0];
    const box = ref.current;
    if (!box) return;
    const atCursor = box === writtenIn.current;
    const start = (atCursor ? box.selectionStart : null) ?? box.value.length;
    const end = (atCursor ? box.selectionEnd : null) ?? box.value.length;
    const { typed, cursor } = dictate(box.value, start, end, words, navigator.language);
    if (leavingPage.current) {
      change(box.value.slice(0, start) + typed + box.value.slice(end));
      return;
    }
    box.setSelectionRange(start, end);
    // A phone's keyboard stays as it is, up or down, and someone who went on to another box stays there.
    const before = document.activeElement;
    if (before !== box && (isTextBox(before) ? before !== from : isTouchScreen())) {
      typeAside(box, typed);
    } else {
      keepKeyboardDown(box);
      typeInto(box, typed);
    }
    box.setSelectionRange(cursor, cursor);
    onTyped?.(box);
  }

  function toggle() {
    if (now) return dictation.current?.stop();
    const recognizer = createRecognizer();
    if (!recognizer) return;
    const from = document.activeElement;
    let wasOn = false;
    setNow(STARTING);
    setProblem(null);
    setSaid("");
    dictation.current = listen(recognizer, {
      lang: navigator.language,
      asHeard: true,
      isOnline: () => navigator.onLine,
      onChange: (next) => {
        setNow(next);
        if (next.on && !wasOn) setSaid("Listening");
        wasOn = next.on;
      },
      onEnd: (heard) => {
        setNow(null);
        if (wasOn) setSaid("Stopped");
        if (!heard) return;
        if ("words" in heard) return type(heard.words, from);
        const message = dictationMessage(heard.problem, { touch: isTouchScreen(), installed: isInstalledApp() });
        setProblem(message);
        setSaid(message);
      },
    });
  }

  const listening = now !== null;
  useEffect(() => {
    if (!listening) return;
    const leave = () => dictation.current?.leave();
    // Esc is for the dictation alone: the note, its side sheet and New task close with it too.
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      dictation.current?.stop();
    };
    // A menu, a picker or a list takes the keyboard, so the words go in before it opens. Typed later, they would close it.
    const onPress = (event: Event) => {
      if (event.target instanceof Element && event.target.closest("select, [aria-haspopup]")) leave();
    };
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("pointerdown", onPress, true);
    window.addEventListener("click", onPress, true);
    // The recording page needs the microphone.
    window.addEventListener(OPEN_VOICE_NOTE_EVENT, leave, true);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("pointerdown", onPress, true);
      window.removeEventListener("click", onPress, true);
      window.removeEventListener(OPEN_VOICE_NOTE_EVENT, leave, true);
    };
  }, [listening]);

  // The person goes to another tab or app. Not while it starts: a phone may ask for the microphone over the page. It hears of it
  // before the note does, which is sent then.
  const on = now?.on ?? false;
  useEffect(() => {
    if (!on) return;
    const onAway = (event: Event) => {
      if (event.type === "pagehide" || document.hidden) dictation.current?.leave();
    };
    document.addEventListener("visibilitychange", onAway, true);
    window.addEventListener("pagehide", onAway, true);
    return () => {
      document.removeEventListener("visibilitychange", onAway, true);
      window.removeEventListener("pagehide", onAway, true);
    };
  }, [on]);

  // The note closes, or another page opens. In a layout effect, so the words are there before the note is saved on its way out.
  useLayoutEffect(() => {
    leavingPage.current = false;
    return () => {
      leavingPage.current = true;
      dictation.current?.leave();
    };
  }, []);

  useEffect(() => {
    if (!problem) return;
    const timer = window.setTimeout(() => setProblem(null), PROBLEM_MS);
    return () => window.clearTimeout(timer);
  }, [problem]);

  return { now, problem, said, toggle, leave: () => dictation.current?.leave(), cancel: () => dictation.current?.cancel() };
}

/** The microphone: an icon, or with `words` a button that says what it does. It isn't there in a browser that can't listen. */
export function DictateButton({ dictation, words = false, className }: { dictation: BoxDictation; words?: boolean; className?: string }) {
  const listening = dictation.now !== null;
  const label = listening ? "Stop listening" : "Speak to type";
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      // The text keeps the keyboard, and its cursor. One that was put away on a phone stays away.
      onMouseDown={(event) => {
        event.preventDefault();
        keepKeyboardDown();
      }}
      // Only a first click: the second of a double click would stop it before a word.
      onClick={(event) => (event.detail > 1 ? undefined : dictation.toggle())}
      className={cn(
        words
          ? [uiButtonClass, "hidden px-2.5 py-1 text-xs speech:inline-flex", listening && "border-accent bg-accent text-accent-ink hover:bg-accent-hover"]
          : "hidden shrink-0 place-items-center rounded-xl text-muted outline-none transition-colors hover:text-ink focus-visible:ring-2 focus-visible:ring-accent speech:grid",
        className,
      )}
    >
      {words ? (
        <>
          <Mic aria-hidden="true" className="h-3.5 w-3.5" />
          {label}
        </>
      ) : listening ? (
        <span className="grid h-9 w-9 place-items-center rounded-full bg-accent text-accent-ink">
          <Mic aria-hidden="true" className="h-5 w-5" />
        </span>
      ) : (
        <Mic aria-hidden="true" className="h-5.25 w-5.25" />
      )}
    </button>
  );
}

/** What was heard so far while it listens, and for a few seconds after a problem what to do about it. */
export function DictationPanel({ dictation: { now, problem }, className }: { dictation: BoxDictation; className?: string }) {
  if (!now && !problem) return null;
  const Icon = now ? Mic : MicOff;
  return (
    <div className={cn("flex min-h-14 items-center gap-3 rounded-2xl border border-line bg-raised px-3.25 py-2.25 text-[0.9375rem] leading-5.5 text-ink", className)}>
      <span aria-hidden="true" className={cn("grid h-7 w-7 shrink-0 place-items-center rounded-full", now ? "bg-accent text-accent-ink" : "bg-sunken text-muted")}>
        <Icon className="h-4 w-4" />
      </span>
      {now && !now.words ? <p className="text-muted">{now.on ? "Listening…" : "Starting…"}</p> : <p className="min-w-0 wrap-anywhere">{now ? latestWords(now.words) : problem}</p>}
    </div>
  );
}

/**
 * For screen readers: that it listens, that it stopped, or what went wrong. It's there from the first tap on, before there's
 * anything to say, or they wouldn't say it. Not `aria-live`: Radix leaves that, and the note or the pop-up around it, readable
 * behind a dialog that opens over them.
 */
export function DictationStatus({ dictation: { said } }: { dictation: BoxDictation }) {
  if (said === null) return null;
  return (
    <p role="status" className="sr-only">
      {said}
    </p>
  );
}
