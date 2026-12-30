"use client";

import * as DialogPrimitive from "@radix-ui/react-dialog";
import { AudioLines, Mic, Square } from "lucide-react";
import { usePathname } from "next/navigation";
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { DialogOverlay } from "@/components/ui/dialog";
import { toast } from "@/components/ui/toaster";
import { setLevel, SoundWave } from "@/components/voice-notes/sound-wave";
import { useRecordingPageAhead } from "@/components/voice-notes/voice-notes";
import { cn } from "@/lib/cn";
import { createRecognizer, followLevel, isInstalledApp, isTouchScreen } from "@/lib/dictation";
import { dictationMessage, listen, STARTING, stillChanging, type Dictation, type Listening } from "@/lib/dictation-core";
import { giveKeyboardTo } from "@/lib/give-keyboard";
import { openVoiceNote } from "@/lib/workspace-events";

/** The box or bar the microphone was started from, which the listening panel covers. It has the button and the text box. */
const BOX = "[data-ai-box]";

const SpeakContext = createContext<(button: HTMLElement) => void>(() => {});

/**
 * Says on <html>, before the page first shows, whether this browser turns speech into text. The
 * AI's empty message boxes then show the microphone (`speech:`, globals.css), and the arrow without it.
 */
export function SpeechInitScript() {
  return <script dangerouslySetInnerHTML={{ __html: `if (window.SpeechRecognition || window.webkitSpeechRecognition) document.documentElement.dataset.speech = "";` }} />;
}

/** The round button of an empty message box (#781): starts to listen, for the `data-ai-box` it's in. */
export function AiSpeakButton({ className, iconClassName }: { className: string; iconClassName: string }) {
  const speak = useContext(SpeakContext);
  return (
    <button
      type="button"
      onClick={(event) => speak(event.currentTarget)}
      aria-label="Speak"
      title="Speak"
      className={cn(
        "hidden shrink-0 place-items-center rounded-full bg-accent-soft text-accent transition-colors hover:bg-[color-mix(in_srgb,var(--accent)_10%,var(--accent-soft))] speech:grid",
        className,
      )}
    >
      <Mic aria-hidden="true" className={iconClassName} />
    </button>
  );
}

/**
 * Where the keyboard goes once the microphone is off. On a computer that's the text box, after its
 * words, so Enter sends them. A phone would open its on-screen keyboard over the page for that, so
 * there it's the round button, which is the arrow once there are words.
 */
function giveKeyboardBack(button: HTMLElement, box: HTMLElement, byKeyboard: boolean) {
  const text = isTouchScreen() ? null : box.querySelector("textarea");
  if (text) {
    text.setSelectionRange(text.value.length, text.value.length);
    text.focus();
  } else {
    giveKeyboardTo(button.isConnected ? button : (box.querySelector<HTMLElement>('[type="submit"]') ?? box.querySelector("button")), byKeyboard);
  }
}

const panelButtonClass = "h-11 rounded-xl border border-line bg-surface px-3.5 text-[0.90625rem] font-semibold transition-colors hover:bg-surface-hover";

/**
 * What shows while the microphone is on: the panel over the box it was started from, with the page a
 * little dimmed. Cancel and Esc drop the words, and Voice note takes them along to the recording page
 * (#784). A click beside it does nothing, so none are lost by accident.
 */
