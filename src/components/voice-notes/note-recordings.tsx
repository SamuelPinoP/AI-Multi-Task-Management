"use client";

/**
 * A note's recordings (#784), over its text: each has a player, as in the Android app (SamuelPinoP/Multi#905). Their words are
 * the note's text, so nothing here changes with those.
 */

import { Download, Ellipsis, Pause, Play, Share2, Trash2 } from "lucide-react";
import { useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import { AWAY_TEXT, sayWhyNot } from "@/components/attachments/file-problems";
import { ConfirmDialog } from "@/components/confirm-dialog";
import type { OpenNoteView } from "@/components/notes/open-note";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { toast } from "@/components/ui/toaster";
import { useUserTimeZone } from "@/components/user-time-zone";
import { getFile, useFiles } from "@/lib/attachments/client";
import type { AttachmentView } from "@/lib/attachments/core";
import { formatDuration } from "@/lib/attachments/display";
import { cn } from "@/lib/cn";
import { formatInstant } from "@/lib/user-time";
import { recordingNumbers, soundFileName, spokenDuration } from "@/lib/voice-notes/core";
import { deleteRecording, forgetRecording, sendRecordings, useRecordingsHere, type RecordingHere } from "@/lib/voice-notes/recordings-here";

const SPEEDS = [1, 1.5, 2];
/** How often the line follows the sound. */
const FOLLOW_MS = 100;
/** An arrow key moves the place in the recording by this part of it, and a second at least. */
const KEY_PART = 1 / 20;

export function NoteRecordings({ view, className }: { view: OpenNoteView; className?: string }) {
  return view.recordings.length ? <Players view={view} className={className} /> : null;
}

/** Why a recording can't be played here yet, and whether a tap asks for it. */
type Away = { text: string; canGet: boolean };

function Players({ view, className }: { view: OpenNoteView; className?: string }) {
  const { editor, recordings } = view;
  const timeZone = useUserTimeZone();
  const here = useRecordingsHere();
  // The others come to this browser as every file does.
  const files = useFiles(useMemo(() => recordings.filter(({ id }) => !here.some(({ attachment, sent }) => attachment.id === id && !sent)), [here, recordings]));
  const [toDelete, setToDelete] = useState<AttachmentView | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);

  // One that was sent from here is one of this browser's files since, until someone deletes it for everyone.
  useEffect(() => {
    for (const { attachment, sent } of here) {
      if (sent && files.held && !files.held.has(attachment.id) && !files.removed.has(attachment.id)) forgetRecording(attachment.id);
    }
  }, [files.held, files.removed, here]);

  // One that waited for the note can go once AI Multi has that.
  const isWaiting = here.some(({ noteId, sent, refusal, words }) => noteId === editor.id && !sent && refusal === null && words !== "coming");
  useEffect(() => {
    if (isWaiting && (editor.status === "saved" || editor.status === "new")) sendRecordings();
  }, [editor.status, isWaiting]);

  function awayOf({ id }: AttachmentView): Away | null {
    if (files.held === null || files.held.has(id)) return null;
    const reason = files.removed.has(id) ? "removed" : files.away.get(id);
    if (reason && !files.coming.has(id)) return { text: AWAY_TEXT[reason], canGet: reason !== "unsupported" };
    const part = files.coming.get(id);
    return { text: `Getting the recording…${part ? ` ${Math.round(part * 100)}%` : ""}`, canGet: false };
  }

  async function removeSound({ id, name }: AttachmentView) {
    setIsDeleting(true);
    try {
      await deleteRecording(id);
      view.changeAttachments((current) => current.filter((other) => other.id !== id));
      setToDelete(null);
    } catch (error) {
      sayWhyNot(error, name);
    } finally {
      setIsDeleting(false);
    }
  }

  const numbers = recordingNumbers(recordings);
  return (
    <div className={cn("grid grid-cols-1 gap-2", className)}>
      {recordings.map((recording, index) => {
        const made = here.find(({ attachment }) => attachment.id === recording.id) ?? null;
        const url = made?.url ?? files.urls.get(recording.id) ?? null;
        const time = formatInstant(recording.createdAt, timeZone, { hour: "numeric", minute: "2-digit" });
        return (
          <div key={recording.id} className="min-w-0">
            <Player
              name={recordings.length > 1 ? `Recording ${numbers[index]} · ${time}` : null}
              seconds={recording.recordingSeconds ?? 0}
              url={url}
              away={url ? null : awayOf(recording)}
              onGet={() => getFile(recording.id).catch((error: unknown) => sayWhyNot(error, recording.name))}
              fileName={soundFileName(editor.fields.title, recording.name)}
              onDelete={() => setToDelete(recording)}
            />
            <UnderPlayer recording={recording} made={made} isBlank={!editor.fields.content.trim()} />
          </div>
        );
      })}
      <ConfirmDialog
        open={toDelete !== null}
        title="Delete the sound?"
        message="The words stay in the note. This can’t be undone."
        confirmLabel="Delete the sound"
        loading={isDeleting}
        onCancel={() => setToDelete(null)}
        onConfirm={() => toDelete && void removeSound(toDelete)}
      />
    </div>
  );
}

