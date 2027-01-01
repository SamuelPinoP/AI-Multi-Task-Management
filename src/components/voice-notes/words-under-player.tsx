"use client";

/**
 * What's under a recording's player (#784): how far its words are, or what became of them, and whether AI Multi has the
 * sound. Where this device writes them (#802), that's also the question whether the speech model may come, its download, and
 * the button for a recording without words.
 */

import { type ReactNode, useEffect, useRef, useSyncExternalStore } from "react";
import { canWaitForWifi, isPhone, onConnectionChange } from "@/lib/attachments/connection";
import type { AttachmentView } from "@/lib/attachments/core";
import { cn } from "@/lib/cn";
import { giveKeyboardTo } from "@/lib/give-keyboard";
import { useScreenStaysOn } from "@/lib/use-screen-stays-on";
import { hasOnlyThatName } from "@/lib/voice-notes/core";
import type { RecordingHere } from "@/lib/voice-notes/recordings-here";
import { answerDownload, askForWords, type Step, useWordsFromSound } from "@/lib/voice-notes/words-from-sound";

/** AI Multi knows that a recording is without words. Why, only the page that made it does, or that tried to write them. */
const WITHOUT_WORDS = {
  unwritten: "Its words aren’t written.",
  missing: "Its words couldn’t be written.",
  "some-missing": "Some of its words couldn’t be written.",
};

const smallClass = "mt-2.5 text-[0.8125rem] leading-4.5 text-muted";