function ListeningPanel({ now, button, box, dictation }: { now: Listening; button: HTMLElement; box: HTMLElement; dictation: Dictation }) {
  const { on, words, settled } = now;
  const { stop, cancel, leave } = dictation;
  const [byKeyboard] = useState(() => button.matches(":focus-visible"));
  const stopButton = useRef<HTMLButtonElement>(null);
  const wave = useRef<HTMLSpanElement>(null);
  const measured = useRef(false);
  /** The recording page takes over, and with it the keyboard. */
  const isVoiceNote = useRef(false);
  useRecordingPageAhead();
  const pathname = usePathname();
  const startedOn = useRef(pathname);

  // Back and Forward still change the page, and the person can go to another tab or app. Not while it
  // starts, though: a phone may ask for the microphone over the page.
  useEffect(() => {
    if (pathname !== startedOn.current) leave();
  }, [pathname, leave]);
  useEffect(() => {
    if (!on) return;
    const onVisibility = () => {
      if (document.hidden) leave();
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, [on, leave]);

  // The bars follow the sound where the page can hear it, and otherwise the words as they come.
  useEffect(() => {
    if (!on) return;
    return followLevel((level) => {
      measured.current = true;
      setLevel(wave.current, level);
    });
  }, [on]);
  useEffect(() => {
    if (!words || measured.current) return;
    setLevel(wave.current, 1);
    const timer = window.setTimeout(() => setLevel(wave.current, 0.3), 200);
    return () => window.clearTimeout(timer);
  }, [words]);

  /** Keeps the panel over the box, as wide as it and ending where it ends, also while a phone's keyboard closes under them. */
  const place = useCallback(
    (panel: HTMLDivElement | null) => {
      if (!panel) return;
      let frame = 0;
      const follow = () => {
        const { left, bottom, width } = box.getBoundingClientRect();
        // The box is gone, as when the window changes between a computer's size and a phone's.
        if (!width) return leave();
        panel.style.left = `${left}px`;
        panel.style.width = `${width}px`;
        panel.style.bottom = `calc(100% - ${bottom}px)`;
        panel.style.maxHeight = `${bottom - 8}px`;
        frame = window.requestAnimationFrame(follow);
      };
      follow();
      return () => window.cancelAnimationFrame(frame);
    },
    [box, leave],
  );

  /** What was said so far starts the voice note's text. */
  function makeVoiceNote() {
    isVoiceNote.current = true;
    cancel();
    openVoiceNote({ note: null, words, onClosed: (keyboard) => giveKeyboardBack(button, box, keyboard) });
  }

  return (
    <DialogPrimitive.Root open onOpenChange={cancel}>
      <DialogPrimitive.Portal>
        <DialogOverlay className="opacity-55 backdrop-blur-none data-[state=open]:animate-[ui-fade-in_120ms_ease-out]" />
        <DialogPrimitive.Content
          ref={place}
          // For Ctrl J, which leaves modal dialogs alone (ai-dock.tsx).
          aria-modal="true"
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            giveKeyboardTo(stopButton.current, byKeyboard);
          }}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            if (!isVoiceNote.current) giveKeyboardBack(button, box, byKeyboard);
          }}
          onInteractOutside={(event) => event.preventDefault()}
          className="fixed z-50 flex flex-col rounded-[1.75rem] border border-[color-mix(in_srgb,var(--accent)_45%,var(--line))] bg-raised pb-3 pl-4.5 pr-3.5 pt-3.5 text-ink shadow-raised outline-none data-[state=open]:animate-[ui-fade-in_120ms_ease-out]"
        >
          <div className={cn("flex items-center gap-2.5 text-[0.8125rem] font-semibold", on ? "text-accent" : "text-muted")}>
            <Mic aria-hidden="true" className="h-4.5 w-4.5" />
            <DialogPrimitive.Title>{on ? "Listening" : "Starting…"}</DialogPrimitive.Title>
            <SoundWave ref={wave} bars={14} className="ml-auto" />
          </div>
          {/* From the bottom up, so the latest of many words stay in sight. */}
          <div className="mb-3 mt-2 flex max-h-[6lh] min-h-0 flex-col-reverse overflow-y-auto pr-1 text-[1.0625rem] leading-[1.5625rem] wrap-anywhere">
            {words ? (
              <p>
                {words.slice(0, settled)}
                {settled < words.length ? <span className="text-muted">{stillChanging(words.slice(settled))}</span> : null}
              </p>
            ) : (
              <p className="text-muted">Your words show here as you speak.</p>
            )}
          </div>
          <div className="flex items-center gap-2">
            <button type="button" onClick={cancel} className={panelButtonClass}>
              Cancel
            </button>
            <button type="button" onClick={makeVoiceNote} className={cn(panelButtonClass, "flex min-w-0 items-center gap-2")}>
              <AudioLines aria-hidden="true" className="h-4.25 w-4.25 shrink-0" />
              <span className="truncate">Voice note</span>
            </button>
            <button
              ref={stopButton}
              type="button"
              // Only a first click: the second of a double click on the microphone lands here too.
              onClick={(event) => (event.detail > 1 ? undefined : stop())}
              aria-label="Stop"
              title="Stop"
              className="ml-auto grid h-11 w-11 shrink-0 place-items-center rounded-full bg-danger text-danger-ink transition-colors hover:bg-[color-mix(in_srgb,var(--danger)_88%,var(--ink))]"
            >
              <Square aria-hidden="true" className="h-4.25 w-4.25 fill-current" strokeWidth={2.5} />
            </button>
          </div>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}

/**
 * The AI's microphone (#781), one for all its message boxes, which share one text. The browser turns
 * the speech into text (`src/lib/dictation-core.ts`). `onWords` gets what was heard once the person
 * stops or pauses. Nothing is sent: they read it first.
 */
export function AiMicrophoneProvider({ onWords, children }: { onWords: (words: string) => void; children: ReactNode }) {
  const [now, setNow] = useState(STARTING);
  const [session, setSession] = useState<{ button: HTMLElement; box: HTMLElement; dictation: Dictation } | null>(null);
  // For screen readers, from the first use on. Never the words: that would talk over the person.
  const [announcement, setAnnouncement] = useState<string | null>(null);

  const speak = useCallback(
    (button: HTMLElement) => {
      const recognizer = createRecognizer();
      const box = button.closest<HTMLElement>(BOX);
      if (!recognizer || !box) return;
      let wasOn = false;
      setNow(STARTING);
      setAnnouncement("");
      const dictation = listen(recognizer, {
        lang: navigator.language,
        isOnline: () => navigator.onLine,
        onChange: (next) => {
          setNow(next);
          if (next.on && !wasOn) setAnnouncement("Listening");
          wasOn = next.on;
        },
        onEnd: (heard) => {
          setSession(null);
          if (wasOn) setAnnouncement("Stopped");
          if (!heard) return;
          if ("words" in heard) onWords(heard.words);
          else toast.error(dictationMessage(heard.problem, { touch: isTouchScreen(), installed: isInstalledApp() }));
        },
      });
      setSession({ button, box, dictation });
    },
    [onWords],
  );

  return (
    <SpeakContext.Provider value={speak}>
      {children}
      {session ? <ListeningPanel now={now} {...session} /> : null}
      {/* aria-live, so that the open panel doesn't hide it with the rest of the page. */}
      {announcement === null ? null : (
        <p role="status" aria-live="polite" className="sr-only">
          {announcement}
        </p>
      )}
    </SpeakContext.Provider>
  );
}