/** AI Multi knows that a recording is without words. Why, only the page that made it does. */
const WITHOUT_WORDS = {
  unwritten: "Its words aren’t written.",
  missing: "Its words couldn’t be written.",
  "some-missing": "Some of its words couldn’t be written.",
};

/** How far a recording's words are, and whether AI Multi has it. */
function UnderPlayer({ recording, made, isBlank }: { recording: AttachmentView; made: RecordingHere | null; isBlank: boolean }) {
  if (made?.words === "coming") {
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
  const wordsText = recording.recordingWords === "PENDING" ? WITHOUT_WORDS[made?.words ?? "unwritten"] : null;
  return (
    <>
      {made?.refusal ? (
        <p role="alert" className="mt-2.5 text-[0.8125rem] leading-4.5 text-warning">
          {made.refusal}
        </p>
      ) : made?.isWaiting ? (
        <p role="status" className="mt-2.5 text-[0.8125rem] leading-4.5 text-muted">
          The sound is kept in this browser until AI Multi has it.
        </p>
      ) : null}
      {wordsText ? <p className="mt-2.5 text-[0.8125rem] leading-4.5 text-muted">{wordsText}</p> : null}
    </>
  );
}

/** The recording that plays: another one stops it. */
let playing: HTMLAudioElement | null = null;

function Player({ name, seconds, url, away, onGet, fileName, onDelete }: {
  /** Which one it is, in a note with several. */
  name: string | null;
  seconds: number;
  /** Null while it isn't here, or until this browser's storage has said. */
  url: string | null;
  away: Away | null;
  onGet: () => void;
  /** What it's saved and shared as. */
  fileName: string;
  onDelete: () => void;
}) {
  const audio = useRef<HTMLAudioElement>(null);
  const line = useRef<HTMLInputElement>(null);
  /** Where the sound goes after the jump it's making. */
  const nextPlace = useRef<number | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [position, setPosition] = useState(0);
  /** Where the line is dragged to. The sound goes there once it's let go. */
  const [dragged, setDragged] = useState<number | null>(null);
  const [length, setLength] = useState(seconds);
  const [speed, setSpeed] = useState(SPEEDS[0]);
  const [isBroken, setIsBroken] = useState(false);
  const shown = Math.min(dragged ?? position, length);

  useEffect(() => {
    if (!isPlaying) return;
    const timer = window.setInterval(() => audio.current && setPosition(nextPlace.current ?? audio.current.currentTime), FOLLOW_MS);
    return () => window.clearInterval(timer);
  }, [isPlaying]);

  /** One jump at a time: Chrome's player stands still after it's sent to a place, away and there again before the first is over. */
  function seek(to: number) {
    const place = Math.min(Math.max(0, to), length);
    setDragged(null);
    setPosition(place);
    if (audio.current?.seeking) nextPlace.current = place;
    else if (audio.current) audio.current.currentTime = place;
  }

  function goOn(sound: HTMLAudioElement) {
    if (sound.seeking || nextPlace.current === null) return;
    sound.currentTime = nextPlace.current;
    nextPlace.current = null;
  }

  // React's onChange comes with every move of the line. The browser's own comes when it's let go.
  const onLetGo = useEffectEvent(() => line.current && seek(line.current.valueAsNumber));
  useEffect(() => {
    const input = line.current;
    const letGo = () => void onLetGo();
    input?.addEventListener("change", letGo);
    return () => input?.removeEventListener("change", letGo);
  }, [away, isBroken]);

  function toggle() {
    const sound = audio.current;
    if (!sound) return;
    if (!sound.paused) return sound.pause();
    sound.playbackRate = speed;
    // What can't be played says so with an event of its own.
    sound.play().catch(() => undefined);
  }

  function changeSpeed() {
    const next = SPEEDS[(SPEEDS.indexOf(speed) + 1) % SPEEDS.length];
    setSpeed(next);
    if (audio.current) audio.current.playbackRate = next;
  }

  const place = `${length ? (shown / length) * 100 : 0}%`;
  return (
    <div role="group" aria-label={name ?? "Recording"} className="flex items-center gap-3 rounded-2xl border border-line bg-surface py-3 pl-3 pr-1 shadow-card">
      {url ? (
        <audio
          ref={audio}
          src={url}
          preload="metadata"
          onPlay={(event) => {
            if (playing !== event.currentTarget) playing?.pause();
            playing = event.currentTarget;
            setIsPlaying(true);
          }}
          onPause={(event) => {
            setIsPlaying(false);
            setPosition(nextPlace.current ?? event.currentTarget.currentTime);
          }}
          onSeeked={(event) => goOn(event.currentTarget)}
          onEnded={() => {
            setIsPlaying(false);
            seek(0);
          }}
          onDurationChange={({ currentTarget: { duration } }) => Number.isFinite(duration) && duration > 0 && setLength(duration)}
          onError={() => setIsBroken(true)}
        />
      ) : null}
      {away || isBroken ? (
        <>
          <button
            type="button"
            onClick={onGet}
            disabled={isBroken || !away?.canGet}
            aria-label="Get the recording"
            className="grid h-11 w-11 shrink-0 place-items-center rounded-full bg-sunken text-muted outline-none transition-colors enabled:hover:bg-surface-hover enabled:hover:text-ink focus-visible:ring-2 focus-visible:ring-accent"
          >
            {away?.canGet && !isBroken ? <Download aria-hidden="true" className="h-4.75 w-4.75" /> : <Play aria-hidden="true" className="h-4.75 w-4.75 fill-current" strokeWidth={2.25} />}
          </button>
          <p role="status" className="min-w-0 flex-1 text-[0.9375rem] leading-5.5 text-muted">
            {isBroken ? "This recording can’t be played in this browser." : away?.text}
          </p>
        </>
      ) : (
        <>
          <button
            type="button"
            onClick={toggle}
            disabled={!url}
            aria-label={isPlaying ? "Pause the recording" : "Play the recording"}
            title={isPlaying ? "Pause" : "Play"}
            className="grid h-11 w-11 shrink-0 place-items-center rounded-full bg-accent text-accent-ink outline-none transition-colors hover:bg-accent-hover focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-surface"
          >
            {isPlaying ? <Pause aria-hidden="true" className="h-4.75 w-4.75 fill-current" strokeWidth={2.25} /> : <Play aria-hidden="true" className="h-4.75 w-4.75 fill-current" strokeWidth={2.25} />}
          </button>
          <div className="min-w-0 flex-1 pt-3.5">
            {name ? <p className="-mt-3.5 mb-2.25 text-balance text-[0.78125rem] font-[550] leading-4">{name}</p> : null}
            <div className="relative h-1.25">
              {/* Unseen over what's drawn for it, 44 px tall for a finger, and as much wider as its own thumb takes, so that both are in the same place. */}
              <input
                ref={line}
                type="range"
                min={0}
                max={length || 1}
                step="any"
                value={shown}
                disabled={!url}
                onChange={(event) => setDragged(event.target.valueAsNumber)}
                onKeyDown={(event) => {
                  const way = event.key === "ArrowRight" || event.key === "ArrowUp" ? 1 : event.key === "ArrowLeft" || event.key === "ArrowDown" ? -1 : 0;
                  if (!way) return;
                  event.preventDefault();
                  seek(position + way * Math.max(1, length * KEY_PART));
                }}
                aria-label="Position in the recording"
                aria-valuetext={`${spokenDuration(shown)} of ${spokenDuration(length)}`}
                className="peer absolute -inset-x-[0.46875rem] top-1/2 z-10 m-0 h-11 w-[calc(100%+0.9375rem)] -translate-y-1/2 cursor-pointer appearance-none opacity-0 [&::-moz-range-thumb]:h-3.75 [&::-moz-range-thumb]:w-3.75 [&::-moz-range-thumb]:border-0 [&::-webkit-slider-thumb]:h-3.75 [&::-webkit-slider-thumb]:w-3.75 [&::-webkit-slider-thumb]:appearance-none"
              />
              <span aria-hidden="true" className="absolute inset-0 overflow-hidden rounded-[0.1875rem] bg-[color-mix(in_srgb,var(--accent)_22%,var(--surface))]">
                <span className="block h-full rounded-[0.1875rem] bg-accent" style={{ width: place }} />
              </span>
              <span
                aria-hidden="true"
                className="absolute -top-1.25 -ml-1.75 h-3.75 w-3.75 rounded-full bg-accent peer-focus-visible:ring-2 peer-focus-visible:ring-accent peer-focus-visible:ring-offset-2 peer-focus-visible:ring-offset-surface"
                style={{ left: place }}
              />
            </div>
            <p aria-hidden="true" className="mt-2 flex justify-between font-mono text-[0.75rem] font-medium leading-4 text-muted">
              <span>{formatDuration(Math.floor(shown))}</span>
              <span>{formatDuration(Math.floor(length))}</span>
            </p>
          </div>
          <button
            type="button"
            onClick={changeSpeed}
            aria-label={`Speed, ${speed}×`}
            title="Speed"
            className="relative h-7.5 min-w-10.5 shrink-0 rounded-full border border-line px-2 text-[0.8125rem] font-semibold outline-none transition-colors after:absolute after:-inset-x-px after:-inset-y-2 hover:bg-surface-hover focus-visible:ring-2 focus-visible:ring-accent"
          >
            {speed}×
          </button>
        </>
      )}
      <MoreForSound url={url} fileName={fileName} onDelete={onDelete} />
    </div>
  );
}

const itemClass = "min-h-11.5 gap-3 rounded-xl px-3 py-0.5 text-[0.9375rem] font-medium leading-5.5 [&_svg]:h-4.75 [&_svg]:w-4.75 [&_svg]:text-ink";

function MoreForSound({ url, fileName, onDelete }: { url: string | null; fileName: string; onDelete: () => void }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label="More for the sound"
          title="More"
          className="-ml-2.5 grid h-11 w-10 shrink-0 place-items-center rounded-xl text-muted outline-none transition-colors hover:bg-surface-hover hover:text-ink focus-visible:ring-2 focus-visible:ring-accent data-[state=open]:bg-surface-hover"
        >
          <Ellipsis aria-hidden="true" className="h-5 w-5" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-71.5 max-w-[calc(100vw-1rem)] rounded-[1.125rem] p-1.5">
        {url ? <SoundItems url={url} fileName={fileName} /> : null}
        <DropdownMenuItem onSelect={onDelete} className={cn(itemClass, "text-danger [&_svg]:text-danger")}>
          <Trash2 aria-hidden="true" />
          <span>
            Delete the sound
            <span className="block text-[0.78125rem] font-[450] leading-4 text-muted">The words stay in the note</span>
          </span>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** What can be done with the sound itself. It's there while the menu is open, so only in the browser. */
function SoundItems({ url, fileName }: { url: string; fileName: string }) {
  const [canShare] = useState(() => Boolean(navigator.canShare?.({ files: [new File([], fileName)] })));

  async function share() {
    try {
      const sound = await (await fetch(url)).blob();
      await navigator.share({ files: [new File([sound], fileName, { type: sound.type })] });
    } catch (error) {
      // They closed the list of apps.
      if (error instanceof DOMException && error.name === "AbortError") return;
      toast.error("Couldn't share the sound. You can save it, and share it from there.");
    }
  }

  return (
    <>
      {canShare ? (
        <DropdownMenuItem onSelect={() => void share()} className={itemClass}>
          <Share2 aria-hidden="true" />
          Share the sound
        </DropdownMenuItem>
      ) : null}
      <DropdownMenuItem asChild className={itemClass}>
        <a href={url} download={fileName}>
          <Download aria-hidden="true" />
          Save the sound
        </a>
      </DropdownMenuItem>
    </>
  );
}