export function WordsUnderPlayer({ recording, made, noteId, number, time, hasSound, fields }: {
  recording: AttachmentView;
  /** What this browser knows of one that was made here. */
  made: RecordingHere | null;
  noteId: string;
  /** Which of the note's recordings it is, and when it was made. */
  number: number;
  time: string;
  /** The sound is in this browser. */
  hasSound: boolean;
  /** The note's, as they are now. */
  fields: { title: string; content: string };
}) {
  const { can, waiting, step, became, failed } = useWordsFromSound();
  const words = became.get(recording.id) ?? recording.recordingWords;
  const waitingHere = waiting.filter((its) => its.noteId === noteId);
  const isWaiting = waitingHere.some(({ id }) => id === recording.id);
  // The question is about the device, so it's there once, under the last recording that waits.
  const isAsking = waitingHere.at(-1)?.id === recording.id;

  // A button that's used goes away, and leaves someone at a keyboard nowhere. The next one takes its place.
  const place = useRef<HTMLDivElement>(null);
  const usedByKeyboard = useRef(false);
  useEffect(() => {
    if (usedByKeyboard.current) giveKeyboardTo(place.current?.querySelector("button"), true);
    usedByKeyboard.current = false;
  }, [isAsking, step.is]);

  if (made?.words === "coming" || (isWaiting && step.is === "writing")) return <Writing isBlank={!fields.content.trim()} />;
  return (
    <div
      ref={place}
      // A key's click has no place on the screen, and says so.
      onClickCapture={({ detail }) => {
        usedByKeyboard.current = detail === 0;
      }}
    >
      <SoundIsHere made={made} />
      {isAsking && step.is !== "offline" && step.is !== "writing" ? (
        <Download step={step} />
      ) : isWaiting && step.is === "offline" ? (
        <p role="status" className={smallClass}>
          The words are written once there’s a connection.
        </p>
      ) : words === "NONE_HEARD" ? (
        <p role="status" className={smallClass}>
          No words heard
        </p>
      ) : words === "PENDING" ? (
        <div className="mt-2.5 flex flex-wrap items-center justify-between gap-x-4">
          <p className="text-[0.8125rem] leading-4.5 text-muted">{WITHOUT_WORDS[failed.has(recording.id) ? "missing" : (made?.words ?? "unwritten")]}</p>
          {can && hasSound && !isWaiting ? (
            <button
              type="button"
              onClick={() => askForWords(recording.id, { noteId, number, time, before: made?.before ?? "", partly: made?.partly ?? "", isNamed: hasOnlyThatName(fields) })}
              className={cn(textButtonClass, "-my-3 -mr-2 px-2")}
            >
              Write the words
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function SoundIsHere({ made }: { made: RecordingHere | null }) {
  if (made?.refusal) {
    return (
      <p role="alert" className="mt-2.5 text-[0.8125rem] leading-4.5 text-warning">
        {made.refusal}
      </p>
    );
  }
  return made?.isWaiting ? (
    <p role="status" className={smallClass}>
      The sound is kept in this browser until AI Multi has it.
    </p>
  ) : null;
}

function Writing({ isBlank }: { isBlank: boolean }) {
  return (
    <div role="status">
      <p className="mb-3.5 mt-4.5 flex items-center gap-2.25 text-[0.90625rem] font-[550] leading-5.5 text-accent">
        <span aria-hidden="true" className="h-3.75 w-3.75 animate-spin rounded-full border-2 border-accent/25 border-t-accent motion-reduce:animate-none" />
        Writing the words…
      </p>
      {isBlank ? [96, 88, 93, 41].map((width) => <div key={width} aria-hidden="true" className="mt-3.25 h-3.25 rounded-full bg-sunken" style={{ width: `${width}%` }} />) : null}
    </div>
  );
}

const buttonClass = "h-11 flex-1 rounded-xl px-3.5 text-[0.90625rem] font-semibold outline-none transition-colors focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-surface lg:flex-none";
const primaryClass = cn(buttonClass, "bg-accent text-accent-ink hover:bg-accent-hover");
const quietClass = cn(buttonClass, "border border-line bg-surface hover:bg-surface-hover");
const textButtonClass = "h-11 rounded-xl text-[0.90625rem] font-semibold text-accent outline-none hover:underline focus-visible:ring-2 focus-visible:ring-accent";

/** The speech model has to come first, if it may. */
function Download({ step }: { step: Exclude<Step, { is: "writing" | "offline" }> }) {
  useScreenStaysOn(step.is === "downloading");
  const canWait = useSyncExternalStore(onConnectionChange, canWaitForWifi, () => false);
  const device = isPhone(navigator.userAgent) ? "phone" : "device";
  const downloadNow = (label: string) => (
    <button type="button" onClick={() => answerDownload("now")} className={primaryClass}>
      {label}
    </button>
  );
  const notNow = (label: string) => (
    <button type="button" onClick={() => answerDownload("not-now")} className={cn(textButtonClass, "w-full lg:w-auto lg:px-3")}>
      {label}
    </button>
  );

  switch (step.is) {
    case "asking":
      return (
        <Card
          title={`Write the words on this ${device}?`}
          text={`One free download of about 85 MB. After that it works without a connection, and your voice stays on the ${device}.`}
          buttons={
            <>
              {downloadNow("Download now")}
              {canWait ? (
                <button type="button" onClick={() => answerDownload("on-wifi")} className={quietClass}>
                  Wait for Wi-Fi
                </button>
              ) : null}
            </>
          }
          last={notNow("Not now")}
        />
      );
    case "downloading": {
      const percent = step.part === null ? null : Math.floor(step.part * 100);
      return (
        <Card
          title={
            <>
              Downloading…{percent === null ? null : <span aria-hidden="true"> {percent}%</span>}
            </>
          }
          text="Keep AI Multi open until it’s done. Then the words are written."
          buttons={
            <div role="progressbar" aria-label="Downloading" aria-valuenow={percent ?? undefined} className="mb-1 mt-0.5 h-1.25 flex-1 overflow-hidden rounded-[0.1875rem] bg-[color-mix(in_srgb,var(--accent)_22%,var(--surface))] lg:m-0">
              <span className="block h-full rounded-[0.1875rem] bg-accent" style={{ width: `${percent ?? 0}%` }} />
            </div>
          }
          last={notNow("Cancel")}
        />
      );
    }
    case "waiting-for-wifi":
      return <Card title="Waiting for Wi-Fi" text={`The words are written once this ${device} is on Wi-Fi.`} buttons={downloadNow("Download now")} last={notNow("Not now")} />;
    case "stopped":
      return (
        <Card
          title="The download stopped"
          text={step.noRoom ? `There’s no room for it in this browser. Free some space on this ${device}, then try again.` : "Check your connection, then try again."}
          buttons={downloadNow("Try again")}
          last={notNow("Not now")}
        />
      );
  }
}

function Card({ title, text, buttons, last }: { title: ReactNode; text: string; buttons: ReactNode; last: ReactNode }) {
  return (
    <div className="mt-3 rounded-2xl border border-line bg-surface px-4 pb-1.5 pt-3.5 shadow-card lg:pb-3.5">
      <div role="status">
        <p className="font-[650] leading-5.5">{title}</p>
        <p className="mb-3 mt-1.5 text-[0.90625rem] leading-5.25 text-muted">{text}</p>
      </div>
      <div className="lg:flex lg:items-center lg:gap-2">
        <div className="flex gap-2 lg:contents">{buttons}</div>
        {last}
      </div>
    </div>
  );
}
